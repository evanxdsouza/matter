//! Phase 9 acceptance (tests A–G in PHASES.md), against the host functions the commands call.
//! Two unrelated data models below exist only as schema documents: no code knows them.

use crate::db::tests::commit_app;
use crate::db::{self, Query};
use crate::{assets, export, packages, recovery, schemas};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use tempfile::tempdir;

fn blank(app: &str) -> Value {
    json!({ "schemaVersion": 1, "appId": app, "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } })
}

fn q(v: Value) -> Query {
    serde_json::from_value(v).unwrap()
}

fn titles(page: &db::Page, field: &str) -> Vec<String> {
    page.records.iter().map(|r| r.values[field].as_str().unwrap_or("").to_owned()).collect()
}

fn assignment(version: &str, extra: Value) -> Value {
    let mut props = json!({
        "title": { "type": "string", "minLength": 1 },
        "subject": { "type": "string" },
        "deadline": { "type": ["string", "null"], "format": "date" },
        "completed": { "type": "boolean", "default": false }
    });
    for (k, v) in extra.as_object().unwrap() {
        props[k] = v.clone();
    }
    json!({ "apiVersion": "matter/schema/v1", "id": "student.assignment", "version": version, "title": "Assignment",
        "definition": { "type": "object", "required": ["title", "subject", "completed"], "additionalProperties": false, "properties": props } })
}

// ---------- A: a populated Phase 8 (v2) store upgrades without losing anything ----------

const V2: &str = r#"
CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE apps (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL, head_revision_id TEXT);
CREATE TABLE revisions (id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), parent_id TEXT REFERENCES revisions(id), number INTEGER NOT NULL,
  graph_json TEXT NOT NULL, digest TEXT NOT NULL, author TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (app_id, number));
CREATE TABLE grants (app_id TEXT NOT NULL REFERENCES apps(id), grant_key TEXT NOT NULL, PRIMARY KEY (app_id, grant_key));
CREATE TABLE collections (workspace_id TEXT NOT NULL REFERENCES workspaces(id), app_id TEXT NOT NULL, id TEXT NOT NULL, schema_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, app_id, id));
CREATE TABLE records (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, app_id TEXT NOT NULL, collection_id TEXT NOT NULL, values_json TEXT NOT NULL,
  version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id, app_id, collection_id) REFERENCES collections(workspace_id, app_id, id));
CREATE TABLE assets (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), sha256 TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (workspace_id, sha256));
CREATE TABLE packages (workspace_id TEXT NOT NULL REFERENCES workspaces(id), key TEXT NOT NULL, digest TEXT NOT NULL, manifest_json TEXT NOT NULL,
  source TEXT NOT NULL, installed_at TEXT NOT NULL, PRIMARY KEY (workspace_id, key));
CREATE INDEX records_by_collection ON records(workspace_id, app_id, collection_id, created_at);
INSERT INTO workspaces VALUES ('default', 'Personal', '{}', '2026-01-01');
INSERT INTO apps VALUES ('research', 'default', 'Thesis reading', NULL);
INSERT INTO collections VALUES ('default', 'research', 'sources', 'matter.source@1'), ('default', 'research', 'notes', 'matter.note@1'),
  ('default', 'research', 'tasks', 'matter.task@1');
INSERT INTO records VALUES
  ('s1', 'default', 'research', 'sources', '{"title":"Smith 2024","type":"pdf","authors":["Smith"],"assetId":"asset-1"}', 2, '2026-01-02', '2026-01-03'),
  ('n1', 'default', 'research', 'notes', '{"content":"Key claim","sourceId":"s1","page":4,"quote":"the effect holds"}', 1, '2026-01-04', '2026-01-04'),
  ('n2', 'default', 'research', 'notes', '{"content":"loose","sourceId":""}', 5, '2026-01-05', '2026-01-06'),
  ('t1', 'default', 'research', 'tasks', '{"title":"Draft intro","status":"doing","dueAt":"2027-01-10","extra":"kept"}', 3, '2026-01-07', '2026-01-08');
INSERT INTO assets VALUES ('asset-1', 'default', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'application/pdf', 13, 'Smith 2024.pdf', '2026-01-02');
PRAGMA user_version = 2;
"#;

