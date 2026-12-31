//! Phase 11 on the host: one query semantics shared with the runtime (the same fixture runs in
//! packages/runtime/test/query.test.ts), pages and totals over thousands of records, and
//! collections that don't exist yet told apart from ones a block may not read.

use crate::db::tests::{commit_app, mem};
use crate::db::{self, Query};
use crate::{schemas, scoped_query};
use rusqlite::Connection;
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../../packages/protocol/fixtures/query-cases.json");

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
