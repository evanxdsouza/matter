//! The one door from a block to anything that isn't a collection. Every request is checked against
//! the host's own saved graph and the grants the person gave: the page says who is asking and for
//! what, and none of that is believed. Files go out as handles, never paths.

use crate::components;
use crate::db::{self, HostError, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;
use url::Url;

const TEXT_BYTES: u64 = 5_000_000;
const EXPORT_BYTES: usize = 1_000_000;
const RUNNING: usize = 32;

// ---------- who may ask for what ----------

pub struct Ask {
    pub app: String,
    pub instance: String,
    pub package: String,
    pub operation: String,
    pub args: Value,
}

fn capability(operation: &str) -> Result<&str> {
    match operation {
        "state.get" | "state.set" => Ok("state.persist"),
        "file.pick" | "file.export" | "net.fetch" | "ai.generate" => Ok(operation),
        _ => Err(HostError::Invalid(format!("there is no operation {operation}"))),
    }
}

/// Lets a request through or says why not. Returns the block's settings as the host has them saved.
pub fn admit(conn: &Connection, ask: &Ask) -> Result<Value> {
    let capability = capability(&ask.operation)?;
    db::authorize(conn, &ask.app, &ask.instance, capability, None)?;
    let head = db::head(conn, &ask.app)?.ok_or_else(|| HostError::NotFound(format!("no app {}", ask.app)))?;
    let inst = components::flatten(conn, &head.graph)?.graph["instances"][&ask.instance].clone();
    if inst["package"] != ask.package.as_str() {
        return Err(HostError::GrantMissing(format!("{} doesn't run {}", ask.instance, ask.package)));
    }
    Ok(inst["config"].clone())
}

fn arg<'a>(args: &'a Value, name: &str) -> Result<&'a str> {
    args[name].as_str().ok_or_else(|| HostError::Invalid(format!("{name} must be text")))
}

// ---------- scopes, as they're written into grants ----------

/// "https://example.com" from an address, or None if it isn't a plain https one.
pub fn origin(url: &str) -> Option<String> {
    let u = Url::parse(url).ok()?;
    (u.scheme() == "https" && u.username().is_empty() && u.password().is_none()).then(|| u.origin().ascii_serialization())
}

/// What a non-collection capability reaches with these settings. The page shows the same text.
pub fn resource(config: &Value, capability: &str) -> String {
    let list = |v: &Value| v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(str::to_owned)).collect::<Vec<_>>();
    let found: BTreeSet<String> = match capability {
        "net.fetch" => config["url"].as_str().map(str::to_owned).into_iter().chain(list(&config["alsoAllow"])).filter_map(|u| origin(&u)).collect(),
        "file.pick" if config["accept"].is_null() => ["pdf", "text"].map(str::to_owned).into(),
        "file.pick" => list(&config["accept"]).into_iter().collect(),
        _ => BTreeSet::new(),
    };
    if found.is_empty() { "-".into() } else { found.into_iter().collect::<Vec<_>>().join(",") }
}

fn origins(config: &Value) -> BTreeSet<String> {
    resource(config, "net.fetch").split(',').filter(|o| *o != "-").map(str::to_owned).collect()
}

// ---------- files a person picked ----------

#[derive(Clone)]
struct Picked {
    app: String,
    path: PathBuf,
    mime: &'static str,
}

/// Files the person chose, by handle, for as long as the app stays open. Only here does a handle
/// lead to a path; an id from somewhere else, or another app's, leads nowhere.
#[derive(Default)]
pub struct Handles(Mutex<HashMap<String, Picked>>);

const TEXT_TYPES: [&str; 9] = ["txt", "md", "csv", "tsv", "json", "xml", "html", "log", "yaml"];