fn research_graph(revision: i64) -> Value {
    json!({ "schemaVersion": 1, "appId": "research", "revision": revision,
        "instances": {
            "sources": { "package": "matter.sources@1.0.0", "config": { "collectionId": "sources" } },
            "notes": { "package": "matter.notes@1.0.0", "config": { "collectionId": "notes" } },
            "tasks": { "package": "matter.tasks@1.0.0", "config": { "collectionId": "tasks" } } },
        "edges": [], "layout": { "panels": [] } })
}

fn v2_store(path: &std::path::Path) {
    let c = Connection::open(path).unwrap();
    c.execute_batch(V2).unwrap();
    // Two revisions of history, written the way Phase 8 wrote them.
    for (id, parent, n) in [("r1", None, 1), ("r2", Some("r1"), 2)] {
        let g = research_graph(n);
        c.execute(
            "INSERT INTO revisions VALUES (?1, 'research', ?2, ?3, ?4, ?5, 'user', 't', '2026-01-01')",
            rusqlite::params![id, parent, n, g.to_string(), db::digest(&g)],
        )
        .unwrap();
    }
    c.execute_batch(
        "UPDATE apps SET head_revision_id = 'r2';
         INSERT INTO grants VALUES ('research', 'sources:collection.read'), ('research', 'sources:asset.read'), ('research', 'notes:collection.write');",
    )
    .unwrap();
}

#[test]
fn a_phase8_research_store_upgrades_without_losing_anything() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("matter.sqlite");
    v2_store(&path);
    let before: Vec<(String, String, i64)> = {
        let c = Connection::open(&path).unwrap();
        let mut s = c.prepare("SELECT id, values_json, version FROM records ORDER BY id").unwrap();
        let rows = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        rows
    };

    let c = db::open(&path).unwrap();
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(version, 5);
    // Every record is still there, byte for byte, in the same app and version.
    let after: Vec<(String, String, i64)> = {
        let mut s = c.prepare("SELECT id, values_json, version FROM records WHERE app_id = 'research' ORDER BY id").unwrap();
        let rows = s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap();
        rows
    };
    assert_eq!(before, after);
    // Collections are now explicit and pinned to an exact registered version.
    let cols = db::list_collections(&c, "research").unwrap();
    let pins: Vec<(&str, &str, i64)> = cols.iter().map(|x| (x.id.as_str(), x.schema.as_str(), x.records)).collect();
    assert_eq!(pins, [("notes", "matter.note@1.0.0", 2), ("sources", "matter.source@1.0.0", 1), ("tasks", "matter.task@1.0.0", 1)]);
    assert_eq!(cols[1].created_at, "2026-01-02");
    // The empty sourceId passed v2's looser check but isn't a record reference: flagged, not dropped.
    let notes = db::list_records(&c, "research", "notes").unwrap();
    assert!(notes[1].problems.as_deref().unwrap().contains("sourceId"), "{:?}", notes[1]);
    assert!(notes[0].problems.is_none());
    assert_eq!(cols[0].flagged, 1);
    // Blocks keep working on the migrated data, and a valid edit clears the flag.
    let fixed = db::update_record(&c, "research", "research", "notes", "n2", &json!({ "content": "loose", "sourceId": null }), 5).unwrap();
    assert!(fixed.problems.is_none());
    let mut c = c;
    db::create_record(&mut c, "research", "tasks", "matter.task@1", &json!({ "title": "New", "status": "todo" })).unwrap();
    // History, health, migration twice.
    assert_eq!(db::history(&c, "research", 10).unwrap().len(), 2);
    assert!(recovery::check(&c).unwrap().ok);
    db::migrate(&c).unwrap();
    assert_eq!(db::count_records(&c).unwrap(), 5);
}

