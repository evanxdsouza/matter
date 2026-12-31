//! Phase 9.1 regression tests (H–M in PHASES.md). Each one failed, or would have, on Phase 9:
//! host-side defaults, schema dependencies, scoped grants, schema families on every path,
//! migrations checked against what was approved, and export without research names.

use crate::db::tests::{commit_app, mem};
use crate::db::{self, Query};
use crate::{assets, block_create, export, packages, schemas};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use tempfile::tempdir;

fn graph(app: &str, revision: i64, instances: Value, bindings: Value) -> Value {
    json!({ "schemaVersion": 1, "appId": app, "revision": revision, "instances": instances, "edges": [], "layout": { "panels": [] }, "bindings": bindings })
}

/// Commits as the person would, approving exactly `approve` (host keys, as the dialog lists them).
fn commit(c: &mut Connection, app: &str, g: Value, wanted: &[&str], approve: Option<&[String]>) -> db::Result<db::Revision> {
    let parent = db::head(c, app).unwrap().map(|h| h.id);
    let rev = db::NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: app.into(), parent_id: parent.clone(), graph: g, author: "user".into(), reason: "t".into() };
    let wanted: Vec<String> = wanted.iter().map(|s| s.to_string()).collect();
    let approved: BTreeSet<String> = match approve {
        Some(keys) => keys.iter().cloned().collect(),
        None => db::grants_needed(&rev.graph, &wanted).unwrap().into_iter().collect(),
    };
    db::commit_revision(c, &rev, parent.as_deref(), &wanted, &approved)
}

fn pending(c: &Connection, app: &str, g: &Value, wanted: &[&str]) -> Vec<String> {
    let wanted: Vec<String> = wanted.iter().map(|s| s.to_string()).collect();
    db::pending_grants(c, app, &db::grants_needed(g, &wanted).unwrap()).unwrap()
}

fn assignment(version: &str, extra: Value) -> Value {
    let mut props = json!({
        "title": { "type": "string", "minLength": 1 },
        "completed": { "type": "boolean", "default": false }
    });
    for (k, v) in extra.as_object().unwrap() {
        props[k] = v.clone();
    }
    json!({ "apiVersion": "matter/schema/v1", "id": "student.assignment", "version": version, "title": "Assignment",
        "definition": { "type": "object", "required": ["title", "completed"], "properties": props } })
}

/// A declarative package built from the habit tracker's manifest, with its own id and data section.
fn package(id: &str, capabilities: Value, data: Value) -> (Value, String) {
    let doc: Value = serde_json::from_str(include_str!("../../../../docs/packages/habit-tracker.json")).unwrap();
    let mut m = doc["manifest"].clone();
    m["id"] = json!(id);
    m["capabilities"] = capabilities;
    m["data"] = data;
    let d = db::digest(&m);
    (m, d)
}

fn install(c: &Connection, id: &str, capabilities: Value, data: Value) -> db::Result<packages::Installed> {
    let (m, d) = package(id, capabilities, data);
    packages::install(c, &m, &d, "file")
}

// ---------- H: defaults are the host's job ----------

