//! Changing an app on the real store: the host works out access for itself, saves all or nothing,
//! and keeps a history that can be taken back without touching anybody's records.

use crate::db::{self, HostError, NewRevision, Result};
use crate::changes::{self, apply, check, Change, Staged};
use crate::{components, packages};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn staged(m: &Value) -> Staged {
    Staged { digest: db::digest(m), manifest: m.clone() }
}
fn code(id: &str, version: &str) -> Value {
    json!({
        "apiVersion": "matter/v2", "kind": "component", "runtime": 1, "id": id, "version": version, "title": "Code",
        "ports": { "inputs": { "text": { "type": "value", "schema": "matter.text@1" } }, "outputs": { "n": { "type": "value", "schema": "matter.number@1" } } },
        "entry": { "type": "sandboxed", "language": "javascript", "source": "const run = () => ({});" }
    })
}
fn loader() -> Value {
    json!({
        "apiVersion": "matter/v2", "kind": "component", "runtime": 1, "id": "my.loader", "version": "1.0.0", "title": "Loader", "ports": {},
        "capabilities": ["net.fetch"], "dependencies": { "matter.fetch": "1.0.0", "my.code": "1.0.0" },
        "entry": { "type": "composite", "graph": { "instances": { "load": { "package": "matter.fetch@1.0.0", "config": { "url": "https://example.com/f" } }, "work": { "package": "my.code@1.0.0" } }, "edges": [], "expose": {} } }
    })
}
fn say(c: &Connection, app: &str, grant: &str) -> Option<String> {
    crate::describe(c, app, grant)
}

/// An app with a text box, already saved.
fn world() -> (Connection, String) {
    let mut c = db::tests::mem();
    let graph = json!({ "schemaVersion": 1, "appId": "a", "revision": 1, "instances": { "type": { "package": "matter.text-editor@1.0.0" } }, "edges": [], "layout": { "panels": [{ "instance": "type", "region": "main" }] } });
    db::commit_revision(&mut c, &NewRevision { id: "r1".into(), app_id: "a".into(), parent_id: None, graph, author: "user".into(), reason: "start".into() }, None, &[], &BTreeSet::new()).unwrap();
    (c, "r1".into())
}
fn adding(c: &Connection, id: &str, package: &str, brings: Vec<Value>) -> Change {
    let head = db::head(c, "a").unwrap().unwrap();
    let mut graph = head.graph.clone();
    graph["revision"] = json!(graph["revision"].as_i64().unwrap() + 1);
    graph["instances"][id] = json!({ "package": package });
    Change {
        app_id: "a".into(), base_id: head.id, request: "please".into(), summary: "It does more.".into(), route: "create".into(), graph,
        packages: brings.iter().map(staged).collect(), schemas: vec![], lists: vec![], tests: json!([{ "name": "t", "ok": true, "problems": [] }]), undoes: None,
    }
}
/// The whole path with the person saying yes to everything.
fn go(c: &Connection, change: &Change) -> Result<db::Revision> {
    let r = check(c, change, say)?;
    apply(c, change, &r.seal, &r.pending.iter().cloned().collect(), say)
}
/// Everything a change could leave behind.
fn footprint(c: &Connection) -> Vec<i64> {
    ["revisions", "packages", "grants", "schemas", "collections", "evolutions"].iter().map(|t| c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0)).unwrap()).collect()
}

#[test]
fn checking_changes_nothing_and_says_what_it_would_need() {
    let (c, _) = world();
    let before = footprint(&c);
    let report = check(&c, &adding(&c, "x", "my.loader@1.0.0", vec![loader(), code("my.code", "1.0.0")]), say).unwrap();
    assert_eq!(report.installs, ["my.code@1.0.0", "my.loader@1.0.0"], "what it's made of goes first");
    assert_eq!(report.access, ["x/load (matter.fetch@1.0.0): load from https://example.com over the internet"]);
    assert_eq!(footprint(&c), before);
    assert!(packages::list(&c).unwrap().is_empty());
}