#[test]
fn an_old_backup_restores_and_upgrades() {
    let tmp = tempdir().unwrap();
    let store = tmp.path().join("assets");
    fs::create_dir_all(&store).unwrap();
    let backups = tmp.path().join("backups");
    let old = backups.join("100");
    fs::create_dir_all(&old).unwrap();
    v2_store(&old.join("matter.sqlite"));
    Connection::open(old.join("matter.sqlite")).unwrap().execute("DELETE FROM assets", []).unwrap();
    fs::write(old.join("assets.json"), br#"{"format":1,"assets":[]}"#).unwrap();

    let mut live = db::open(&tmp.path().join("matter.sqlite")).unwrap();
    recovery::restore(&mut live, &store, &backups, "100", 200).unwrap();
    assert_eq!(db::list_records(&live, "research", "notes").unwrap().len(), 2);
    assert_eq!(db::list_collections(&live, "research").unwrap()[0].schema, "matter.note@1.0.0");
    // ...and the restored store backs up again with its schemas.
    let report = assets::backup(&live, &store, &backups.join("300")).unwrap();
    let copy = Connection::open(backups.join("300/matter.sqlite")).unwrap();
    assert_eq!(report.records, 4);
    assert!(schemas::get(&copy, "matter.task@1.0.0").unwrap().is_some());
}

#[test]
fn a_broken_migration_leaves_the_store_at_v2() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("matter.sqlite");
    v2_store(&path);
    Connection::open(&path).unwrap().execute("UPDATE collections SET schema_id = 'mystery@7' WHERE id = 'tasks'", []).unwrap();
    assert!(db::open(&path).is_err());
    let c = Connection::open(&path).unwrap();
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    let has_name: bool = c.prepare("SELECT 1 FROM pragma_table_info('collections') WHERE name = 'name'").unwrap().exists([]).unwrap();
    assert_eq!((version, has_name), (2, false), "nothing half-applied");
}

// ---------- B: Student Planner, entirely through the generic interfaces ----------

#[test]
fn a_student_planner_needs_only_a_schema() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("matter.sqlite");
    let ids: Vec<String> = {
        let mut c = db::open(&path).unwrap();
        commit_app(&mut c, "planner", blank("planner"), &[]);
        db::rename_app(&c, "planner", "Student Planner").unwrap();
        schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
        db::create_collection(&mut c, "planner", "assignments", "Assignments", "student.assignment@1.0.0").unwrap();
        let rows = [
            json!({ "title": "Essay", "subject": "History", "completed": false, "deadline": "2027-02-01" }),
            json!({ "title": "Lab report", "subject": "Chemistry", "completed": true, "deadline": "2027-01-15" }),
            json!({ "title": "Problem set", "subject": "Maths", "completed": false, "deadline": null }),
            json!({ "title": "Reading", "subject": "History", "completed": false, "deadline": "2027-01-20" }),
        ];
        let ids = rows.iter().map(|v| db::insert_record(&mut c, "planner", "planner", "assignments", None, v).unwrap().id).collect();
        for bad in [
            json!({ "title": "x", "subject": "y", "completed": "yes" }),
            json!({ "title": "x", "subject": 3, "completed": false }),
            json!({ "title": "x", "subject": "y", "completed": false, "deadline": "next week" }),
            json!({ "title": "x", "subject": "y", "completed": false, "grade": "A" }),
            json!({ "subject": "y", "completed": false }),
        ] {
            assert_eq!(db::insert_record(&mut c, "planner", "planner", "assignments", None, &bad).unwrap_err().code(), "INVALID", "{bad}");
        }
        ids
    };

    // "Restart Matter": a fresh connection to the same file.
    let c = db::open(&path).unwrap();
    let open = db::query_records(&c, "planner", "assignments", &q(json!({ "filter": [{ "field": "completed", "op": "eq", "value": false }] }))).unwrap();
    assert_eq!(open.total, 3);
    let by_deadline = db::query_records(&c, "planner", "assignments", &q(json!({ "sort": [{ "field": "deadline" }] }))).unwrap();
    // Phase 11: empty values sort last, as the Sort block always did (was first, SQLite's NULL order).
    assert_eq!(titles(&by_deadline, "title"), ["Lab report", "Reading", "Essay", "Problem set"]);
    let due_soon = db::query_records(&c, "planner", "assignments", &q(json!({
        "filter": [{ "field": "deadline", "op": "lte", "value": "2027-01-31" }, { "field": "completed", "op": "eq", "value": false }] }))).unwrap();
    assert_eq!(titles(&due_soon, "title"), ["Reading"]);
    let page2 = db::query_records(&c, "planner", "assignments", &q(json!({ "sort": [{ "field": "title", "desc": true }], "limit": 2, "offset": 2 }))).unwrap();
    assert_eq!((page2.total, titles(&page2, "title")), (4, vec!["Lab report".to_string(), "Essay".into()]));

    let essay = db::get_record(&c, "planner", "assignments", &ids[0]).unwrap().unwrap();
    db::update_record(&c, "planner", "planner", "assignments", &essay.id, &json!({ "title": "Essay", "subject": "History", "completed": true, "deadline": "2027-02-01" }), 1).unwrap();
    drop(c);
    let c = db::open(&path).unwrap();
    let done = db::query_records(&c, "planner", "assignments", &q(json!({ "filter": [{ "field": "completed", "op": "eq", "value": true }] }))).unwrap();
    assert_eq!(done.total, 2);
    assert_eq!(db::list_apps(&c).unwrap()[0].name, "Student Planner");
}

