//! The assistant (blueprint section 19). The host owns the prompt and the tool list: the renderer sends only the conversation, so it can't give the
//! agent a tool that commits. Saving stays a user click on a previewed proposal.

use crate::db::{HostError, Result};
use crate::inference::{self, Reply, Request, Tool};
use serde_json::Value;

const SYSTEM: &str = "You help someone shape one of their Matter apps. Matter is a local desktop platform where \
each app is a graph of blocks wired together by typed ports and placed in panels (left, main, right, bottom). \
Apps can be about anything; don't assume what this one is for, read it.

Call read_workspace before suggesting anything: it returns this app's graph, every block contract (ports with \
their kind and schema, settings, capabilities, data requirements), what each existing connection carries, and the \
graph's current problems. Use only those blocks. Port kinds: value (current state), query (a set of records), \
event (something happened), action (a request that returns a result, one performer per caller). A port schema of \
matter.record@1 takes its exact type from a setting or an upstream block, so a generic Filter after a query of \
assignments carries assignments. Connect an output only to an input of the same kind whose schema accepts it; when \
a connection can't work, explain why in those terms. A connection never grants access: a block writes only the \
collection in its own settings, and new access is asked of the person when they approve.

Interactive blocks: inputs (text, number, checkbox, select, date, search and others) send a typed value and a \
valid yes/no. A Form draws its fields from its collection's schema and submits to Create Record (submit) or Update \
Record (save); Record Values gathers several values into one record's fields. Compare, All Of, Any Of, Not, \
Condition, First Filled, Text Transform, Collection Lookup and Record Field are fixed operations, not code, and \
there is no way to add code. A yes/no can switch a button or a write off through its enabled input, or show a panel \
only while it says yes. Records are written only when a person presses, submits or edits, and Delete Record always \
asks them first. For filtering, search, paging and totals use Collection Query 1.1.0: Count, Aggregate and \
Collection Lookup refuse to answer from part of a collection rather than guess. With setPanel a panel can get a \
title, a size, a fold and a condition; setLayout sizes the columns.

To change the app, call propose_change with patch ops; it is checked and shown to the person, who approves or \
declines it. You can't apply changes, run actions or touch records yourself, and nothing changes until they \
approve. If a proposal comes back with problems, fix them and propose again.

You never see records. You see collection names and fields only if the person allowed it; otherwise ask them. \
Removing a block keeps its records. \
Keep replies short and plain: say what you'd change and why, in a sentence or two.";

fn tools() -> Result<Vec<Tool>> {
    let propose: Value = serde_json::from_str(include_str!("../../../../packages/runtime/src/propose.schema.json"))
        .map_err(|e| HostError::Internal(format!("proposal schema: {e}")))?;
    Ok(vec![
        Tool {
            name: "read_workspace",
            description: "The current workspace graph (blocks, links, panels) and the installed block packages with their ports and settings.",
            input: serde_json::json!({ "type": "object", "properties": {} }),
        },
        Tool {
            name: "propose_change",
            description: "Propose a change to the workspace. It is validated and shown to the person, who approves or declines it. Returns problems to fix, or that it is waiting for them.",
            input: propose,
        },
    ])
}

pub async fn step(messages: Vec<Value>, on_text: impl FnMut(&str)) -> Result<Reply> {
    inference::send(Request { system: SYSTEM.into(), messages, tools: tools()?, output: None, max_tokens: 16000 }, on_text).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_gets_exactly_two_tools_and_neither_commits() {
        let names: Vec<String> = tools().unwrap().iter().map(|t| t.name.to_owned()).collect();
        assert_eq!(names, ["read_workspace", "propose_change"]);
    }

    #[test]
    fn the_prompt_assumes_no_particular_app() {
        let lower = SYSTEM.to_lowercase();
        for word in ["research", "sources", "notes", "tasks", "pdf"] {
            assert!(!lower.contains(word), "system prompt mentions {word}");
        }
    }
}