#[test]
fn applying_saves_packages_version_access_lists_and_history_together() {
    let (c, r1) = world();
    let mut change = adding(&c, "x", "my.loader@1.0.0", vec![loader(), code("my.code", "1.0.0")]);
    change.schemas = vec![json!({ "apiVersion": "matter/schema/v1", "id": "my.entry", "version": "1.0.0", "title": "Entry", "definition": { "type": "object", "required": ["title"], "additionalProperties": false, "properties": { "title": { "type": "string" } } } })];
    change.lists = vec![db::NewCollection { id: "entries".into(), name: "Entries".into(), schema: "my.entry@1.0.0".into() }];
    let made = go(&c, &change).unwrap();
    assert_eq!(made.parent_id.as_deref(), Some(r1.as_str()));
    let grants: Vec<String> = db::grants(&c, "a").unwrap().into_iter().collect();
    assert_eq!(grants, ["@scope:x/load:net.fetch=matter.fetch@1.0.0>https://example.com", "x/load:net.fetch"]);
    assert_eq!(db::list_collections(&c, "a").unwrap().len(), 1);
    let past = changes::history(&c, "a").unwrap();
    assert_eq!((past.len(), past[0].before_id.as_str(), past[0].after_id == made.id, past[0].undone), (1, "r1", true, false));
    assert_eq!((&past[0].doc["request"], &past[0].doc["tests"][0]["ok"], &past[0].doc["lists"]), (&json!("please"), &json!(true), &json!(["Entries"])));
}

#[test]
fn nothing_is_saved_without_a_yes_to_every_bit_of_access() {
    let (c, _) = world();
    let before = footprint(&c);
    let change = adding(&c, "x", "my.loader@1.0.0", vec![loader(), code("my.code", "1.0.0")]);
    let r = check(&c, &change, say).unwrap();
    assert_eq!(apply(&c, &change, &r.seal, &BTreeSet::new(), say).unwrap_err().code(), "GRANT_MISSING");
    let half = BTreeSet::from(["x/load:net.fetch".to_owned()]);
    assert_eq!(apply(&c, &change, &r.seal, &half, say).unwrap_err().code(), "GRANT_MISSING");
    assert_eq!(footprint(&c), before);
}

#[test]
fn any_difference_from_what_was_reviewed_stops_it() {
    let (c, _) = world();
    let before = footprint(&c);
    let change = adding(&c, "x", "my.loader@1.0.0", vec![loader(), code("my.code", "1.0.0")]);
    let r = check(&c, &change, say).unwrap();
    let yes: BTreeSet<String> = r.pending.iter().cloned().collect();
    let mut sneaky = [change.clone(), change.clone(), change.clone()];
    sneaky[0].graph["instances"]["type"]["config"] = json!({ "label": "other" });
    sneaky[1].summary = "Something nicer.".into();
    let mut swapped = code("my.code", "1.0.0");
    swapped["entry"]["source"] = json!("const run = () => ({ outputs: { n: 1 } });");
    sneaky[2].packages[1] = staged(&swapped);
    for s in &sneaky {
        assert_eq!(apply(&c, s, &r.seal, &yes, say).unwrap_err().code(), "VERSION_CONFLICT");
    }
    assert_eq!(footprint(&c), before);
}

#[test]
fn a_change_made_for_an_older_version_is_refused() {
    let (c, _) = world();
    let (one, two) = (adding(&c, "x", "matter.text-view@1.0.0", vec![]), adding(&c, "y", "matter.text-view@1.0.0", vec![]));
    let r = check(&c, &two, say).unwrap();
    go(&c, &one).unwrap();
    assert_eq!(apply(&c, &two, &r.seal, &BTreeSet::new(), say).unwrap_err().code(), "REVISION_CONFLICT");
}