// ---------- C: a second, unrelated domain ----------

#[test]
fn contacts_need_only_a_schema_too() {
    let mut c = db::tests::mem();
    commit_app(&mut c, "crm", blank("crm"), &[]);
    let contact = json!({ "apiVersion": "matter/schema/v1", "id": "people.contact", "version": "1.0.0", "title": "Contact",
        "definition": { "type": "object", "required": ["name"], "additionalProperties": false, "properties": {
            "name": { "type": "string", "minLength": 1, "maxLength": 120 },
            "organisation": { "type": ["string", "null"] },
            "email": { "type": ["string", "null"], "maxLength": 254 },
            "tags": { "type": "array", "maxItems": 20, "items": { "type": "string", "maxLength": 40 } },
            "address": { "type": "object", "properties": { "city": { "type": "string" }, "country": { "type": "string" } } } } } });
    schemas::register(&c, &contact, "user").unwrap();
    db::create_collection(&mut c, "crm", "contacts", "Contacts", "people.contact@1.0.0").unwrap();
    for v in [
        json!({ "name": "Ada Lovelace", "organisation": "Analytical Engines", "email": "ada@example.org", "tags": ["client", "vip"], "address": { "city": "London" } }),
        json!({ "name": "Grace Hopper", "organisation": "Navy", "tags": ["partner"] }),
        json!({ "name": "Linus", "organisation": null, "tags": ["client"] }),
    ] {
        db::insert_record(&mut c, "crm", "crm", "contacts", None, &v).unwrap();
    }
    assert_eq!(db::insert_record(&mut c, "crm", "crm", "contacts", None, &json!({ "name": "x", "tags": "client" })).unwrap_err().code(), "INVALID");
    assert_eq!(db::insert_record(&mut c, "crm", "crm", "contacts", None, &json!({ "name": "x", "address": { "city": 5 } })).unwrap_err().code(), "INVALID");
    let clients = db::query_records(&c, "crm", "contacts", &q(json!({ "filter": [{ "field": "tags", "op": "contains", "value": "client" }], "sort": [{ "field": "name" }] }))).unwrap();
    assert_eq!(titles(&clients, "name"), ["Ada Lovelace", "Linus"]);
    let navy = db::query_records(&c, "crm", "contacts", &q(json!({ "filter": [{ "field": "organisation", "op": "contains", "value": "NAV" }] }))).unwrap();
    assert_eq!(titles(&navy, "name"), ["Grace Hopper"]);
    let loners = db::query_records(&c, "crm", "contacts", &q(json!({ "filter": [{ "field": "organisation", "op": "empty", "value": true }] }))).unwrap();
    assert_eq!(titles(&loners, "name"), ["Linus"]);
}

// ---------- D: isolation, and bindings that need approval per target ----------

fn items_app(app: &str, bindings: Value, revision: i64) -> Value {
    json!({ "schemaVersion": 1, "appId": app, "revision": revision, "instances": {}, "edges": [], "layout": { "panels": [] }, "bindings": bindings })
}

fn commit(c: &mut Connection, app: &str, graph: Value, approve: bool) -> db::Result<db::Revision> {
    let parent = db::head(c, app).unwrap().map(|h| h.id);
    let rev = db::NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: app.into(), parent_id: parent.clone(), graph, author: "user".into(), reason: "t".into() };
    let approved: BTreeSet<String> = if approve { db::grants_needed(&rev.graph, &[]).unwrap().into_iter().collect() } else { BTreeSet::new() };
    db::commit_revision(c, &rev, parent.as_deref(), &[], &approved)
}