#[test]
fn the_host_fills_defaults_and_keeps_what_was_sent() {
    let mut c = mem();
    commit_app(&mut c, "p", graph("p", 1, json!({}), json!({})), &[]);
    schemas::register(&c, &assignment("1.0.0", json!({
        "priority": { "type": "integer", "default": 2 },
        "due": { "type": ["string", "null"], "format": "date", "default": "2027-06-01" },
        "meta": { "type": "object", "properties": { "kind": { "type": "string", "default": "essay" }, "pages": { "type": "integer" } } }
    })), "user").unwrap();
    db::create_collection(&mut c, "p", "a", "A", "student.assignment@1.0.0").unwrap();

    // Created straight through the host, no form: every missing default is filled.
    let r = db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "Essay", "meta": {} })).unwrap();
    assert_eq!(r.values, json!({ "title": "Essay", "completed": false, "priority": 2, "due": "2027-06-01", "meta": { "kind": "essay" } }));
    // What came back is what's stored.
    assert_eq!(db::get_record(&c, "p", "a", &r.id).unwrap().unwrap().values, r.values);

    // Falsy and null values that were sent are values, not gaps. A missing object isn't invented.
    let kept = db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "Lab", "completed": true, "priority": 0, "due": null })).unwrap();
    assert_eq!(kept.values, json!({ "title": "Lab", "completed": true, "priority": 0, "due": null }));
    let falsy = db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "Quiz", "completed": false, "meta": { "kind": "" } })).unwrap();
    assert_eq!(falsy.values["meta"], json!({ "kind": "" }));

    // A default doesn't excuse an invalid value that was sent.
    assert_eq!(db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "x", "priority": "high" })).unwrap_err().code(), "INVALID");

    // Updates replace the record as sent: dropping an optional field leaves it dropped.
    let u = db::update_record(&c, "p", "p", "a", &r.id, &json!({ "title": "Essay", "completed": false }), 1).unwrap();
    assert_eq!((u.values.get("priority"), u.version), (None, 2));
    assert_eq!(db::update_record(&c, "p", "p", "a", &r.id, &json!({ "title": "Essay", "completed": true }), 1).unwrap_err().code(), "VERSION_CONFLICT");
}

#[test]
fn a_default_file_reference_must_be_one_the_app_can_open() {
    let tmp = tempdir().unwrap();
    let mut c = db::open(&tmp.path().join("m.sqlite")).unwrap();
    let store = tmp.path().join("assets");
    fs::create_dir_all(&store).unwrap();
    commit_app(&mut c, "a", graph("a", 1, json!({}), json!({})), &[]);
    commit_app(&mut c, "b", graph("b", 1, json!({}), json!({})), &[]);
    let pdf = tmp.path().join("p.pdf");
    fs::write(&pdf, b"%PDF-1.7 a's").unwrap();
    let asset = assets::import_sources(&mut c, &store, "a", "sources", &[pdf]).unwrap().records.remove(0).values["assetId"].as_str().unwrap().to_owned();

    // A schema can't be a way round "knowing the id isn't enough".
    schemas::register(&c, &assignment("1.0.0", json!({ "cover": { "type": "string", "format": "asset-ref", "default": asset } })), "user").unwrap();
    db::create_collection(&mut c, "b", "x", "X", "student.assignment@1.0.0").unwrap();
    assert_eq!(db::insert_record(&mut c, "b", "b", "x", None, &json!({ "title": "t" })).unwrap_err().code(), "GRANT_MISSING");
    assert_eq!(db::count_records(&c).unwrap(), 1, "nothing written");
    db::create_collection(&mut c, "a", "x", "X", "student.assignment@1.0.0").unwrap();
    assert_eq!(db::insert_record(&mut c, "a", "a", "x", None, &json!({ "title": "t" })).unwrap().values["cover"], json!(asset));

    // Nor can a migration fill one in.
    schemas::register(&c, &json!({ "apiVersion": "matter/schema/v1", "id": "b.thing", "version": "1.0.0", "title": "T",
        "definition": { "type": "object", "properties": { "name": { "type": "string" } } } }), "user").unwrap();
    schemas::register(&c, &json!({ "apiVersion": "matter/schema/v1", "id": "b.thing", "version": "1.1.0", "title": "T",
        "definition": { "type": "object", "properties": { "name": { "type": "string" }, "file": { "type": "string", "format": "asset-ref", "default": asset } } } }), "user").unwrap();
    db::create_collection(&mut c, "b", "things", "Things", "b.thing@1.0.0").unwrap();
    db::insert_record(&mut c, "b", "b", "things", None, &json!({ "name": "n" })).unwrap();
    let p = db::preview_migration(&c, "b", "b", "things", "b.thing@1.1.0").unwrap();
    assert!(!p.can_proceed && p.incompatible[0].problems.contains("isn't one this app can open"), "{p:?}");
    assert_eq!(db::migrate_collection(&mut c, "b", "b", "things", "b.thing@1.1.0", &p).unwrap_err().code(), "INVALID");
    assert_eq!(db::pinned_schema(&c, "b", "things").unwrap(), "b.thing@1.0.0");
}