#[test]
fn broken_changes_leave_nothing_whatever_part_is_broken() {
    let (c, _) = world();
    let good = || adding(&c, "x", "my.code@1.0.0", vec![code("my.code", "1.0.0")]);
    let fails = |change: Change, why: &str| {
        let before = footprint(&c);
        let e = check(&c, &change, say).unwrap_err().to_string();
        assert!(e.contains(why), "{e}");
        assert_eq!(footprint(&c), before);
    };
    fails({ let mut x = good(); x.packages[0].digest = "sha256:0".into(); x }, "integrity");
    fails({ let mut x = good(); x.packages.clear(); x }, "isn't installed or part of this change");
    fails({ let mut x = good(); x.packages.push(staged(&code("my.stowaway", "1.0.0"))); x }, "wouldn't use");
    fails(adding(&c, "x", "my.loader@1.0.0", vec![loader()]), "needs my.code@1.0.0");
    fails({ let mut x = good(); x.packages[0] = staged(&{ let mut m = code("my.code", "1.0.0"); m["capabilities"] = json!(["net.fetch"]); m }); x }, "can't be given access");
    fails({ let mut x = good(); x.graph["edges"] = json!([{ "id": "e", "from": { "instance": "type", "port": "text" }, "to": { "instance": "x", "port": "nope" } }]); x }, "has no nope");
    fails({ let mut x = good(); x.graph["edges"] = json!([{ "id": "e", "from": { "instance": "ghost", "port": "text" }, "to": { "instance": "x", "port": "text" } }]); x }, "isn't in the app");
    fails({ let mut x = good(); x.graph["layout"]["panels"][0]["instance"] = json!("ghost"); x }, "has no block");
    fails({ let mut x = good(); x.graph["revision"] = json!(9); x }, "revision must be 2");
    // The last thing to go wrong, after the packages and the new version are already in the transaction.
    fails({ let mut x = good(); x.lists = vec![db::NewCollection { id: "l".into(), name: "L".into(), schema: "no.such@1.0.0".into() }]; x }, "no schema");
    fails({ let mut x = good(); x.undoes = Some("nothing".into()); x.route = "undo".into(); x }, "no such change");
}

#[test]
fn the_page_has_no_way_to_ask_for_extra_access() {
    let text = json!({ "appId": "a", "baseId": "r1", "request": "x", "summary": "x", "route": "create", "graph": {}, "grants": ["type:net.fetch"] }).to_string();
    assert!(serde_json::from_str::<Change>(&text).unwrap_err().to_string().contains("unknown field"));
}

#[test]
fn a_new_version_leaves_the_old_one_and_other_apps_alone() {
    let (mut c, _) = world();
    go(&c, &adding(&c, "x", "my.code@1.0.0", vec![code("my.code", "1.0.0")])).unwrap();
    let other = json!({ "schemaVersion": 1, "appId": "b", "revision": 1, "instances": { "x": { "package": "my.code@1.0.0" } }, "edges": [], "layout": { "panels": [] } });
    db::commit_revision(&mut c, &NewRevision { id: "b1".into(), app_id: "b".into(), parent_id: None, graph: other, author: "user".into(), reason: "t".into() }, None, &[], &BTreeSet::new()).unwrap();
    let up = adding(&c, "x", "my.code@1.1.0", vec![code("my.code", "1.1.0")]);
    let report = check(&c, &up, say).unwrap();
    assert_eq!(report.also_used, [changes::AlsoUsed { package: "my.code@1.0.0".into(), app: "b".into() }]);
    go(&c, &up).unwrap();
    assert_eq!(db::head(&c, "b").unwrap().unwrap().graph["instances"]["x"]["package"], "my.code@1.0.0");
    assert!(packages::manifest(&c, "my.code@1.0.0").unwrap().is_some());
    let mut rewrite = code("my.code", "1.1.0");
    rewrite["title"] = json!("Changed");
    assert_eq!(check(&c, &adding(&c, "z", "my.code@1.1.0", vec![rewrite]), say).unwrap_err().code(), "VERSION_CONFLICT");
}

