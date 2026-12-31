//! Phase 11 on the host: one query semantics shared with the runtime (the same fixture runs in
//! packages/runtime/test/query.test.ts), pages and totals over thousands of records, and
//! collections that don't exist yet told apart from ones a block may not read.

use crate::db::tests::{commit_app, mem};
use crate::db::{self, Query};
use crate::{packages, schemas, scoped_query};
use rusqlite::Connection;
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../../packages/protocol/fixtures/query-cases.json");
const APPS: &str = include_str!("../../../../tests/fixtures/interactive.json");

fn cases() -> Value {
    serde_json::from_str(CASES).unwrap()
}

/// The fixture's records in one collection, with creation times one second apart so ties break
/// by creation order as the fixture expects (rows written in the same millisecond would tie).
fn seeded() -> Connection {
    let mut c = mem();
    let f = cases();
    let schema = schemas::register(&c, &f["schema"], "user").unwrap();
    commit_app(&mut c, "q", json!({ "schemaVersion": 1, "appId": "q", "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } }), &[]);
    db::create_collection(&mut c, "q", "rows", "Rows", &schema).unwrap();
    for (i, values) in f["records"].as_array().unwrap().iter().enumerate() {
        let rec = db::create_record(&mut c, "q", "rows", &schema, values).unwrap();
        c.execute("UPDATE records SET created_at = ?1, updated_at = ?1 WHERE id = ?2", (format!("2027-01-01T00:00:{i:02}Z"), &rec.id)).unwrap();
    }
    c
}

fn keys(page: &db::Page) -> Vec<String> {
    page.records.iter().map(|r| r.values["key"].as_str().unwrap().to_owned()).collect()
}

#[test]
fn the_shared_query_cases_give_the_same_answers_here() {
    let c = seeded();
    let f = cases();
    for case in f["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let q: Query = serde_json::from_value(case["query"].clone()).unwrap();
        let page = db::query_records(&c, "q", "rows", &q).unwrap_or_else(|e| panic!("{name}: {e}"));
        let want: Vec<String> = serde_json::from_value(case["keys"].clone()).unwrap();
        assert_eq!(keys(&page), want, "{name}");
        assert_eq!(page.total, case["total"].as_i64().unwrap(), "{name}");
        if let Some(summary) = case.get("summary") {
            let got = serde_json::to_value(page.summary.as_ref().unwrap()).unwrap();
            for (field, s) in summary.as_object().unwrap() {
                for part in ["count", "sum", "min", "max"] {
                    assert_eq!(got[field][part].as_f64(), s[part].as_f64(), "{name}: {field}.{part}");
                }
            }
        }
    }
    for case in f["refused"].as_array().unwrap() {
        let q: Query = serde_json::from_value(case["query"].clone()).unwrap();
        let err = db::query_records(&c, "q", "rows", &q).unwrap_err();
        assert_eq!(err.code(), "INVALID", "{}", case["name"]);
    }
}

#[test]
fn pages_over_thousands_of_records_are_exact_and_never_overlap() {
    let mut c = mem();
    let schema = schemas::register(&c, &json!({ "apiVersion": "matter/schema/v1", "id": "test.expense", "version": "1.0.0", "title": "Expense",
        "definition": { "type": "object", "required": ["amount", "category"], "properties": {
            "amount": { "type": "number" }, "category": { "type": "string" }, "note": { "type": ["string", "null"] } } } }), "user").unwrap();
    commit_app(&mut c, "money", json!({ "schemaVersion": 1, "appId": "money", "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } }), &[]);
    db::create_collection(&mut c, "money", "spent", "Spent", &schema).unwrap();
    let amount = |i: i64| ((i * 37) % 1000) as f64 / 4.0;
    for i in 0..2600 {
        let category = ["food", "rent", "travel"][(i % 3) as usize];
        db::create_record(&mut c, "money", "spent", &schema, &json!({ "amount": amount(i), "category": category, "note": if i % 5 == 0 { Value::Null } else { json!(format!("n{i}")) } })).unwrap();
    }
    let kept: Vec<f64> = (0..2600).filter(|i| i % 3 != 1).map(amount).collect();
    let mut seen = vec![];
    let mut ids = std::collections::BTreeSet::new();
    for offset in (0..).step_by(500) {
        let q: Query = serde_json::from_value(json!({ "filter": [{ "field": "category", "op": "ne", "value": "rent" }],
            "sort": [{ "field": "amount", "desc": true }], "summarize": ["amount"], "limit": 500, "offset": offset })).unwrap();
        let page = db::query_records(&c, "money", "spent", &q).unwrap();
        assert_eq!(page.total, kept.len() as i64);
        let s = &page.summary.as_ref().unwrap()["amount"];
        assert_eq!(s.count, kept.len() as i64);
        assert!((s.sum.unwrap() - kept.iter().sum::<f64>()).abs() < 1e-6);
        if page.records.is_empty() {
            break;
        }
        for r in &page.records {
            assert!(ids.insert(r.id.clone()), "{} came back twice", r.id);
            seen.push(r.values["amount"].as_f64().unwrap());
        }
    }
    assert_eq!(seen.len(), kept.len());
    assert!(seen.windows(2).all(|w| w[0] >= w[1]), "pages are in order");
}

#[test]
fn a_collection_that_does_not_exist_yet_is_not_a_failure_and_not_a_secret() {
    let mut c = mem();
    let graph = json!({ "schemaVersion": 1, "appId": "p", "revision": 1, "edges": [], "layout": { "panels": [] },
        "instances": { "list": { "package": "matter.collection-query@1.0.0", "config": { "collectionId": "later" } },
                       "other": { "package": "matter.collection-query@1.0.0", "config": { "collectionId": "later" } } } });
    commit_app(&mut c, "p", graph, &["list:collection.read"]);
    let err = scoped_query(&c, "p", "list", "later", &Query::default()).err().unwrap();
    assert_eq!(err.code(), "COLLECTION_UNINITIALIZED");
    // A block without the grant learns nothing about whether it exists.
    assert_eq!(scoped_query(&c, "p", "other", "later", &Query::default()).err().unwrap().code(), "GRANT_MISSING");
    // Once it exists but is empty, it's an empty dataset.
    db::create_collection(&mut c, "p", "later", "Later", "matter.task@1.0.0").unwrap();
    let empty = scoped_query(&c, "p", "list", "later", &Query::default()).unwrap();
    assert_eq!((empty.records.len(), empty.total), (0, 0));
}

// ---------- Acceptance A–D (tests/interactive.test.ts runs the same apps in the runtime) ----------

fn app(name: &str) -> Value {
    serde_json::from_str::<Value>(APPS).unwrap()[name].clone()
}

/// Every block's declared capability on its own collection, as the person approves on save.
fn grants_for(c: &Connection, graph: &Value) -> Vec<String> {
    let mut out = vec![];
    for (id, inst) in graph["instances"].as_object().unwrap() {
        let m = packages::manifest(c, inst["package"].as_str().unwrap()).unwrap().unwrap_or_else(|| panic!("{} isn't installed", inst["package"]));
        for cap in m["capabilities"].as_array().into_iter().flatten() {
            out.push(format!("{id}:{}", cap.as_str().unwrap()));
        }
    }
    out
}

fn commit(c: &mut Connection, graph: &Value) {
    let grants = grants_for(c, graph);
    commit_app(c, graph["appId"].as_str().unwrap(), graph.clone(), &grants.iter().map(String::as_str).collect::<Vec<_>>());
}

/// Registers the app's schema, commits its graph and fills its collection.
fn build(c: &mut Connection, a: &Value, records: &[Value]) -> (String, String, String) {
    let schema = schemas::register(c, &a["schema"], "user").unwrap();
    let app_id = a["graph"]["appId"].as_str().unwrap().to_owned();
    let collection = a["collection"].as_str().unwrap().to_owned();
    commit(c, &a["graph"]);
    db::create_collection(c, &app_id, &collection, &collection, &schema).unwrap();
    for values in records {
        db::create_record(c, &app_id, &collection, &schema, values).unwrap();
    }
    (app_id, collection, schema)
}

fn q(v: Value) -> Query {
    serde_json::from_value(v).unwrap()
}

#[test]
fn the_acceptance_apps_commit_here_with_library_blocks_only() {
    for name in ["assignments", "money", "sales"] {
        let mut c = mem();
        let a = app(name);
        for inst in a["graph"]["instances"].as_object().unwrap().values() {
            let key = inst["package"].as_str().unwrap();
            assert!(packages::is_built_in(key) && key.starts_with("matter."), "{name} uses {key}");
        }
        build(&mut c, &a, &[]);
        assert_eq!(db::head(&c, a["graph"]["appId"].as_str().unwrap()).unwrap().unwrap().graph["layout"], a["graph"]["layout"], "{name}'s panels survive the store");
    }
}

/// The fixture's rule for record i; tests/interactive.test.ts has the same one.
fn transaction(i: usize, cats: &[Value]) -> Value {
    let category = cats[i % 5].as_str().unwrap();
    let salary = category == "salary";
    json!({
        "date": format!("2026-{:02}-{:02}", i % 12 + 1, i % 28 + 1),
        "description": format!("{category} {i}"),
        "amount": if salary { 3000.0 } else { ((i * 37) % 20000) as f64 / 100.0 },
        "category": category,
        "kind": if salary { "income" } else { "expense" },
    })
}

#[test]
fn money_totals_cover_every_match_whatever_page_is_showing() {
    let mut c = mem();
    let a = app("money");
    let cats = a["generate"]["categories"].as_array().unwrap().clone();
    let all: Vec<Value> = (0..a["generate"]["count"].as_u64().unwrap() as usize).map(|i| transaction(i, &cats)).collect();
    let (app_id, collection, _) = build(&mut c, &a, &all);
    let spent = |pred: &dyn Fn(&Value) -> bool| {
        let hits: Vec<&Value> = all.iter().filter(|r| r["kind"] == "expense" && pred(r)).collect();
        (hits.len() as i64, hits.iter().map(|r| r["amount"].as_f64().unwrap()).sum::<f64>())
    };
    // What the `spent` block asks for on page 4.
    let page = scoped_query(&c, &app_id, "spent", &collection, &q(json!({ "filter": [{ "field": "kind", "op": "eq", "value": "expense" }], "summarize": ["amount"], "sort": [{ "field": "date", "desc": true }], "limit": 50, "offset": 150 }))).unwrap();
    let (n, total) = spent(&|_| true);
    assert_eq!((page.records.len(), page.total, page.offset), (50, n, Some(150)));
    let s = &page.summary.as_ref().unwrap()["amount"];
    assert_eq!(s.count, n);
    assert!((s.sum.unwrap() - total).abs() < 1e-6, "{} vs {total}", s.sum.unwrap());

    let narrowed = scoped_query(&c, &app_id, "spent", &collection, &q(json!({
        "filter": [{ "field": "kind", "op": "eq", "value": "expense" }, { "field": "category", "op": "eq", "value": "rent" }],
        "search": { "fields": ["description"], "term": "RENT 1" }, "summarize": ["amount"], "limit": 50 }))).unwrap();
    let (n, total) = spent(&|r| r["category"] == "rent" && r["description"].as_str().unwrap().contains("rent 1"));
    assert_eq!(narrowed.total, n);
    assert!((narrowed.summary.unwrap()["amount"].sum.unwrap() - total).abs() < 1e-6);
}

/// The evolution's ops, applied to the stored graph the way applyPatch would for these kinds.
fn evolved(mut g: Value, ops: &[Value]) -> Value {
    for op in ops {
        match op["op"].as_str().unwrap() {
            "setConfig" => g["instances"][op["id"].as_str().unwrap()]["config"] = op["config"].clone(),
            "addInstance" => g["instances"][op["id"].as_str().unwrap()] = json!({ "package": op["package"], "config": op.get("config").cloned().unwrap_or(json!({})) }),
            "connect" => {
                let (f, t) = (op["from"].as_str().unwrap(), op["to"].as_str().unwrap());
                let end = |s: &str| { let (i, p) = s.split_once('.').unwrap(); json!({ "instance": i, "port": p }) };
                g["edges"].as_array_mut().unwrap().push(json!({ "id": format!("{f}->{t}"), "from": end(f), "to": end(t) }));
            }
            "addPanel" => g["layout"]["panels"].as_array_mut().unwrap().push(json!({ "instance": op["instance"], "region": op["region"] })),
            other => panic!("the evolution uses {other}; teach this test"),
        }
    }
    g["revision"] = json!(g["revision"].as_i64().unwrap() + 1);
    g
}

#[test]
fn the_assignment_manager_evolves_without_losing_a_record() {
    let mut c = mem();
    let a = app("assignments");
    let d = app("evolution");
    let (app_id, collection, _) = build(&mut c, &a, a["records"].as_array().unwrap());
    let next = schemas::register(&c, &d["schema"], "user").unwrap();
    let preview = db::preview_migration(&c, &app_id, &app_id, &collection, &next).unwrap();
    assert_eq!((preview.compatible, preview.incompatible.len(), preview.can_proceed), (6, 0, true));
    db::migrate_collection(&mut c, &app_id, &app_id, &collection, &next, &preview).unwrap();
    assert!(db::list_records(&c, &app_id, &collection).unwrap().iter().all(|r| r.values["priority"] == "medium"));

    let g = evolved(db::head(&c, &app_id).unwrap().unwrap().graph, d["ops"].as_array().unwrap());
    commit(&mut c, &g);
    let filter = g["instances"]["urgent"]["config"]["filter"].clone();
    let urgent = || scoped_query(&c, &app_id, "urgent", &collection, &q(json!({ "filter": filter, "limit": 1 }))).unwrap().total;
    assert_eq!(urgent(), 0);
    for r in db::list_records(&c, &app_id, &collection).unwrap() {
        if ["Essay on causes of WW1", "Algebra worksheet", "Source evaluation"].contains(&r.values["title"].as_str().unwrap()) {
            let mut v = r.values.clone();
            v["priority"] = json!("high");
            db::update_record(&c, &app_id, &app_id, &collection, &r.id, &v, r.version).unwrap();
        }
    }
    // Source evaluation is done: two high-priority assignments are still open.
    assert_eq!(urgent(), 2);
    let by_subject = scoped_query(&c, &app_id, "list", &collection, &q(json!({ "search": { "fields": ["subject", "title"], "term": "math" }, "sort": [{ "field": "deadline" }], "limit": 20 }))).unwrap();
    assert_eq!(by_subject.records.iter().map(|r| r.values["title"].as_str().unwrap()).collect::<Vec<_>>(), ["Algebra worksheet", "Geometry proofs"]);
}