// ---------- I: schema dependencies include what installed packages require ----------

#[test]
fn a_required_family_keeps_at_least_one_version() {
    let c = mem();
    // Missing dependencies, through requires or through a collection setting, stop the install.
    assert!(install(&c, "acme.planner", json!(["collection.read"]), json!({ "requires": ["student.assignment@1"] })).unwrap_err().to_string().contains("isn't installed"));
    assert!(install(&c, "acme.board", json!(["collection.read"]), json!({ "collections": { "collectionId": "student.assignment@1" } })).unwrap_err().to_string().contains("isn't installed"));
    assert!(packages::list(&c).unwrap().is_empty());

    schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
    schemas::register(&c, &assignment("1.1.0", json!({ "note": { "type": "string" } })), "user").unwrap();
    install(&c, "acme.planner", json!(["collection.read"]), json!({ "requires": ["student.assignment@1"] })).unwrap();
    install(&c, "acme.board", json!(["collection.read"]), json!({ "collections": { "collectionId": "student.assignment@1" } })).unwrap();

    // Either version alone satisfies both, so one may go; the last one may not, and the refusal says who needs it.
    schemas::delete(&c, "student.assignment@1.0.0").unwrap();
    let err = schemas::delete(&c, "student.assignment@1.1.0").unwrap_err().to_string();
    assert!(err.contains("acme.planner@1.0.0") && err.contains("acme.board@1.0.0"), "{err}");
    let listed = schemas::list(&c).unwrap().into_iter().find(|s| s.reference == "student.assignment@1.1.0").unwrap();
    assert_eq!(listed.used_by.len(), 2);

    // Once nobody needs it, it can go.
    packages::uninstall(&c, "acme.planner@1.0.0").unwrap();
    packages::uninstall(&c, "acme.board@1.0.0").unwrap();
    schemas::delete(&c, "student.assignment@1.1.0").unwrap();
}

#[test]
fn uninstalling_a_provider_keeps_its_schemas_for_whoever_still_needs_them() {
    let mut c = mem();
    let doc: Value = serde_json::from_str(include_str!("../../../../docs/packages/habit-tracker.json")).unwrap();
    packages::install(&c, &doc["manifest"], doc["digest"].as_str().unwrap(), "file").unwrap();
    install(&c, "acme.streaks", json!(["collection.read"]), json!({ "requires": ["example.habits.habit@1"] })).unwrap();

    packages::uninstall(&c, "example.habits@1.0.0").unwrap();
    assert!(schemas::get(&c, "example.habits.habit@1.0.0").unwrap().is_some(), "schemas outlive their package");
    assert!(schemas::delete(&c, "example.habits.habit@1.0.0").unwrap_err().to_string().contains("acme.streaks@1.0.0"));

    // A collection pinning it keeps it too, after every package is gone.
    commit_app(&mut c, "h", graph("h", 1, json!({}), json!({})), &[]);
    db::create_collection(&mut c, "h", "habits", "Habits", "example.habits.habit@1.0.0").unwrap();
    packages::uninstall(&c, "acme.streaks@1.0.0").unwrap();
    assert!(schemas::delete(&c, "example.habits.habit@1.0.0").unwrap_err().to_string().contains("h/habits"));
}

// ---------- J: a grant covers one package version and one collection ----------

fn notes_block(package: &str, collection: &str) -> Value {
    json!({ "package": package, "config": { "collectionId": collection } })
}

