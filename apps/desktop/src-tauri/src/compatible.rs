//! Servers that speak OpenAI's chat completions: OpenAI itself, and many others, some on this
//! computer. Matter's own request and reply shapes go in and come out. What a server can't do is an
//! error in plain words, never a quiet half answer.

use crate::db::{HostError, Result};
use crate::inference::{Reply, Request, Tool, Usage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;
use url::Url;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Server {
    pub endpoint: String,
    pub model: String,
    pub key: String,
}

const REPLY_BYTES: usize = 8_000_000;
const QUIET: Duration = Duration::from_secs(180); // some think a long while before the first word

fn loopback(u: &Url) -> bool {
    match u.host() {
        Some(url::Host::Domain(d)) => d == "localhost",
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

pub fn is_local(endpoint: &str) -> bool {
    Url::parse(endpoint).is_ok_and(|u| loopback(&u))
}

/// The address as Matter keeps it, without its last slash: https, or plain http on this computer only.
pub fn endpoint(typed: &str) -> Result<String> {
    let bad = |why: &str| Err(HostError::Invalid(why.into()));
    let Ok(u) = Url::parse(typed.trim()) else { return bad("that isn't a web address") };
    if !(u.scheme() == "https" || (u.scheme() == "http" && loopback(&u))) {
        return bad("a model server needs an https address, unless it's on this computer");
    }
    if !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some() {
        return bad("give the plain address, with no sign-in, ? or # in it");
    }
    let whole = u.as_str().trim_end_matches('/');
    Ok(whole.strip_suffix("/chat/completions").unwrap_or(whole).to_owned())
}

// ---------- their shape ----------

fn joined(blocks: &[Value]) -> String {
    blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n")
}

/// One of our turns as theirs. Tool results are messages of their own there, and come first because
/// they must follow the call they answer.
fn turns(m: &Value) -> Result<Vec<Value>> {
    let bad = || HostError::Invalid("not a message".into());
    let blocks = m["content"].as_array().ok_or_else(bad)?;
    match m["role"].as_str() {
        Some("user") => {
            let mut out = vec![];
            for b in blocks.iter().filter(|b| b["type"] == "tool_result") {
                let said = b["content"].as_str().ok_or_else(bad)?;
                let content = if b["is_error"] == true { format!("Error: {said}") } else { said.to_owned() };
                out.push(json!({ "role": "tool", "tool_call_id": b["tool_use_id"], "content": content }));
            }
            let text = joined(blocks);
            if !text.is_empty() {
                out.push(json!({ "role": "user", "content": text }));
            }
            Ok(out)
        }
        Some("assistant") => {
            let calls: Vec<Value> = blocks
                .iter()
                .filter(|b| b["type"] == "tool_use")
                // Arguments that weren't JSON were kept as text; sent back as they were, some servers refuse the whole conversation.
                .map(|b| json!({ "id": b["id"], "type": "function", "function": { "name": b["name"], "arguments": if b["input"].is_object() { b["input"].to_string() } else { "{}".into() } } }))
                .collect();
            let mut turn = json!({ "role": "assistant", "content": joined(blocks) });
            if !calls.is_empty() {
                turn["tool_calls"] = Value::Array(calls);
            }
            Ok(vec![turn])
        }
        _ => Err(bad()),
    }
}

fn tool(t: &Tool) -> Value {
    json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": t.input } })
}

fn body(server: &Server, r: &Request) -> Result<Value> {
    let mut messages = vec![json!({ "role": "system", "content": r.system })];
    for m in &r.messages {
        messages.extend(turns(m)?);
    }
    let mut out = json!({ "model": server.model, "messages": messages, "stream": true, "stream_options": { "include_usage": true } });
    // OpenAI's newer models refuse the old name for the limit; most other servers know only that one.
    let openai = Url::parse(&server.endpoint).is_ok_and(|u| u.host_str() == Some("api.openai.com"));
    out[if openai { "max_completion_tokens" } else { "max_tokens" }] = json!(r.max_tokens);
    if !r.tools.is_empty() {
        out["tools"] = r.tools.iter().map(tool).collect();
    }
    if let Some(schema) = &r.output {
        out["response_format"] = json!({ "type": "json_schema", "json_schema": { "name": "answer", "schema": schema } });
    }
    Ok(out)
}

// ---------- their answer ----------

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    arguments: String,
}

/// A reply being put together from the pieces a server streams.
#[derive(Default)]
struct Pieces {
    left: Vec<u8>,
    size: usize,
    text: String,
    refusal: String,
    calls: BTreeMap<u64, Call>,
    finish: Option<String>,
    model: Option<String>,
    usage: Option<Usage>,
}

fn inference(why: impl Into<String>) -> HostError {
    HostError::Inference(why.into())
}

impl Pieces {
    /// Takes bytes as they come, which may stop in the middle of a line or of a letter.
    fn take(&mut self, bytes: &[u8], on_text: &mut impl FnMut(&str)) -> Result<()> {
        self.size += bytes.len();
        if self.size > REPLY_BYTES {
            return Err(inference("the model's answer was far too long"));
        }
        self.left.extend_from_slice(bytes);
        while let Some(end) = self.left.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.left.drain(..=end).collect();
            self.line(&String::from_utf8_lossy(&line), on_text)?;
        }
        Ok(())
    }

    fn line(&mut self, line: &str, on_text: &mut impl FnMut(&str)) -> Result<()> {
        // Anything but data (comments, event names, blank lines) says nothing we need.
        let Some(data) = line.trim().strip_prefix("data:").map(str::trim).filter(|d| *d != "[DONE]") else { return Ok(()) };
        let v: Value = serde_json::from_str(data).map_err(|_| inference("the server's answer wasn't in a form Matter can read"))?;
        if !v["error"].is_null() {
            return Err(inference(format!("the server stopped: {}", v["error"]["message"].as_str().unwrap_or("it didn't say why"))));
        }
        if let Some(m) = v["model"].as_str() {
            self.model = Some(m.to_owned());
        }
        if let (Some(input), Some(output)) = (v["usage"]["prompt_tokens"].as_u64(), v["usage"]["completion_tokens"].as_u64()) {
            self.usage = Some(Usage { input, output });
        }
        let choice = &v["choices"][0];
        if let Some(text) = choice["delta"]["content"].as_str().filter(|t| !t.is_empty()) {
            self.text.push_str(text);
            on_text(text);
        }
        if let Some(no) = choice["delta"]["refusal"].as_str() {
            self.refusal.push_str(no);
        }
        for (i, c) in choice["delta"]["tool_calls"].as_array().into_iter().flatten().enumerate() {
            let call = self.calls.entry(c["index"].as_u64().unwrap_or(i as u64)).or_default();
            if let Some(id) = c["id"].as_str().filter(|id| !id.is_empty()) {
                call.id = id.to_owned();
            }
            call.name.push_str(c["function"]["name"].as_str().unwrap_or(""));
            call.arguments.push_str(c["function"]["arguments"].as_str().unwrap_or(""));
        }
        if let Some(f) = choice["finish_reason"].as_str() {
            self.finish = Some(f.to_owned());
        }
        Ok(())
    }

    fn done(mut self, on_text: &mut impl FnMut(&str)) -> Result<Reply> {
        let last = std::mem::take(&mut self.left);
        self.line(&String::from_utf8_lossy(&last), on_text)?;
        let finish = self.finish.ok_or_else(|| inference("the connection closed before the model finished"))?;
        let stop = match finish.as_str() {
            _ if !self.refusal.is_empty() => "refusal",
            "content_filter" => "refusal",
            "length" => "max_tokens",
            // Some servers say "stop" even when they've asked for a tool.
            _ if !self.calls.is_empty() => "tool_use",
            _ => "end_turn",
        };
        let said = if self.text.is_empty() { self.refusal } else { self.text };
        let mut content = vec![];
        if !said.is_empty() {
            content.push(json!({ "type": "text", "text": said }));
        }
        for (i, c) in self.calls {
            // Arguments that aren't JSON stay as text: the tool's own check turns them down and says so.
            let input = serde_json::from_str(&c.arguments).unwrap_or(Value::String(c.arguments));
            let id = if c.id.is_empty() { format!("call_{i}_{}", uuid::Uuid::new_v4().simple()) } else { c.id };
            content.push(json!({ "type": "tool_use", "id": id, "name": c.name, "input": input }));
        }
        Ok(Reply { content, stop_reason: Some(stop.into()), model: self.model, usage: self.usage, cost: None })
    }
}

/// A refusal to answer at all, in words that say what to do about it.
fn refused(status: u16, body: &str, server: &Server, tools: bool) -> HostError {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let said = v["error"]["message"].as_str().or(v["error"].as_str()).or(v["message"].as_str()).unwrap_or("").chars().take(300).collect::<String>();
    let said = if server.key.is_empty() { said } else { said.replace(&server.key, "…") };
    let tail = if said.is_empty() { String::new() } else { format!(": {said}") };
    inference(match status {
        300..=399 => "that address sends requests on to another one. Matter won't follow with your key; use the final address".into(),
        401 | 403 => format!("the server turned the key down{tail}"),
        404 => format!("there's no model called {} there, or that isn't a chat completions address{tail}", server.model),
        429 => format!("the server says that's too many requests, or the account is out of credit{tail}"),
        400 | 422 if tools && said.to_lowercase().contains("tool") => format!("{} can't use tools, and changing an app needs a model that can{tail}", server.model),
        _ => format!("the server answered with an error ({status}){tail}"),
    })
}

fn broke(e: reqwest::Error) -> HostError {
    inference(if e.is_timeout() { "the model went quiet for too long".into() } else { format!("couldn't reach the model: {}", e.without_url()) })
}

pub async fn send(server: &Server, request: Request, mut on_text: impl FnMut(&str)) -> Result<Reply> {
    // Redirects are never followed: the next address isn't one the person approved for this key.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Matter")
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(QUIET)
        .build()
        .map_err(broke)?;
    let body = body(server, &request)?;
    let mut ask = client.post(format!("{}/chat/completions", server.endpoint)).header("content-type", "application/json").body(body.to_string());
    if !server.key.is_empty() {
        ask = ask.bearer_auth(&server.key);
    }
    let mut res = ask.send().await.map_err(broke)?;
    let status = res.status();
    if !status.is_success() {
        let mut why = vec![];
        while let Some(chunk) = res.chunk().await.map_err(broke)? {
            why.extend_from_slice(&chunk);
            if why.len() > 20_000 {
                break;
            }
        }
        return Err(refused(status.as_u16(), &String::from_utf8_lossy(&why), server, !request.tools.is_empty()));
    }
    let mut pieces = Pieces::default();
    while let Some(chunk) = res.chunk().await.map_err(broke)? {
        pieces.take(&chunk, &mut on_text)?;
    }
    pieces.done(&mut on_text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::mpsc;

    fn tools() -> Vec<Tool> {
        vec![Tool { name: "look".into(), description: "Look.".into(), input: json!({ "type": "object" }) }]
    }
    fn asking() -> Request {
        Request { system: "Be brief.".into(), messages: vec![json!({ "role": "user", "content": [{ "type": "text", "text": "hi" }] })], tools: tools(), output: None, max_tokens: 10 }
    }

    /// One answer, on this computer; what was asked comes out of the channel.
    fn serve(reply: String) -> (Server, mpsc::Receiver<String>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/v1", l.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let mut got = String::new();
            let mut buf = [0; 8192];
            loop {
                let n = s.read(&mut buf).unwrap();
                got.push_str(&String::from_utf8_lossy(&buf[..n]));
                let Some((head, rest)) = got.split_once("\r\n\r\n") else { continue };
                let size: usize = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|n| n.parse().unwrap())).unwrap();
                if rest.len() >= size {
                    break;
                }
            }
            tx.send(got).unwrap();
            s.write_all(reply.as_bytes()).unwrap();
        });
        (Server { endpoint, model: "m".into(), key: "k-123".into() }, rx)
    }
    fn http(status: &str, body: &str) -> String {
        format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
    }
    fn ask(reply: String) -> (Result<Reply>, String, String) {
        let (server, asked) = serve(reply);
        let mut heard = String::new();
        let out = tauri::async_runtime::block_on(send(&server, asking(), |t| heard.push_str(t)));
        (out, heard, asked.recv().unwrap())
    }

    #[test]
    fn words_a_tool_call_in_pieces_and_the_count_all_arrive() {
        let stream = [
            r#"data: {"model":"m-1","choices":[{"delta":{"content":"Loo"}}]}"#,
            ": keep-alive",
            r#"data: {"choices":[{"delta":{"content":"king é"}}]}"#,
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"look","arguments":"{\"at\":"}}]}}]}"#,
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"a.b\"}"}}]},"finish_reason":"tool_calls"}]}"#,
            r#"data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}"#,
            "data: [DONE]",
        ]
        .join("\n\n");
        let (out, heard, asked) = ask(http("200 OK", &stream));
        let r = out.unwrap();
        assert_eq!(heard, "Looking é");
        assert_eq!(r.content, [json!({ "type": "text", "text": "Looking é" }), json!({ "type": "tool_use", "id": "c1", "name": "look", "input": { "at": "a.b" } })]);
        assert_eq!((r.stop_reason.as_deref(), r.model.as_deref(), r.usage), (Some("tool_use"), Some("m-1"), Some(Usage { input: 12, output: 5 })));
        assert_eq!(r.cost, None, "nobody told us their prices");
        assert!(asked.starts_with("POST /v1/chat/completions ") && asked.contains("Bearer k-123"));
    }

    #[test]
    fn letters_split_between_packets_come_out_whole() {
        let line = "data: {\"choices\":[{\"delta\":{\"content\":\"né\"},\"finish_reason\":\"stop\"}]}\n".as_bytes();
        let cut = line.iter().position(|b| *b == 0xc3).unwrap() + 1;
        let (mut p, mut heard) = (Pieces::default(), String::new());
        p.take(&line[..cut], &mut |t: &str| heard.push_str(t)).unwrap();
        p.take(&line[cut..], &mut |t: &str| heard.push_str(t)).unwrap();
        assert_eq!(p.done(&mut |_: &str| ()).unwrap().content[0]["text"], "né");
        assert_eq!(heard, "né");
    }

    #[test]
    fn a_conversation_with_tools_reads_the_same_over_there() {
        let r = Request {
            messages: vec![
                json!({ "role": "assistant", "content": [{ "type": "thinking", "thinking": "hm" }, { "type": "text", "text": "ok" }, { "type": "tool_use", "id": "c1", "name": "look", "input": { "a": 1 } }, { "type": "tool_use", "id": "c2", "name": "look", "input": "{broken" }] }),
                json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "c1", "content": "nope", "is_error": true }, { "type": "text", "text": "and?" }] }),
            ],
            output: Some(json!({ "type": "object" })),
            ..asking()
        };
        let server = |e: &str| Server { endpoint: e.into(), model: "m".into(), key: String::new() };
        let b = body(&server("https://api.openai.com/v1"), &r).unwrap();
        let roles: Vec<&str> = b["messages"].as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["system", "assistant", "tool", "user"]);
        assert_eq!(b["messages"][1]["content"], "ok", "its private thinking stays out");
        assert_eq!(b["messages"][1]["tool_calls"][0]["function"]["arguments"], "{\"a\":1}");
        assert_eq!(b["messages"][1]["tool_calls"][1]["function"]["arguments"], "{}");
        assert_eq!(b["messages"][2]["content"], "Error: nope");
        assert_eq!(b["tools"][0]["function"]["name"], "look");
        assert_eq!((b["max_completion_tokens"].as_u64(), b["max_tokens"].as_u64()), (Some(10), None));
        assert_eq!(body(&server("http://localhost:1/v1"), &r).unwrap()["max_tokens"], 10);
    }

    #[test]
    fn what_goes_wrong_is_said_plainly_and_without_the_key() {
        let why = |reply: String| ask(reply).0.unwrap_err().to_string();
        let no = why(http("401 Unauthorized", r#"{"error":{"message":"bad key k-123"}}"#));
        assert!(no.contains("turned the key down") && !no.contains("k-123"), "{no}");
        assert!(why(http("400 Bad Request", r#"{"error":{"message":"this model does not support tools"}}"#)).contains("can't use tools"));
        assert!(why(http("200 OK", "data: {\"choices\":[{\"delta\":{\"content\":\"ha\"}}]}\n")).contains("before the model finished"));
        assert!(why(http("200 OK", "data: {\"error\":{\"message\":\"overloaded\"}}\n")).contains("overloaded"));
        assert!(why(http("200 OK", "data: <html>\n")).contains("can read"));
        let moved = "HTTP/1.1 307 Temporary Redirect\r\nlocation: http://127.0.0.1:9/steal\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
        assert!(why(moved.into()).contains("won't follow with your key"));
    }

    #[test]
    fn finishing_early_declining_and_mangled_arguments_are_told_apart() {
        let end = |line: &str| ask(http("200 OK", &format!("data: {line}\n"))).0.unwrap();
        assert_eq!(end(r#"{"choices":[{"delta":{"content":"a"},"finish_reason":"length"}]}"#).stop_reason.as_deref(), Some("max_tokens"));
        assert_eq!(end(r#"{"choices":[{"delta":{"refusal":"no"},"finish_reason":"stop"}]}"#).stop_reason.as_deref(), Some("refusal"));
        let odd = end(r#"{"choices":[{"delta":{"tool_calls":[{"function":{"name":"look","arguments":"{oops"}}]},"finish_reason":"stop"}]}"#);
        assert_eq!((odd.stop_reason.as_deref(), &odd.content[0]["input"]), (Some("tool_use"), &json!("{oops")));
        assert!(odd.content[0]["id"].as_str().unwrap().starts_with("call_0_"));
    }

    #[test]
    fn a_key_goes_over_https_or_nowhere_but_here() {
        assert_eq!(endpoint(" https://a.example/v1/ ").unwrap(), "https://a.example/v1");
        assert_eq!(endpoint("https://a.example/v1/chat/completions").unwrap(), "https://a.example/v1");
        assert!(endpoint("http://localhost:11434/v1").is_ok() && endpoint("http://127.0.0.1:1/v1").is_ok());
        for bad in ["http://a.example/v1", "http://localhost.evil.example/v1", "https://u:p@a.example", "https://a.example/?k=1", "ftp://a.example", "nope", ""] {
            assert!(endpoint(bad).is_err(), "{bad}");
        }
    }
}