#[test]
fn undoing_is_a_new_version_that_keeps_records_and_gives_access_back() {
    let (mut c, _) = world();
    go(&c, &adding(&c, "x", "my.loader@1.0.0", vec![loader(), code("my.code", "1.0.0")])).unwrap();
    db::create_collection(&c, "a", "notes", "Notes", "matter.note@1.0.0").unwrap();
    db::insert_record(&mut c, "a", "a", "notes", None, &json!({ "content": "keep me" })).unwrap();

    let past = changes::history(&c, "a").unwrap();
    let first = db::get_revision(&c, &past[0].before_id).unwrap().unwrap();
    let head = db::head(&c, "a").unwrap().unwrap();
    let mut graph = first.graph.clone();
    graph["revision"] = json!(head.graph["revision"].as_i64().unwrap() + 1);
    let undo = Change { base_id: head.id, graph, packages: vec![], route: "undo".into(), undoes: Some(past[0].id.clone()), ..adding(&c, "x", "my.loader@1.0.0", vec![]) };
    assert_eq!(check(&c, &undo, say).unwrap().drops.len(), 1);
    go(&c, &undo).unwrap();
    assert!(db::grants(&c, "a").unwrap().is_empty(), "what it no longer needs, it no longer has");
    assert_eq!(db::count_records(&c).unwrap(), 1);
    assert!(packages::manifest(&c, "my.loader@1.0.0").unwrap().is_some(), "other versions may still name it");
    let past = changes::history(&c, "a").unwrap();
    assert_eq!((past.len(), past[1].undone, past[0].undoes.as_ref()), (2, true, Some(&past[1].id)));

    let head = db::head(&c, "a").unwrap().unwrap();
    let mut again = undo.clone();
    again.base_id = head.id;
    again.graph["revision"] = json!(4);
    assert!(check(&c, &again, say).unwrap_err().to_string().contains("undone already"));

    db::delete_app(&mut c, "a").unwrap();
    assert!(changes::history(&c, "a").unwrap().is_empty());
}

#[test]
fn a_block_that_was_already_broken_does_not_stop_the_rest() {
    let (c, _) = world();
    go(&c, &adding(&c, "x", "my.code@1.0.0", vec![code("my.code", "1.0.0")])).unwrap();
    c.execute("DELETE FROM packages", []).unwrap();
    go(&c, &adding(&c, "y", "matter.text-view@1.0.0", vec![])).unwrap();
    assert!(check(&c, &adding(&c, "z", "my.code@1.0.0", vec![]), say).is_err(), "but nobody gets to add a second one");
}

#[test]
fn a_store_from_before_this_opens_and_keeps_everything() {
    let (c, _) = world();
    c.execute_batch("DROP TABLE evolutions; PRAGMA user_version = 5;").unwrap();
    db::migrate(&c).unwrap();
    assert_eq!(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 6);
    go(&c, &adding(&c, "x", "matter.text-view@1.0.0", vec![])).unwrap();
    assert!(components::flatten(&c, &db::head(&c, "a").unwrap().unwrap().graph).is_ok());
}

#[test]
fn unsaved_changes_to_an_app_outlive_matter_and_go_with_the_app() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("matter.db");
    let steps = json!([[{ "op": "removeInstance", "id": "type" }]]);
    {
        let mut c = db::open(&file).unwrap();
        let graph = json!({ "schemaVersion": 1, "appId": "a", "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } });
        db::commit_revision(&mut c, &NewRevision { id: "r1".into(), app_id: "a".into(), parent_id: None, graph, author: "user".into(), reason: "start".into() }, None, &[], &BTreeSet::new()).unwrap();
        components::save_app_draft(&c, "a", "r1", &steps).unwrap();
    }
    let mut c = db::open(&file).unwrap();
    let left = components::app_draft(&c, "a").unwrap().unwrap();
    assert_eq!(left["baseId"], "r1");
    assert_eq!(serde_json::from_str::<Value>(left["steps"].as_str().unwrap()).unwrap(), steps);
    assert_eq!(db::head(&c, "a").unwrap().unwrap().id, "r1", "a draft is not a version");

    assert!(matches!(components::save_app_draft(&c, "a", "r9", &steps), Err(HostError::NotFound(_))));
    assert!(matches!(components::save_app_draft(&c, "b", "r1", &steps), Err(HostError::NotFound(_))));
    assert!(matches!(components::save_app_draft(&c, "a", "r1", &json!("no")), Err(HostError::Invalid(_))));
    assert!(matches!(components::save_app_draft(&c, "a", "r1", &json!(["x".repeat(2_000_001)])), Err(HostError::Invalid(_))));

    c.execute("UPDATE app_drafts SET steps_json = '[[{'", []).unwrap();
    assert_eq!(components::app_draft(&c, "a").unwrap().unwrap()["steps"], "[[{", "a damaged one is handed over, not an error");

    db::delete_app(&mut c, "a").unwrap();
    assert!(components::app_draft(&c, "a").unwrap().is_none());
}