#[test]
fn re_pointing_or_upgrading_a_block_asks_again() {
    let mut c = mem();
    commit(&mut c, "a", graph("a", 1, json!({ "n": notes_block("matter.notes@1.0.0", "notes") }), json!({})), &["n:collection.read"], None).unwrap();
    db::authorize(&c, "a", "n", "collection.read", Some("notes")).unwrap();

    // Same block, same capability, another collection: that's new access, not an edit.
    let moved = graph("a", 2, json!({ "n": notes_block("matter.notes@1.0.0", "secrets") }), json!({}));
    assert_eq!(pending(&c, "a", &moved, &["n:collection.read"]), ["@scope:n:collection.read=matter.notes@1.0.0>a/secrets"]);
    assert_eq!(commit(&mut c, "a", moved.clone(), &["n:collection.read"], Some(&[])).unwrap_err().code(), "GRANT_MISSING");
    commit(&mut c, "a", moved, &["n:collection.read"], None).unwrap();
    db::authorize(&c, "a", "n", "collection.read", Some("secrets")).unwrap();
    assert_eq!(db::authorize(&c, "a", "n", "collection.read", Some("notes")).unwrap_err().code(), "GRANT_MISSING");

    // A new package version is asked about too, even with the same capabilities.
    let upgraded = graph("a", 3, json!({ "n": notes_block("matter.notes@1.1.0", "secrets") }), json!({}));
    assert_eq!(pending(&c, "a", &upgraded, &["n:collection.read"]), ["@scope:n:collection.read=matter.notes@1.1.0>a/secrets"]);

    // A second block doesn't borrow the first one's yes.
    let twin = graph("a", 3, json!({ "n": notes_block("matter.notes@1.0.0", "secrets"), "n2": notes_block("matter.notes@1.0.0", "secrets") }), json!({}));
    assert_eq!(pending(&c, "a", &twin, &["n:collection.read", "n2:collection.read"]).len(), 2);

    // Removing the block revokes it.
    commit(&mut c, "a", graph("a", 3, json!({}), json!({})), &[], None).unwrap();
    assert!(db::grants(&c, "a").unwrap().is_empty());
}

#[test]
fn a_config_change_that_skipped_the_commit_path_gets_no_access() {
    let mut c = mem();
    commit(&mut c, "a", graph("a", 1, json!({ "n": notes_block("matter.notes@1.0.0", "notes") }), json!({})), &["n:collection.read"], None).unwrap();
    // The stored graph says something else now, but nobody approved it: the config isn't proof.
    let forged = graph("a", 1, json!({ "n": notes_block("matter.notes@1.0.0", "secrets") }), json!({}));
    c.execute("UPDATE revisions SET graph_json = ?1", [forged.to_string()]).unwrap();
    assert!(db::authorize(&c, "a", "n", "collection.read", Some("secrets")).unwrap_err().to_string().contains("changed since it was allowed"));
}

#[test]
fn a_block_behind_a_binding_is_scoped_to_the_binding_target() {
    let mut c = mem();
    for app in ["work", "other"] {
        commit_app(&mut c, app, graph(app, 1, json!({}), json!({})), &[]);
        db::create_collection(&mut c, app, "notes", "Notes", "matter.note@1.0.0").unwrap();
    }
    let at = |n: i64, target: &str| graph("home", n, json!({ "n": notes_block("matter.notes@1.0.0", "shared") }), json!({ "shared": { "app": target, "collection": "notes" } }));
    commit(&mut c, "home", at(1, "work"), &["n:collection.write"], None).unwrap();
    assert_eq!(crate::scoped(&c, "home", "n", "collection.write", "shared").unwrap().0, "work");
    let mut asked = pending(&c, "home", &at(2, "other"), &["n:collection.write"]);
    asked.sort();
    assert_eq!(asked, ["@bind:shared=other/notes", "@scope:n:collection.write=matter.notes@1.0.0>other/notes"]);
}

