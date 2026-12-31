//! Phase 10 on the host: one contract registry for built-in and installed blocks, collection
//! families checked before anything exists, migration approval bound to what was previewed,
//! and two unrelated apps (Acceptance A and B) running on the same generic blocks.

use crate::db::tests::{commit_app, mem};
use crate::db::{self, HostError, NewRevision};
use crate::{after_commit, block_create, block_update, packages, schemas, scoped_query};
use rusqlite::Connection;
use serde_json::{json, Value};

const APPS: &str = include_str!("../../../../tests/fixtures/apps.json");
const GRANT_CASES: &str = include_str!("../../../../packages/protocol/fixtures/grant-cases.json");

fn fixture(name: &str) -> Value {
    serde_json::from_str::<Value>(APPS).unwrap()[name].clone()
}

fn try_commit(c: &mut Connection, app: &str, graph: Value) -> Result<db::Revision, HostError> {
    let parent = db::head(c, app).unwrap().map(|h| h.id);
    let rev = NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: app.into(), parent_id: parent.clone(), graph, author: "user".into(), reason: "t".into() };
    db::commit_revision(c, &rev, parent.as_deref(), &[], &Default::default())
}

fn app(id: &str, revision: i64, instances: Value) -> Value {
    json!({ "schemaVersion": 1, "appId": id, "revision": revision, "instances": instances, "edges": [], "layout": { "panels": [] } })
}

/// Registers the fixture's schema, commits its graph with the grants it needs, and fills its collection.
fn build(c: &mut Connection, name: &str, writer: &str) -> (String, String) {
    let f = fixture(name);
    let schema = schemas::register(c, &f["schema"], "user").unwrap();
    let app_id = f["graph"]["appId"].as_str().unwrap().to_owned();
    let collection = f["collection"].as_str().unwrap().to_owned();
    let query = format!("{collection}:collection.read");
    let write = format!("{writer}:collection.write");
    commit_app(c, &app_id, f["graph"].clone(), &[query.as_str(), write.as_str()]);
    db::create_collection(c, &app_id, &collection, &collection, &schema).unwrap();
    for values in f["records"].as_array().unwrap() {
        db::create_record(c, &app_id, &collection, &schema, values).unwrap();
    }
    (app_id, collection)
}

fn everything() -> db::Query {
    db::Query { filter: vec![], sort: vec![], limit: None, offset: None }
}

#[test]
fn built_in_contracts_resolve_and_cannot_be_replaced() {
    let c = mem();
    for key in ["matter.collection-query@1.0.0", "matter.update-record@1.0.0", "matter.notes@1.1.0", "matter.pdf-viewer@1.0.0"] {
        assert!(packages::is_built_in(key), "{key}");
        assert!(packages::manifest(&c, key).unwrap().is_some(), "{key}");
    }
    assert!(packages::manifest(&c, "matter.collection-query@9.9.9").unwrap().is_none());
    // Contracts are immutable: shipping someone else's bytes under a built-in key is refused.
    let mut fake = packages::manifest(&c, "matter.collection-query@1.0.0").unwrap().unwrap();
    fake["name"] = json!("Not the real one");
    let err = packages::install(&c, &fake, &db::digest(&fake), "test").unwrap_err();
    assert_eq!(err.code(), "VERSION_CONFLICT");
}

#[test]
fn a_built_in_block_answers_to_the_family_check() {
    let mut c = mem();
    commit_app(&mut c, "kit", app("kit", 1, json!({})), &[]);
    db::create_collection(&mut c, "kit", "reading", "Reading", "matter.task@1.0.0").unwrap();
    let wrong = app("kit", 2, json!({ "n": { "package": "matter.notes@1.1.0", "config": { "collectionId": "reading" } } }));
    assert!(try_commit(&mut c, "kit", wrong).unwrap_err().to_string().contains("matter.note@1"));
    // 1.0.0 declared no family, which is why it's kept as is and 1.1.0 is an explicit upgrade.
    let old = app("kit", 2, json!({ "n": { "package": "matter.notes@1.0.0", "config": { "collectionId": "reading" } } }));
    try_commit(&mut c, "kit", old).unwrap();
}

#[test]
fn blocks_that_disagree_about_a_collection_that_does_not_exist_yet_are_refused() {
    let mut c = mem();
    let both = app(
        "kit",
        1,
        json!({
            "n": { "package": "matter.notes@1.1.0", "config": { "collectionId": "later" } },
            "t": { "package": "matter.tasks@1.1.0", "config": { "collectionId": "later" } }
        }),
    );
    let err = try_commit(&mut c, "kit", both).unwrap_err();
    assert!(err.to_string().contains("later"), "{err}");
    assert!(db::head(&c, "kit").unwrap().is_none());
}

#[test]
fn a_built_in_block_starts_its_collection_with_its_own_family() {
    let mut c = mem();
    let g = app("kit", 1, json!({ "n": { "package": "matter.notes@1.1.0", "config": { "collectionId": "mine" } } }));
    commit_app(&mut c, "kit", g, &["n:collection.write"]);
    let err = block_create(&mut c, "kit", "n", "mine", Some("matter.task@1.0.0".into()), &json!({ "title": "x" })).unwrap_err();
    assert_eq!(err.code(), "INVALID");
    block_create(&mut c, "kit", "n", "mine", None, &json!({ "content": "first" })).unwrap();
    assert_eq!(schemas::family(&db::pinned_schema(&c, "kit", "mine").unwrap()), "matter.note@1");
}