#[test]
fn same_named_collections_stay_apart_until_a_binding_is_approved() {
    let mut c = db::tests::mem();
    for app in ["home", "work", "other"] {
        commit_app(&mut c, app, blank(app), &[]);
        db::create_collection(&mut c, app, "items", "Items", "matter.task@1.0.0").unwrap();
        db::insert_record(&mut c, app, app, "items", None, &json!({ "title": format!("{app} secret"), "status": "todo" })).unwrap();
    }
    let (o, n) = db::resolve_collection(&c, "home", "items").unwrap();
    assert_eq!(titles(&db::query_records(&c, &o, &n, &Query::default()).unwrap(), "title"), ["home secret"]);

    // Without approval, binding to work's items is refused.
    let bound = items_app("home", json!({ "workItems": { "app": "work", "collection": "items" } }), 2);
    assert_eq!(commit(&mut c, "home", bound.clone(), false).unwrap_err().code(), "GRANT_MISSING");
    commit(&mut c, "home", bound, true).unwrap();
    let (o, n) = db::resolve_collection(&c, "home", "workItems").unwrap();
    assert_eq!(titles(&db::query_records(&c, &o, &n, &Query::default()).unwrap(), "title"), ["work secret"]);
    // The binding is one-way: in work, "workItems" is just an unknown name.
    assert_eq!(db::query_records(&c, "work", "workItems", &Query::default()).unwrap_err().code(), "NOT_FOUND");

    // Re-pointing the same name at another app is a new grant: it has to be approved again.
    let moved = items_app("home", json!({ "workItems": { "app": "other", "collection": "items" } }), 3);
    assert_eq!(db::pending_grants(&c, "home", &db::grants_needed(&moved, &[]).unwrap()).unwrap(), ["@bind:workItems=other/items"]);
    assert_eq!(commit(&mut c, "home", moved, false).unwrap_err().code(), "GRANT_MISSING");
    let (o, _) = db::resolve_collection(&c, "home", "workItems").unwrap();
    assert_eq!(o, "work", "nothing moved");

    // Revoking: drop the binding and access is gone, even if a stale grant were forged back in.
    commit(&mut c, "home", items_app("home", json!({}), 3), true).unwrap();
    let (o, _) = db::resolve_collection(&c, "home", "workItems").unwrap();
    assert_eq!(o, "home", "the name now means an own (nonexistent) collection, not work's");
    assert!(db::list_collections(&c, "home").unwrap().iter().all(|x| x.bound_to.is_none()));
}

#[test]
fn files_are_reachable_only_through_records_the_app_can_reach() {
    let tmp = tempdir().unwrap();
    let mut c = db::open(&tmp.path().join("m.sqlite")).unwrap();
    let store = tmp.path().join("assets");
    fs::create_dir_all(&store).unwrap();
    commit_app(&mut c, "a", blank("a"), &[]);
    commit_app(&mut c, "b", blank("b"), &[]);
    let pdf = tmp.path().join("p.pdf");
    fs::write(&pdf, b"%PDF-1.7 secret").unwrap();
    let rec = assets::import_sources(&mut c, &store, "a", "sources", &[pdf]).unwrap().records.remove(0);
    let asset = rec.values["assetId"].as_str().unwrap().to_owned();
    assert!(db::asset_reachable(&c, "a", &asset).unwrap());
    assert!(!db::asset_reachable(&c, "b", &asset).unwrap(), "knowing the id isn't enough");
    // Nor can b smuggle the id into its own record to gain access.
    db::create_collection(&mut c, "b", "sources", "Sources", "matter.source@1.0.0").unwrap();
    let smuggled = json!({ "title": "x", "type": "pdf", "authors": [], "assetId": asset });
    assert_eq!(db::check_asset_refs(&c, "b", "matter.source@1.0.0", &smuggled).unwrap_err().code(), "GRANT_MISSING");
    // An approved binding to a's sources is the sharing relationship that grants it.
    commit(&mut c, "b", items_app("b", json!({ "aSources": { "app": "a", "collection": "sources" } }), 2), true).unwrap();
    assert!(db::asset_reachable(&c, "b", &asset).unwrap());
}

// ---------- E: versions are pinned; migrations are previewed, all or nothing ----------