#[test]
fn legacy_grants_are_frozen_to_what_the_layout_uses_now() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("m.sqlite");
    {
        let mut c = db::open(&path).unwrap();
        commit(&mut c, "a", graph("a", 1, json!({ "n": notes_block("matter.notes@1.0.0", "notes") }), json!({})), &["n:collection.read"], None).unwrap();
        // What a Phase 9 (v3) store holds: plain block grants and nothing else.
        c.execute_batch("DELETE FROM grants WHERE grant_key LIKE '@scope:%'; PRAGMA user_version = 3;").unwrap();
        assert!(db::authorize(&c, "a", "n", "collection.read", Some("notes")).is_err());
    }
    let c = db::open(&path).unwrap();
    db::authorize(&c, "a", "n", "collection.read", Some("notes")).unwrap();
    assert_eq!(
        db::grants(&c, "a").unwrap().into_iter().collect::<Vec<_>>(),
        ["@scope:n:collection.read=matter.notes@1.0.0>a/notes", "n:collection.read"],
        "nothing beyond what the current layout reaches"
    );
}

// ---------- K: a package's schema family holds on every path ----------

fn board(c: &Connection) {
    schemas::register(c, &assignment("1.0.0", json!({})), "user").unwrap();
    install(c, "acme.board", json!(["collection.read", "collection.write"]), json!({ "collections": { "collectionId": "student.assignment@1" } })).unwrap();
}

fn board_at(app: &str, n: i64, collection: &str, bindings: Value) -> Value {
    graph(app, n, json!({ "b": { "package": "acme.board@1.0.0", "config": { "collectionId": collection } } }), bindings)
}

#[test]
fn the_first_write_creates_the_family_the_package_expects() {
    let mut c = mem();
    board(&c);
    commit(&mut c, "p", board_at("p", 1, "work", json!({})), &["b:collection.read", "b:collection.write"], None).unwrap();
    let task = json!({ "title": "x", "status": "todo" });
    assert!(block_create(&mut c, "p", "b", "work", Some("matter.task@1".into()), &task).unwrap_err().to_string().contains("expects student.assignment@1"));
    assert!(db::list_collections(&c, "p").unwrap().is_empty(), "no wrong collection left behind");
    let r = block_create(&mut c, "p", "b", "work", None, &json!({ "title": "Essay" })).unwrap();
    assert_eq!((db::pinned_schema(&c, "p", "work").unwrap().as_str(), &r.values["completed"]), ("student.assignment@1.0.0", &json!(false)));
}

#[test]
fn existing_shared_and_new_collections_must_match_the_family() {
    let mut c = mem();
    board(&c);
    commit_app(&mut c, "p", graph("p", 1, json!({}), json!({})), &[]);
    db::create_collection(&mut c, "p", "tasks", "Tasks", "matter.task@1.0.0").unwrap();
    commit_app(&mut c, "q", graph("q", 1, json!({}), json!({})), &[]);
    db::create_collection(&mut c, "q", "tasks", "Tasks", "matter.task@1.0.0").unwrap();
    let wanted = ["b:collection.read"];

    // Pointing the block at an existing collection of another kind is refused when it's configured...
    assert!(commit(&mut c, "p", board_at("p", 2, "tasks", json!({})), &wanted, None).unwrap_err().to_string().contains("works with student.assignment@1"));
    // ...and through a binding just the same.
    let shared = board_at("p", 2, "theirs", json!({ "theirs": { "app": "q", "collection": "tasks" } }));
    assert!(commit(&mut c, "p", shared, &wanted, None).unwrap_err().to_string().contains("(from q)"));

    // A name nothing holds yet is fine, but creating it with the wrong kind of data is not.
    commit(&mut c, "p", board_at("p", 2, "later", json!({})), &wanted, None).unwrap();
    assert!(db::create_collection(&mut c, "p", "later", "Later", "matter.task@1.0.0").unwrap_err().to_string().contains("expects later"));
    db::create_collection(&mut c, "p", "later", "Later", "student.assignment@1.0.0").unwrap();
    assert_eq!(db::query_records(&c, "p", "later", &Query::default()).unwrap().total, 0);

    // A mismatch that predates these checks is caught when the block reads, with what to do.
    c.execute("UPDATE collections SET schema_id = 'matter.task@1.0.0' WHERE app_id = 'p' AND id = 'later'", []).unwrap();
    assert!(crate::scoped(&c, "p", "b", "collection.read", "later").unwrap_err().to_string().contains("point it at a student.assignment@1 collection"));
}