pub fn kinds(config: &Value) -> Vec<(&'static str, &'static [&'static str])> {
    let scope = resource(config, "file.pick");
    let mut out: Vec<(&'static str, &'static [&'static str])> = vec![];
    if scope.split(',').any(|k| k == "pdf") {
        out.push(("PDF", &["pdf"]));
    }
    if scope.split(',').any(|k| k == "text") {
        out.push(("Text", &TEXT_TYPES));
    }
    out
}

fn read_checked(path: &Path, mime: &str) -> Result<Vec<u8>> {
    let refuse = |why: &str| Err(HostError::AssetRejected(why.into()));
    // A link swapped in after the person chose would point somewhere they didn't.
    if path.canonicalize()? != path || !path.is_file() {
        return refuse("that file moved or changed; pick it again");
    }
    let limit = if mime == "application/pdf" { crate::assets::MAX_PDF_BYTES } else { TEXT_BYTES };
    if std::fs::metadata(path)?.len() > limit {
        return refuse(&format!("that file is larger than {} MB", limit / 1_000_000));
    }
    let bytes = std::fs::read(path)?;
    match mime {
        "application/pdf" if !bytes.starts_with(b"%PDF-") => refuse("that isn't a PDF"),
        "text/plain" if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() => refuse("that isn't a plain text file (UTF-8)"),
        _ => Ok(bytes),
    }
}

impl Handles {
    fn map(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Picked>>> {
        self.0.lock().map_err(|_| HostError::Internal("file handles are unavailable".into()))
    }

    /// Takes a file the person just chose and gives back a `matter.fileRef@1`.
    pub fn add(&self, app: &str, path: &Path, config: &Value) -> Result<Value> {
        let path = path.canonicalize()?;
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        let Some((kind, _)) = kinds(config).into_iter().find(|(_, exts)| exts.contains(&ext.as_str())) else {
            return Err(HostError::AssetRejected("this app can't open that kind of file".into()));
        };
        let mime = if kind == "PDF" { "application/pdf" } else { "text/plain" };
        read_checked(&path, mime)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let id = format!("res:{}", uuid::Uuid::new_v4());
        self.map()?.insert(id.clone(), Picked { app: app.into(), path, mime });
        Ok(json!({ "assetId": id, "mime": mime, "name": name }))
    }

    pub fn is_handle(id: &str) -> bool {
        id.starts_with("res:")
    }

    /// The caller has already checked the block's own `asset.read` grant.
    pub fn read(&self, app: &str, id: &str) -> Result<Vec<u8>> {
        let hit = self.map()?.get(id).filter(|p| p.app == app).cloned();
        let hit = hit.ok_or_else(|| HostError::GrantMissing("that file isn't open in this app; pick it again".into()))?;
        read_checked(&hit.path, hit.mime)
    }

    pub fn release(&self, app: &str) -> Result<()> {
        self.map()?.retain(|_, p| p.app != app);
        Ok(())
    }
}

/// The file name a block suggests in the save dialog. Only ever a name: the person picks the place.
pub fn export_args(args: &Value) -> Result<(&str, &str)> {
    let (name, text) = (arg(args, "name")?, arg(args, "text")?);
    let ok = name.len() <= 120 && !name.starts_with('.') && !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control);
    let known = [".txt", ".md", ".csv", ".json"].iter().any(|e| name.len() > e.len() && name.ends_with(e));
    if !ok || !known {
        return Err(HostError::Invalid("a saved file needs a plain name ending in .txt, .md, .csv or .json".into()));
    }
    if text.len() > EXPORT_BYTES {
        return Err(HostError::Invalid("that's too much text for one file".into()));
    }
    Ok((name, text))
}

/// Writes beside the target and swaps it in, so a full disk can't leave half a file over a good one.
pub fn write_text(path: &Path, text: &str) -> Result<()> {
    let dir = path.parent().ok_or_else(|| HostError::Invalid("that isn't a place to save".into()))?;
    let temp = dir.join(format!(".matter-{}.tmp", uuid::Uuid::new_v4()));
    let done = std::fs::write(&temp, text).and_then(|_| std::fs::rename(&temp, path));
    if done.is_err() {
        let _ = std::fs::remove_file(&temp); // the write's own error is the one worth reporting
    }
    Ok(done?)
}

// ---------- the web ----------

const REDIRECTS: usize = 5;
const PAGE_BYTES: usize = 900_000;

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_broadcast() || ip.is_documentation() || ip.is_multicast())
        && a != 0
        && a < 240
        && !(a == 100 && (64..128).contains(&b)) // carrier NAT
        && !(a == 192 && b == 0 && c == 0)
        && !(a == 198 && (18..20).contains(&b)) // benchmarking
}

/// An address on the open internet, not this computer or the network it's on.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => {
            let s = v6.segments();
            let last = Ipv4Addr::from(((s[6] as u32) << 16) | s[7] as u32);
            if let Some(v4) = v6.to_ipv4_mapped() {
                return public_v4(v4);
            }
            if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
                return public_v4(last); // NAT64: an IPv4 address in an IPv6 coat
            }
            // Global unicast, less the ranges that are documentation or tunnel to an IPv4 address.
            s[0] & 0xe000 == 0x2000 && !(s[0] == 0x2001 && (s[1] == 0xdb8 || s[1] == 0)) && s[0] != 0x2002
        }
    }
}