#[test]
fn collections_stay_pinned_and_migrate_only_when_they_fit() {
    let mut c = db::tests::mem();
    commit_app(&mut c, "planner", blank("planner"), &[]);
    schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
    db::create_collection(&mut c, "planner", "a", "A", "student.assignment@1.0.0").unwrap();
    db::insert_record(&mut c, "planner", "planner", "a", None, &json!({ "title": "Essay", "subject": "History", "completed": false })).unwrap();
    db::insert_record(&mut c, "planner", "planner", "a", None, &json!({ "title": "Lab", "subject": "Chem", "completed": true, "deadline": "2027-01-01" })).unwrap();

    // 1.1.0 adds a field with a default: compatible. Registering it moves nothing by itself.
    schemas::register(&c, &assignment("1.1.0", json!({ "priority": { "type": "integer", "minimum": 1, "maximum": 3, "default": 2 } })), "user").unwrap();
    assert_eq!(db::pinned_schema(&c, "planner", "a").unwrap(), "student.assignment@1.0.0");
    let first = db::preview_migration(&c, "planner", "planner", "a", "student.assignment@1.1.0").unwrap();
    assert_eq!((first.compatible, first.incompatible.len(), first.can_proceed), (2, 0, true));
    assert_eq!(first.changes, ["fills priority with its default in 2 records"]);
    assert_eq!(db::migrate_collection(&mut c, "planner", "planner", "a", "student.assignment@1.1.0", &first).unwrap().compatible, 2);
    let recs = db::list_records(&c, "planner", "a").unwrap();
    assert!(recs.iter().all(|r| r.values["priority"] == 2 && r.version == 2));

    // 1.2.0 requires a field with no default: one record can't follow, so nothing changes.
    let mut strict = assignment("1.2.0", json!({ "priority": { "type": "integer" }, "teacher": { "type": "string" } }));
    strict["definition"]["required"] = json!(["title", "subject", "completed", "deadline"]);
    schemas::register(&c, &strict, "user").unwrap();
    let p = db::preview_migration(&c, "planner", "planner", "a", "student.assignment@1.2.0").unwrap();
    assert_eq!((p.compatible, p.incompatible.len(), p.can_proceed), (1, 1, false));
    assert!(p.incompatible[0].problems.contains("deadline is required"));
    let before = db::list_records(&c, "planner", "a").unwrap();
    assert_eq!(db::migrate_collection(&mut c, "planner", "planner", "a", "student.assignment@1.2.0", &p).unwrap_err().code(), "INVALID");
    let after = db::list_records(&c, "planner", "a").unwrap();
    assert_eq!(before.iter().map(|r| (&r.values, r.version)).collect::<Vec<_>>(), after.iter().map(|r| (&r.values, r.version)).collect::<Vec<_>>());
    assert_eq!(db::pinned_schema(&c, "planner", "a").unwrap(), "student.assignment@1.1.0");
    // A stale preview can't be applied, and a schema can't be swapped for an unrelated one.
    assert_eq!(db::migrate_collection(&mut c, "planner", "planner", "a", "student.assignment@1.2.0", &first).unwrap_err().code(), "VERSION_CONFLICT");
    assert!(db::preview_migration(&c, "planner", "planner", "a", "matter.task@1.0.0").unwrap_err().to_string().contains("different schema"));
    // A version something pins can't be deleted; one nothing pins any more can.
    assert!(schemas::delete(&c, "student.assignment@1.1.0").is_err());
    schemas::delete(&c, "student.assignment@1.0.0").unwrap();
}

// ---------- F: a package brings a data model; no core change ----------

fn habits() -> (Value, String) {
    let doc: Value = serde_json::from_str(include_str!("../../../../docs/packages/habit-tracker.json")).unwrap();
    (doc["manifest"].clone(), doc["digest"].as_str().unwrap().to_owned())
}