#[test]
fn a_migration_cannot_move_a_collection_out_from_under_a_block() {
    let mut c = mem();
    board(&c);
    schemas::register(&c, &assignment("1.1.0", json!({ "note": { "type": "string" } })), "user").unwrap();
    schemas::register(&c, &assignment("2.0.0", json!({})), "user").unwrap();
    commit_app(&mut c, "q", graph("q", 1, json!({}), json!({})), &[]);
    db::create_collection(&mut c, "q", "work", "Work", "student.assignment@1.0.0").unwrap();
    // p's block reaches q's collection through a binding; q's own Data tab tries to migrate it.
    commit(&mut c, "p", board_at("p", 1, "theirs", json!({ "theirs": { "app": "q", "collection": "work" } })), &["b:collection.read"], None).unwrap();
    assert!(db::preview_migration(&c, "q", "q", "work", "student.assignment@2.0.0").unwrap_err().to_string().contains("b in p works with student.assignment@1"));
    let p = db::preview_migration(&c, "q", "q", "work", "student.assignment@1.1.0").unwrap();
    db::migrate_collection(&mut c, "q", "q", "work", "student.assignment@1.1.0", &p).unwrap();
}

// ---------- L: a migration applies only the preview that was approved ----------

#[test]
fn records_added_after_the_preview_stop_the_migration() {
    let mut c = mem();
    commit_app(&mut c, "p", graph("p", 1, json!({}), json!({})), &[]);
    schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
    schemas::register(&c, &assignment("1.1.0", json!({ "priority": { "type": "integer", "default": 2 } })), "user").unwrap();
    db::create_collection(&mut c, "p", "a", "A", "student.assignment@1.0.0").unwrap();
    db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "one" })).unwrap();
    let seen = db::preview_migration(&c, "p", "p", "a", "student.assignment@1.1.0").unwrap();
    db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "two" })).unwrap();
    assert_eq!(db::migrate_collection(&mut c, "p", "p", "a", "student.assignment@1.1.0", &seen).unwrap_err().code(), "VERSION_CONFLICT");
    assert!(db::list_records(&c, "p", "a").unwrap().iter().all(|r| r.version == 1 && r.values.get("priority").is_none()));
    assert_eq!(db::pinned_schema(&c, "p", "a").unwrap(), "student.assignment@1.0.0");
}

// ---------- M: generic export knows no domain ----------

#[test]
fn export_of_a_custom_model_has_no_research_extras() {
    let tmp = tempdir().unwrap();
    let mut c = db::open(&tmp.path().join("m.sqlite")).unwrap();
    commit_app(&mut c, "p", graph("p", 1, json!({}), json!({})), &[]);
    schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
    db::create_collection(&mut c, "p", "a", "A", "student.assignment@1.0.0").unwrap();
    db::insert_record(&mut c, "p", "p", "a", None, &json!({ "title": "Essay" })).unwrap();
    let dest = tmp.path().join("out");
    assert_eq!(export::export_workspace(&c, &tmp.path().join("assets"), "p", &dest).unwrap().records, 1);
    let names: Vec<String> = fs::read_dir(&dest).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(names.contains(&"workspace.json".to_owned()) && !names.contains(&"notes.md".to_owned()), "{names:?}");
    let bundle: Value = serde_json::from_slice(&fs::read(dest.join("workspace.json")).unwrap()).unwrap();
    assert_eq!((bundle["format"].clone(), bundle["collections"][0]["records"][0]["values"]["completed"].clone()), (json!(2), json!(false)));
}