/// Looks names up like the system does, then drops every address that isn't public. Checking here,
/// at the lookup the connection uses, leaves no gap for a name that changes its answer.
struct PublicOnly;
impl reqwest::dns::Resolve for PublicOnly {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.filter(|a| is_public(a.ip())).collect();
            if found.is_empty() {
                return Err(format!("{} isn't on the public internet", name.as_str()).into());
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn in_scope(url: &Url, allowed: &BTreeSet<String>) -> Result<()> {
    let refuse = |why: String| Err(HostError::ScopeMismatch(why));
    match origin(url.as_str()) {
        Some(o) if allowed.contains(&o) => {}
        _ => return refuse(format!("this block may not reach {}", url.host_str().unwrap_or("that address"))),
    }
    let ip = match url.host() {
        Some(url::Host::Ipv4(ip)) => Some(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => Some(IpAddr::V6(ip)),
        _ => None,
    };
    if ip.is_some_and(|ip| !is_public(ip)) {
        return refuse("that address is on this computer or its own network".into());
    }
    Ok(())
}

fn net<E: std::error::Error>(e: E) -> HostError {
    // reqwest's own message repeats the whole address; its innermost cause is the useful part.
    let mut cause: &dyn std::error::Error = &e;
    while let Some(next) = cause.source() {
        cause = next;
    }
    HostError::Network(format!("couldn't load it: {cause}"))
}

fn builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().user_agent("Matter").timeout(Duration::from_secs(15))
}

/// GET, following redirects by hand so each hop passes `check`. No cookies, credentials or headers
/// from the caller, and reading stops at the size limit whatever the server claims.
async fn follow(client: &reqwest::Client, start: Url, check: impl Fn(&Url) -> Result<()>) -> Result<Value> {
    let mut url = start;
    for _ in 0..=REDIRECTS {
        check(&url)?;
        let mut res = client.get(url.clone()).send().await.map_err(net)?;
        if res.status().is_redirection() {
            let to = res.headers().get("location").and_then(|l| l.to_str().ok()).ok_or_else(|| HostError::Network("it redirects to nowhere".into()))?;
            url = url.join(to).map_err(|_| HostError::Network("it redirects to something that isn't an address".into()))?;
            continue;
        }
        let mut body: Vec<u8> = vec![];
        while let Some(chunk) = res.chunk().await.map_err(net)? {
            if body.len() + chunk.len() > PAGE_BYTES {
                return Err(HostError::Network(format!("that page is larger than {} KB", PAGE_BYTES / 1000)));
            }
            body.extend_from_slice(&chunk);
        }
        let kind = res.headers().get("content-type").and_then(|c| c.to_str().ok()).unwrap_or("").to_owned();
        // shortcut: anything that isn't UTF-8 gets � for its accents; decode by charset once a real feed needs it
        return Ok(json!({ "text": String::from_utf8_lossy(&body), "status": res.status().as_u16(), "type": kind, "url": url.as_str() }));
    }
    Err(HostError::Network("it redirects too many times".into()))
}

pub async fn fetch(config: &Value, args: &Value) -> Result<Value> {
    let allowed = origins(config);
    let url = Url::parse(arg(args, "url")?).map_err(|_| HostError::Invalid("that isn't a web address".into()))?;
    let client = builder().https_only(true).dns_resolver(Arc::new(PublicOnly)).build().map_err(net)?;
    follow(&client, url, |u| in_scope(u, &allowed)).await
}

// ---------- stopping ----------

/// Requests that are still going, by the page's id for them, so closing an app stops its work.
#[derive(Default)]
pub struct Running(Mutex<BTreeMap<String, tokio::sync::oneshot::Sender<()>>>);

impl Running {
    fn map(&self) -> Result<std::sync::MutexGuard<'_, BTreeMap<String, tokio::sync::oneshot::Sender<()>>>> {
        self.0.lock().map_err(|_| HostError::Internal("the request list is unavailable".into()))
    }

    pub async fn race<T>(&self, id: &str, work: impl Future<Output = Result<T>>) -> Result<T> {
        let (stop, stopped) = tokio::sync::oneshot::channel();
        {
            let mut map = self.map()?;
            if map.len() >= RUNNING || map.contains_key(id) {
                return Err(HostError::Invalid("too many requests at once".into()));
            }
            map.insert(id.to_owned(), stop);
        }
        let (mut work, mut stopped) = (std::pin::pin!(work), std::pin::pin!(stopped));
        let out = std::future::poll_fn(|cx| match (work.as_mut().poll(cx), stopped.as_mut().poll(cx)) {
            (Poll::Ready(r), _) => Poll::Ready(r),
            (_, Poll::Ready(_)) => Poll::Ready(Err(HostError::Cancelled("the app was closed or changed".into()))),
            _ => Poll::Pending,
        })
        .await;
        self.map()?.remove(id);
        out
    }

    pub fn cancel(&self, id: &str) -> Result<()> {
        if let Some(stop) = self.map()?.remove(id) {
            let _ = stop.send(()); // nobody listening means it just finished
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// A server that answers each connection with the next reply, then stops.
    fn serve(replies: Vec<String>) -> Url {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/start", l.local_addr().unwrap())).unwrap();
        std::thread::spawn(move || {
            for reply in replies {
                let (mut s, _) = l.accept().unwrap();
                let _ = s.read(&mut [0; 4096]);
                let _ = s.write_all(reply.as_bytes()); // the client may hang up first; that's the point of some tests
            }
        });
        url
    }
    fn page(body: &str) -> String {
        format!("HTTP/1.1 200 OK\r\ncontent-type: text/xml\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
    }
    fn go(url: Url, check: impl Fn(&Url) -> Result<()>) -> Result<Value> {
        let client = builder().build().unwrap();
        tauri::async_runtime::block_on(follow(&client, url, check))
    }

    #[test]
    fn only_the_public_internet_counts_as_public() {
        for ip in ["127.0.0.1", "10.0.0.8", "172.16.3.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "198.18.0.1", "::1", "::", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::", "2001:db8::1", "ff02::1"] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "64:ff9b::101:101"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn a_block_reaches_its_own_origins_over_https_and_nothing_else() {
        let allowed = origins(&json!({ "url": "https://example.com/feed", "alsoAllow": ["https://cdn.example.net/"] }));
        let ok = |u: &str| in_scope(&Url::parse(u).unwrap(), &allowed).is_ok();
        assert!(ok("https://example.com/other?x=1") && ok("https://cdn.example.net/a") && ok("https://EXAMPLE.com:443/"));
        for u in ["http://example.com/feed", "https://example.com:8443/", "https://evil.example/", "https://example.com.evil.example/", "https://user:pw@example.com/", "file:///etc/passwd", "https://127.0.0.1/"] {
            assert!(!ok(u), "{u}");
        }
        // Saying yes to a private address by number still doesn't reach it.
        for u in ["https://127.0.0.1", "https://[::1]", "https://169.254.169.254", "https://0x7f.1"] {
            let allowed = origins(&json!({ "url": u }));
            assert_eq!(in_scope(&Url::parse(u).unwrap(), &allowed).unwrap_err().code(), "SCOPE_MISMATCH", "{u}");
        }
    }

    #[test]
    fn a_name_that_points_home_is_not_looked_up_to_an_address() {
        let r = tauri::async_runtime::block_on(fetch(&json!({ "url": "https://localhost/" }), &json!({ "url": "https://localhost/" })));
        let e = r.unwrap_err();
        assert!(e.code() == "NETWORK" && e.to_string().contains("public internet"), "{e}");
    }

    #[test]
    fn redirects_are_checked_one_by_one() {
        let hop = |to: &str| format!("HTTP/1.1 302 Found\r\nlocation: {to}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        let ok = go(serve(vec![hop("/next"), page("<rss/>")]), |_| Ok(())).unwrap();
        assert_eq!((ok["text"].as_str(), ok["status"].as_u64(), ok["type"].as_str()), (Some("<rss/>"), Some(200), Some("text/xml")));
        assert!(ok["url"].as_str().unwrap().ends_with("/next"));
        let away = go(serve(vec![hop("http://elsewhere.example/")]), |u| if u.host_str() == Some("127.0.0.1") { Ok(()) } else { Err(HostError::ScopeMismatch("no".into())) });
        assert_eq!(away.unwrap_err().code(), "SCOPE_MISMATCH");
        assert!(go(serve(vec![hop("/again"); 7]), |_| Ok(())).unwrap_err().to_string().contains("too many times"));
    }

    #[test]
    fn a_page_is_cut_off_at_the_limit_even_if_it_lies_about_its_size() {
        let endless = format!("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{}", "x".repeat(PAGE_BYTES + 10));
        assert!(go(serve(vec![endless]), |_| Ok(())).unwrap_err().to_string().contains("larger than"));
    }

    #[test]
    fn cancelling_stops_the_work() {
        let running = Arc::new(Running::default());
        let r = running.clone();
        std::thread::spawn(move || {
            while r.map().unwrap().is_empty() {
                std::thread::yield_now();
            }
            r.cancel("one").unwrap();
        });
        let out = tauri::async_runtime::block_on(running.race("one", std::future::pending::<Result<()>>()));
        assert_eq!(out.unwrap_err().code(), "CANCELLED");
        assert!(running.map().unwrap().is_empty());
    }

    #[test]
    fn a_handle_works_in_its_own_app_for_as_long_as_the_file_is_what_was_picked() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().canonicalize().unwrap().join("story.txt");
        std::fs::write(&file, "once").unwrap();
        let h = Handles::default();
        let any = json!({});
        let r = h.add("a", &file, &any).unwrap();
        let id = r["assetId"].as_str().unwrap();
        assert!(Handles::is_handle(id) && r["name"] == "story.txt" && r["mime"] == "text/plain");
        assert!(!r.to_string().contains(dir.path().to_str().unwrap()), "no path leaves the host");
        assert_eq!(h.read("a", id).unwrap(), b"once");
        assert_eq!(h.read("b", id).unwrap_err().code(), "GRANT_MISSING");
        assert_eq!(h.read("a", "res:guess").unwrap_err().code(), "GRANT_MISSING");

        // Swapped for a link to something the person never chose.
        let secret = dir.path().join("secret.txt");
        std::fs::write(&secret, "private").unwrap();
        std::fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&secret, &file).unwrap();
        assert_eq!(h.read("a", id).unwrap_err().code(), "ASSET_REJECTED");

        h.release("a").unwrap();
        assert_eq!(h.read("a", id).unwrap_err().code(), "GRANT_MISSING");
    }

    #[test]
    fn a_picked_file_is_the_kind_it_says_and_the_kind_allowed() {
        let dir = tempfile::tempdir().unwrap();
        let put = |name: &str, bytes: &[u8]| {
            let p = dir.path().join(name);
            std::fs::write(&p, bytes).unwrap();
            p
        };
        let h = Handles::default();
        let no = |p: PathBuf, config: Value| assert_eq!(h.add("a", &p, &config).unwrap_err().code(), "ASSET_REJECTED", "{p:?}");
        no(put("fake.pdf", b"hello"), json!({}));
        no(put("binary.txt", b"a\0b"), json!({}));
        no(put("run.sh", b"echo"), json!({}));
        no(put("real.txt", b"fine"), json!({ "accept": ["pdf"] }));
        assert!(h.add("a", &put("real.pdf", b"%PDF-1.7"), &json!({ "accept": ["pdf"] })).is_ok());
    }

    #[test]
    fn a_saved_file_gets_a_plain_name_and_replaces_whole() {
        for name in ["../x.txt", "/etc/x.txt", "a/b.txt", ".hidden.txt", "x.sh", ".txt", "a\n.txt", "c:x.txt"] {
            assert!(export_args(&json!({ "name": name, "text": "" })).is_err(), "{name:?}");
        }
        assert!(export_args(&json!({ "name": "out.md", "text": "hi" })).is_ok());
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("out.md");
        write_text(&p, "one").unwrap();
        write_text(&p, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "two");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "nothing left behind");
    }

    /// Needs the internet, so it only runs when asked for:
    /// MATTER_FEED=https://example.com/feed cargo test a_real_feed -- --ignored --nocapture
    #[test]
    #[ignore = "goes to the network"]
    fn a_real_feed_loads_through_the_same_door() {
        let url = std::env::var("MATTER_FEED").expect("set MATTER_FEED");
        let page = tauri::async_runtime::block_on(fetch(&json!({ "url": url }), &json!({ "url": url }))).unwrap();
        assert_eq!(page["status"], 200);
        let text = page["text"].as_str().unwrap();
        assert!(text.contains("<rss") || text.contains("<feed"), "not a feed: {}", page["type"]);
        if let Ok(path) = std::env::var("MATTER_FEED_OUT") {
            std::fs::write(path, text).unwrap();
        }
    }
}
