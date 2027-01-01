//! The assistant (blueprint section 19). The host owns the prompt and the tool list: the renderer
//! sends only the conversation, so it can't give the agent a tool that commits or installs. Both
//! stay a user click on something they've been shown.

use crate::db::{HostError, Result};
use crate::inference::{self, Reply, Request, Tool};
use serde_json::Value;

/// How a component is put together. Shared with evolution.rs, so the two can't teach it differently.
pub const MAKING: &str = "There are \
two kinds, and you must say which one you made. A composite has entry {type: \"composite\", graph: {instances, edges, \
expose: {inputs, outputs}}} and only arranges blocks that exist; it can't do anything they can't. A sandboxed one \
has entry {type: \"sandboxed\", language: \"javascript\", source} and computes something new: source defines \
run({inputs, config, state}), and onEvent(port, payload, now) or onAction(port, payload, now) for event and action \
inputs; each returns {outputs, state, emit: [{port, payload}], result}. Its code is plain JavaScript with no imports, \
network, files, timers or page, and about a second to finish, so it can hold no capabilities. To work on \
something from outside, make the code one component and put it in a composite beside the block that has the access. \
List every package a composite uses in dependencies with its exact version, and its blocks' capabilities in \
capabilities. Look at an installed one first by calling read_workspace with its package. Always include tests that \
give inputs and the exact outputs to expect.";

const SYSTEM: &str = "You help someone shape one of their Matter apps. Matter is a local desktop platform where \
each app is a graph of blocks wired together by typed ports and placed in panels (left, main, right, bottom). \
Apps can be about anything; don't assume what this one is for, read it.

An app needs no collections, schemas or records. Many are better without: something that opens a file, loads a \
page, changes text or works something out keeps nothing. Use collections only when the person wants to keep a list.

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
Condition, First Filled, Text Transform, Collection Lookup and Record Field are fixed operations, not code. A yes/no can switch a button or a write off through its enabled input, or show a panel \
only while it says yes. Records are written only when a person presses, submits or edits, and Delete Record always \
asks them first. For filtering, search, paging and totals use Collection Query 1.1.0: Count, Aggregate and \
Collection Lookup refuse to answer from part of a collection rather than guess. With setPanel a panel can get a \
title, a size, a fold and a condition; setLayout sizes the columns.

To change the app, call propose_change with patch ops; it is checked and shown to the person, who approves or \
declines it. You can't apply changes, run actions or touch records yourself, and nothing changes until they \
approve. If a proposal comes back with problems, fix them and propose again.

When no installed block does the job, call propose_component with a new component: a matter/v2 manifest. {MAKING} \
The component is checked and its tests run, then the person reads it \
and decides whether to install it. Installing gives it no access and doesn't put it in the app: once it's installed, \
use propose_change for that. Never claim it was tested beyond what the result says.

You never see records. You see collection names and fields only if the person allowed it; otherwise ask them. \
Removing a block keeps its records. \
Keep replies short and plain: say what you'd change and why, in a sentence or two.";

fn tools() -> Result<Vec<Tool>> {
    let propose: Value = serde_json::from_str(include_str!("../../../../packages/runtime/src/propose.schema.json"))
        .map_err(|e| HostError::Internal(format!("proposal schema: {e}")))?;
    Ok(vec![
        Tool {
            name: "read_workspace".into(),
            description: "The current workspace graph (blocks, links, panels) and the installed block packages with their ports and settings. With `package`, that one package's whole manifest instead: its inner graph or code, view, dependencies and tests.".into(),
            input: serde_json::json!({ "type": "object", "properties": { "package": { "type": "string", "description": "An installed package key, e.g. matter.fetch@1.0.0" } } }),
        },
        Tool {
            name: "propose_change".into(),
            description: "Propose a change to the workspace. It is validated and shown to the person, who approves or declines it. Returns problems to fix, or that it is waiting for them.".into(),
            input: propose,
        },
        Tool {
            name: "propose_component".into(),
            description: "Propose a new component. It is validated, its tests are run, and it is shown to the person, who decides whether to install it. Returns problems to fix, or that it is waiting for them.".into(),
            input: serde_json::json!({
                "type": "object", "required": ["reason", "manifest"], "additionalProperties": false,
                "properties": {
                    "reason": { "type": "string", "minLength": 1, "maxLength": 500, "description": "One sentence the person will read: what it's for, and how it would be used in this app." },
                    "manifest": { "type": "object", "description": "The whole matter/v2 component manifest, tests included.", "required": ["apiVersion", "kind", "runtime", "id", "version", "title", "description", "ports", "entry", "tests"] }
                }
            }),
        },
    ])
}

pub async fn step(messages: Vec<Value>, on_text: impl FnMut(&str)) -> Result<Reply> {
    inference::send(Request { system: SYSTEM.replace("{MAKING}", MAKING), messages, tools: tools()?, output: None, max_tokens: 16000 }, on_text).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_agent_gets_exactly_three_tools_and_none_commits_or_installs() {
        let names: Vec<String> = tools().unwrap().iter().map(|t| t.name.to_owned()).collect();
        assert_eq!(names, ["read_workspace", "propose_change", "propose_component"]);
    }

    #[test]
    fn the_prompt_assumes_no_particular_app() {
        let lower = SYSTEM.to_lowercase();
        for word in ["research", "sources", "notes", "tasks", "pdf"] {
            assert!(!lower.contains(word), "system prompt mentions {word}");
        }
    }
}