#[test]
fn host_derives_the_same_grant_keys_as_the_renderer() {
    let cases: Value = serde_json::from_str(GRANT_CASES).unwrap();
    for case in cases["cases"].as_array().unwrap() {
        let wanted: Vec<String> = serde_json::from_value(case["grants"].clone()).unwrap();
        let expected: Vec<String> = serde_json::from_value(case["expected"].clone()).unwrap();
        assert_eq!(db::grants_needed(&case["graph"], &wanted).unwrap(), expected, "{}", case["name"]);
    }
}

#[test]
fn a_migration_preview_is_bound_to_the_exact_records_it_saw() {
    let mut c = mem();
    let (app_id, collection) = build(&mut c, "planner", "complete");
    let mut next = fixture("planner")["schema"].clone();
    next["version"] = json!("1.1.0");
    next["definition"]["properties"]["priority"] = json!({ "type": "string", "default": "normal" });
    schemas::register(&c, &next, "user").unwrap();

    let seen = db::preview_migration(&c, &app_id, &app_id, &collection, "student.assignment@1.1.0").unwrap();
    // Same counts, same outcome, one record edited: the approval no longer stands.
    let rec = db::list_records(&c, &app_id, &collection).unwrap().remove(0);
    let mut values = rec.values.clone();
    values["subject"] = json!("Changed");
    db::update_record(&c, &app_id, &app_id, &collection, &rec.id, &values, rec.version).unwrap();
    let now = db::preview_migration(&c, &app_id, &app_id, &collection, "student.assignment@1.1.0").unwrap();
    assert_eq!((now.compatible, now.can_proceed), (seen.compatible, seen.can_proceed));
    assert_ne!(now.fingerprint, seen.fingerprint);
    let err = db::migrate_collection(&mut c, &app_id, &app_id, &collection, "student.assignment@1.1.0", &seen).unwrap_err();
    assert_eq!(err.code(), "VERSION_CONFLICT");
    db::migrate_collection(&mut c, &app_id, &app_id, &collection, "student.assignment@1.1.0", &now).unwrap();
}

#[test]
fn change_notices_follow_only_successful_commits() {
    let mut told = 0;
    let _ = after_commit::<()>(Err(HostError::Invalid("no".into())), || told += 1);
    let _ = after_commit(Ok(()), || told += 1);
    assert_eq!(told, 1);
}

/// Acceptance A: query, filter, sort, table, count, selector and an update action, on a real
/// store, surviving a restart.
#[test]
fn acceptance_a_student_planner_on_the_real_store() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("matter.db");
    let mut c = db::open(&path).unwrap();
    let (app_id, collection) = build(&mut c, "planner", "complete");

    let data = scoped_query(&c, &app_id, "assignments", &collection, &everything()).unwrap();
    assert_eq!(data.collection, json!({ "owner": "planner", "id": "assignments", "schema": "student.assignment@1.0.0" }));
    assert_eq!(data.total, 3);
    // Defaults were applied on the way in, so the filter sees completed: false.
    assert!(data.records.iter().filter(|r| r.values["completed"] == json!(false)).count() == 2);

    let essay = data.records.iter().find(|r| r.values["title"] == "Essay").unwrap();
    let mut done = essay.values.clone();
    done["completed"] = json!(true);
    // The query block may read, not write; the action block may write.
    assert_eq!(block_update(&c, &app_id, "assignments", &collection, &essay.id, &done, essay.version).unwrap_err().code(), "GRANT_MISSING");
    block_update(&c, &app_id, "complete", &collection, &essay.id, &done, essay.version).unwrap();
    // A stale version is refused, never merged.
    assert_eq!(block_update(&c, &app_id, "complete", &collection, &essay.id, &done, essay.version).unwrap_err().code(), "VERSION_CONFLICT");
    assert_eq!(block_create(&mut c, &app_id, "table", &collection, None, &json!({ "title": "x" })).unwrap_err().code(), "GRANT_MISSING");
    let head = db::head(&c, &app_id).unwrap().unwrap();
    drop(c);

    let c = db::open(&path).unwrap();
    assert_eq!(db::head(&c, &app_id).unwrap().unwrap().id, head.id);
    let after = scoped_query(&c, &app_id, "assignments", &collection, &everything()).unwrap();
    assert_eq!(after.records.iter().filter(|r| r.values["completed"] == json!(false)).count(), 1);
}

/// Acceptance B: a CRM from the same blocks, with nothing CRM-specific in the host.
#[test]
fn acceptance_b_crm_uses_the_same_blocks_and_stays_apart() {
    let mut c = mem();
    build(&mut c, "planner", "complete");
    let (crm, contacts) = build(&mut c, "crm", "promote");
    let planner_packages: Vec<String> = fixture("planner")["graph"]["instances"].as_object().unwrap().values().map(|i| i["package"].as_str().unwrap().to_owned()).collect();
    for inst in fixture("crm")["graph"]["instances"].as_object().unwrap().values() {
        let key = inst["package"].as_str().unwrap();
        assert!(packages::is_built_in(key), "{key}");
        assert!(key == "matter.record-detail@1.0.0" || planner_packages.iter().any(|p| p == key), "{key}");
    }

    let data = scoped_query(&c, &crm, "contacts", &contacts, &everything()).unwrap();
    assert_eq!(data.total, 3);
    let lead = data.records.iter().find(|r| r.values["stage"] == "lead").unwrap();
    let mut active = lead.values.clone();
    active["stage"] = json!("active");
    block_update(&c, &crm, "promote", &contacts, &lead.id, &active, lead.version).unwrap();
    // The CRM can't reach the planner's data under the planner's collection name.
    assert!(scoped_query(&c, &crm, "contacts", "assignments", &everything()).is_err());
}