#[test]
fn a_package_brings_its_own_data_model() {
    let mut c = db::tests::mem();
    let (manifest, digest) = habits();
    packages::install(&c, &manifest, &digest, "file").unwrap();
    let reg = schemas::list(&c).unwrap();
    let habit = reg.iter().find(|s| s.reference == "example.habits.habit@1.0.0").unwrap();
    assert_eq!(habit.owner, "package:example.habits");

    let graph = json!({ "schemaVersion": 1, "appId": "habits", "revision": 1,
        "instances": { "table": { "package": "example.habits@1.0.0", "config": { "collectionId": "habits" } } }, "edges": [], "layout": { "panels": [] } });
    commit_app(&mut c, "habits", graph, &["table:collection.read"]);
    db::create_collection(&mut c, "habits", "habits", "Habits", "example.habits.habit@1.0.0").unwrap();
    let r = db::insert_record(&mut c, "habits", "habits", "habits", None, &json!({ "name": "Run", "cadence": "daily" })).unwrap();
    assert_eq!(r.values["name"], "Run");
    assert_eq!(db::insert_record(&mut c, "habits", "habits", "habits", None, &json!({ "name": "Run", "cadence": "hourly" })).unwrap_err().code(), "INVALID");
    let reqs = packages::collection_requirements(&c, &db::head(&c, "habits").unwrap().unwrap().graph).unwrap();
    assert_eq!(reqs.iter().map(|r| (r.instance.as_str(), r.collection.as_str(), r.family.as_str())).collect::<Vec<_>>(), [("table", "habits", "example.habits.habit@1")]);

    // Integrity: a changed byte fails. Immutability: a new package version can't redefine 1.0.0,
    // and that failed install leaves nothing behind.
    let mut tampered = manifest.clone();
    tampered["data"]["provides"][0]["definition"]["properties"]["streak"]["minimum"] = json!(-5);
    assert_eq!(packages::install(&c, &tampered, &digest, "file").unwrap_err().code(), "INVALID");
    tampered["version"] = json!("1.0.1");
    let d = db::digest(&tampered);
    assert_eq!(packages::install(&c, &tampered, &d, "file").unwrap_err().code(), "VERSION_CONFLICT");
    assert!(packages::list(&c).unwrap().iter().all(|p| p.key != "example.habits@1.0.1"));

    // Dependencies: the schema can't go while a collection pins it, nor while its package is installed.
    assert!(schemas::delete(&c, "example.habits.habit@1.0.0").unwrap_err().to_string().contains("habits/habits"));
    db::delete_collection(&mut c, "habits", "habits").unwrap_err(); // the block still shows it
    let mut unused = schemas::list(&c).unwrap();
    unused.retain(|s| s.reference == "example.habits.habit@1.0.0");
    assert_eq!(unused[0].used_by, ["habits/habits", "example.habits@1.0.0 (needs example.habits.habit@1)"]);
    // Uninstall is refused while a block uses it; the schema outlives the package for the data's sake.
    assert_eq!(packages::uninstall(&c, "example.habits@1.0.0").unwrap_err().code(), "INVALID");
}

#[test]
fn package_data_declarations_are_checked_before_anything_is_written() {
    let c = db::tests::mem();
    let (manifest, _) = habits();
    let mut outside = manifest.clone();
    outside["data"]["provides"][0]["id"] = json!("matter.note");
    let d = db::digest(&outside);
    assert!(packages::install(&c, &outside, &d, "file").unwrap_err().to_string().contains("outside this package's namespace"));
    let mut needs = manifest.clone();
    needs["data"]["requires"] = json!(["acme.missing@1"]);
    let d = db::digest(&needs);
    assert!(packages::install(&c, &needs, &d, "file").unwrap_err().to_string().contains("isn't installed"));
    let mut script = manifest.clone();
    script["data"]["migrate"] = json!("DROP TABLE records");
    let d = db::digest(&script);
    assert_eq!(packages::install(&c, &script, &d, "file").unwrap_err().code(), "INVALID");
    assert!(packages::list(&c).unwrap().is_empty());
    assert!(schemas::get(&c, "example.habits.habit@1.0.0").unwrap().is_none(), "no half-installed schema");
}

// ---------- G: hostile input ----------

#[test]
fn queries_are_bounded_and_never_become_sql() {
    let mut c = db::tests::mem();
    commit_app(&mut c, "p", blank("p"), &[]);
    db::create_collection(&mut c, "p", "t", "T", "matter.task@1.0.0").unwrap();
    db::insert_record(&mut c, "p", "p", "t", None, &json!({ "title": "a", "status": "todo" })).unwrap();
    let bad = [
        json!({ "filter": [{ "field": "title') OR 1=1 --", "op": "eq", "value": "x" }] }),
        json!({ "filter": [{ "field": "ghost", "op": "eq", "value": "x" }] }),
        json!({ "filter": [{ "field": "title", "op": "regex", "value": ".*" }] }),
        json!({ "filter": [{ "field": "title", "op": "eq", "value": { "$gt": "" } }] }),
        json!({ "filter": [{ "field": "status", "op": "lt", "value": true }] }),
        json!({ "limit": 0 }),
        json!({ "limit": 501 }),
        json!({ "sort": [{ "field": "title" }, { "field": "status" }, { "field": "dueAt" }, { "field": "createdAt" }] }),
        json!({ "filter": (0..9).map(|_| json!({ "field": "title", "op": "eq", "value": "a" })).collect::<Vec<_>>() }),
    ];
    for b in bad {
        assert_eq!(db::query_records(&c, "p", "t", &q(b.clone())).unwrap_err().code(), "INVALID", "{b}");
    }
    assert!(serde_json::from_value::<Query>(json!({ "sql": "SELECT * FROM grants" })).is_err());
    let quote = db::query_records(&c, "p", "t", &q(json!({ "filter": [{ "field": "title", "op": "eq", "value": "a' OR '1'='1" }] }))).unwrap();
    assert_eq!(quote.total, 0);
}

