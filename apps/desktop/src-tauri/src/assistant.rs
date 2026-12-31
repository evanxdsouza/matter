//! The assistant's model call (blueprint section 19). The host owns the key, the model, the
//! prompt and the tool list: the renderer sends only the conversation, so it can't give the
//! agent a tool that commits. Saving stays a user click on a previewed proposal.

use crate::db::{HostError, Result};
use anthropic::types::beta::messages::{BetaEffortLevel, BetaFallbacksParam, BetaOutputConfig, BetaMessage, BetaMessageParam, BetaTool, BetaToolInputSchema, MessageCreateParams};
use anthropic::types::messages::Model;
use anthropic::Client;
use serde_json::Value;

const SERVICE: &str = "dev.matter.desktop";
const ACCOUNT: &str = "anthropic-api-key";

const SYSTEM: &str = "You help someone arrange their Matter workspace: a desktop research app built from blocks \
(Sources, Reader, Notes, Tasks) wired together by typed ports and placed in panels (left, main, right, bottom).

Call read_workspace before suggesting anything, so you work from the current graph. To change the workspace, \
call propose_change with patch ops; it is checked and shown to the person, who approves or declines it. You can't \
apply changes yourself and nothing changes until they approve. If a proposal comes back with problems, fix them \
and propose again. Only connect an output to an input with the same port kind and schema.

You can see the layout, never the person's sources, notes or tasks. Removing a block keeps its records. \
Keep replies short and plain: say what you'd change and why, in a sentence or two.";

fn tools() -> Result<Vec<BetaTool>> {
    let propose: Value = serde_json::from_str(include_str!("../../../../packages/runtime/src/propose.schema.json"))
        .map_err(|e| HostError::Internal(format!("proposal schema: {e}")))?;
    Ok(vec![
        BetaTool::new("read_workspace", BetaToolInputSchema::from_raw(serde_json::json!({ "type": "object", "properties": {} })))
            .description("The current workspace graph (blocks, links, panels) and the installed block packages with their ports and settings."),
        BetaTool::new("propose_change", BetaToolInputSchema::from_raw(propose))
            .description("Propose a change to the workspace. It is validated and shown to the person, who approves or declines it. Returns problems to fix, or that it is waiting for them."),
    ])
}

fn stored_key() -> Option<String> {
    keyring::Entry::new(SERVICE, ACCOUNT).ok()?.get_password().ok()
}

// Prefer credentials the machine already has (env var or an `ant auth login` profile), then the Keychain.
fn client() -> Result<Client> {
    if let Some(key) = stored_key() {
        return Client::new(key).map_err(|e| HostError::Internal(format!("bad API key: {e}")));
    }
    Client::from_env().map_err(|_| HostError::NotFound("the assistant isn't connected: add an Anthropic API key".into()))
}

pub fn connected() -> bool {
    stored_key().is_some() || Client::from_env().is_ok()
}

pub fn save_key(key: &str) -> Result<()> {
    let key = key.trim();
    if key.is_empty() {
        return Err(HostError::Invalid("the key is empty".into()));
    }
    keyring::Entry::new(SERVICE, ACCOUNT)
        .and_then(|e| e.set_password(key))
        .map_err(|e| HostError::Internal(format!("couldn't save to the Keychain: {e}")))
}

pub fn forget_key() -> Result<()> {
    match keyring::Entry::new(SERVICE, ACCOUNT).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(HostError::Internal(format!("couldn't remove the key: {e}"))),
    }
}

pub async fn step(messages: Vec<BetaMessageParam>) -> Result<BetaMessage> {
    if messages.is_empty() || messages.len() > 200 {
        return Err(HostError::Invalid("a conversation needs 1–200 messages".into()));
    }
    let mut params = MessageCreateParams::new(Model::ClaudeOpus5_6, messages, 16000)
        .system(SYSTEM)
        .output_config(BetaOutputConfig::new().effort(BetaEffortLevel::Medium))
        .add_beta("server-side-fallback-2026-07-01")
        .fallbacks(BetaFallbacksParam::Default);
    for tool in tools()? {
        params = params.add_tool(tool);
    }
    client()?
        .beta()
        .messages()
        .create(params)
        .await
        .map_err(|e| HostError::Internal(format!("the assistant couldn't answer: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_gets_exactly_two_tools_and_neither_commits() {
        let names: Vec<String> = tools().unwrap().iter().map(|t| serde_json::to_value(t).unwrap()["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["read_workspace", "propose_change"]);
    }

    #[test]
    fn a_tool_result_turn_from_the_renderer_parses() {
        let turn: BetaMessageParam = serde_json::from_value(serde_json::json!({
            "role": "user",
            "content": [{ "type": "tool_result", "tool_use_id": "toolu_1", "content": "ok", "is_error": false }]
        }))
        .unwrap();
        assert_eq!(serde_json::to_value(turn).unwrap()["content"][0]["tool_use_id"], "toolu_1");
    }
}