#[test]
fn rejected_writes_leave_nothing_behind() {
    let mut c = db::tests::mem();
    commit_app(&mut c, "p", blank("p"), &[]);
    // A first write that fails validation doesn't leave an empty auto-created collection.
    assert_eq!(db::create_record(&mut c, "p", "tasks", "matter.task@1", &json!({ "title": "x", "status": "maybe" })).unwrap_err().code(), "INVALID");
    assert!(db::list_collections(&c, "p").unwrap().is_empty());
    let huge = json!({ "title": "x", "status": "todo", "pad": "y".repeat(300 * 1024) });
    assert_eq!(db::create_record(&mut c, "p", "tasks", "matter.task@1", &huge).unwrap_err().code(), "INVALID");
    assert_eq!(db::count_records(&c).unwrap(), 0);
    // An unregistered or malformed schema is refused; so is a family that doesn't exist.
    assert!(db::create_collection(&mut c, "p", "x", "X", "acme.nope@1.0.0").is_err());
    assert!(db::create_collection(&mut c, "p", "x", "X", "matter.task@1").is_err());
    assert!(db::create_collection(&mut c, "p", "bad id!", "X", "matter.task@1.0.0").is_err());
    assert!(schemas::register(&c, &json!({ "apiVersion": "matter/schema/v1", "id": "a.b", "version": "1.0.0", "title": "x",
        "definition": { "type": "object", "properties": { "x": { "$ref": "file:///etc/passwd" } } } }), "user").is_err());
    assert!(schemas::list(&c).unwrap().iter().all(|s| s.owner == "matter"));
    // Collections in use can't be deleted out from under a block.
    let g = json!({ "schemaVersion": 1, "appId": "p", "revision": 2, "instances": { "t": { "package": "matter.tasks@1.0.0", "config": { "collectionId": "tasks" } } },
        "edges": [], "layout": { "panels": [] } });
    db::create_collection(&mut c, "p", "tasks", "Tasks", "matter.task@1.0.0").unwrap();
    commit_app(&mut c, "p", g, &[]);
    assert!(db::delete_collection(&mut c, "p", "tasks").unwrap_err().to_string().contains("take it off in Change"));
}

#[test]
fn export_carries_schemas_and_collection_metadata() {
    let tmp = tempdir().unwrap();
    let mut c = db::open(&tmp.path().join("m.sqlite")).unwrap();
    let store = tmp.path().join("assets");
    fs::create_dir_all(&store).unwrap();
    commit_app(&mut c, "planner", blank("planner"), &[]);
    schemas::register(&c, &assignment("1.0.0", json!({})), "user").unwrap();
    db::create_collection(&mut c, "planner", "assignments", "My assignments", "student.assignment@1.0.0").unwrap();
    db::insert_record(&mut c, "planner", "planner", "assignments", None, &json!({ "title": "Essay", "subject": "History", "completed": false })).unwrap();
    let dest = tmp.path().join("out");
    let report = export::export_workspace(&c, &store, "planner", &dest).unwrap();
    assert_eq!(report.records, 1);
    let bundle: Value = serde_json::from_slice(&fs::read(dest.join("workspace.json")).unwrap()).unwrap();
    assert_eq!(bundle["format"], 2);
    assert_eq!(bundle["collections"][0]["name"], "My assignments");
    assert_eq!(bundle["collections"][0]["schema"], "student.assignment@1.0.0");
    let doc = &bundle["schemas"][0]["doc"];
    assert_eq!(bundle["schemas"][0]["digest"], db::digest(doc));
    // Self-contained: the exported records validate against the exported schema alone.
    for r in bundle["collections"][0]["records"].as_array().unwrap() {
        assert!(schemas::validate(doc, &r["values"]).is_empty());
    }
    assert!(!dest.join("notes.md").exists(), "reading-block Markdown only when there is reading data");
}
