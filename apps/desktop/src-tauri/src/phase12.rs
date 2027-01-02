//! Components and general capabilities on the real store: what opens up into what, who may ask for
//! what, and what a package file can't talk its way past.

use crate::broker::{admit, Ask};
use crate::db::{self, HostError, NewRevision, Result};
use crate::{components, packages};
use rusqlite::Connection;
use serde_json::{json, Value};

fn fixture(name: &str) -> Value {
    let path = format!("{}/../../../packages/protocol/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn put(c: &Connection, m: &Value) -> Result<packages::Installed> {
    packages::install(c, m, &db::digest(m), "file")
}

fn graph(app: &str, revision: i64, instances: Value) -> Value {
    json!({ "schemaVersion": 1, "appId": app, "revision": revision, "instances": instances, "edges": [], "layout": { "panels": [] } })
}

fn commit(c: &mut Connection, g: &Value, grants: &[&str]) -> Result<db::Revision> {
    let app = g["appId"].as_str().unwrap();
    let parent = db::head(c, app)?.map(|h| h.id);
    let rev = NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: app.into(), parent_id: parent.clone(), graph: g.clone(), author: "user".into(), reason: "test".into() };
    let wanted: Vec<String> = grants.iter().map(|g| g.to_string()).collect();
    let approved = db::grants_needed(&components::flatten(c, g)?.graph, &wanted)?.into_iter().collect();
    db::commit_revision(c, &rev, parent.as_deref(), &wanted, &approved)
}

fn composite(id: &str, version: &str, capabilities: Value, instances: Value, dependencies: Value) -> Value {
    json!({
        "apiVersion": "matter/v2", "kind": "component", "runtime": 1, "id": id, "version": version, "title": id, "ports": {},
        "capabilities": capabilities, "dependencies": dependencies,
        "configSchema": { "type": "object", "properties": { "url": { "type": "string" } } },
        "entry": { "type": "composite", "graph": { "instances": instances, "edges": [], "expose": {} } }
    })
}
fn feed(version: &str) -> Value {
    composite(
        "acme.feed", version, json!(["net.fetch", "state.persist"]),
        json!({ "load": { "package": "matter.fetch@1.0.0", "config": { "url": { "$config": "url" } } }, "keep": { "package": "matter.kept-value@1.0.0" } }),
        json!({ "matter.fetch": "1.0.0", "matter.kept-value": "1.0.0" }),
    )
}
fn code(id: &str) -> Value {
    json!({ "apiVersion": "matter/v2", "kind": "component", "runtime": 1, "id": id, "version": "1.0.0", "title": "Code", "ports": {}, "entry": { "type": "sandboxed", "language": "javascript", "source": "const run = () => ({});" } })
}
fn ask(instance: &str, package: &str, operation: &str) -> Ask {
    Ask { app: "a".into(), instance: instance.into(), package: package.into(), operation: operation.into(), args: json!({}) }
}
fn with(mut m: Value, path: &str, v: Value) -> Value {
    match m.pointer_mut(path) {
        Some(slot) => *slot = v,
        None => drop(m.as_object_mut().unwrap().insert(path.trim_start_matches('/').into(), v)),
    }
    m
}

#[test]
fn components_open_up_here_exactly_as_they_do_in_the_page() {
    for case in fixture("expand-cases.json")["cases"].as_array().unwrap() {
        let c = db::tests::mem();
        for m in case["packages"].as_array().unwrap() {
            put(&c, m).unwrap();
        }
        assert_eq!(components::flatten(&c, &case["graph"]).unwrap().graph["instances"], case["instances"], "{}", case["name"]);
    }
}

#[test]
fn a_block_inside_a_component_asks_with_its_own_name_package_and_scope() {
    let mut c = db::tests::mem();
    put(&c, &feed("1.0.0")).unwrap();
    let g = |n, url: &str| graph("a", n, json!({ "x": { "package": "acme.feed@1.0.0", "config": { "url": url } }, "y": { "package": "acme.feed@1.0.0" } }));
    commit(&mut c, &g(1, "https://example.com/f"), &["x/load:net.fetch"]).unwrap();

    let config = admit(&c, &ask("x/load", "matter.fetch@1.0.0", "net.fetch")).unwrap();
    assert_eq!(config["url"], "https://example.com/f", "the host's settings, not the page's");
    let refused = |a: &Ask| admit(&c, a).unwrap_err().code();
    assert_eq!(refused(&ask("y/load", "matter.fetch@1.0.0", "net.fetch")), "GRANT_MISSING", "a yes to one instance isn't a yes to its twin");
    assert_eq!(refused(&ask("x", "acme.feed@1.0.0", "net.fetch")), "GRANT_MISSING", "the component itself holds nothing");
    assert_eq!(refused(&ask("x/load", "matter.kept-value@1.0.0", "net.fetch")), "GRANT_MISSING", "wrong package");
    assert_eq!(refused(&ask("x/load", "matter.fetch@1.0.0", "state.get")), "GRANT_MISSING");
    assert_eq!(refused(&ask("x/ghost", "matter.fetch@1.0.0", "net.fetch")), "GRANT_MISSING");
    assert_eq!(refused(&ask("x/load", "matter.fetch@1.0.0", "shell.run")), "INVALID");
    assert_eq!(refused(&Ask { app: "b".into(), ..ask("x/load", "matter.fetch@1.0.0", "net.fetch") }), "NOT_FOUND");

    // Pointing it somewhere else needs a new yes; leaving the grant out takes access away.
    let moved = g(2, "https://evil.example/");
    let held = db::pending_grants(&c, "a", &db::grants_needed(&components::flatten(&c, &moved).unwrap().graph, &["x/load:net.fetch".into()]).unwrap()).unwrap();
    assert_eq!(held, ["@scope:x/load:net.fetch=matter.fetch@1.0.0>https://evil.example"]);
    commit(&mut c, &g(2, "https://example.com/f"), &[]).unwrap();
    assert_eq!(admit(&c, &ask("x/load", "matter.fetch@1.0.0", "net.fetch")).unwrap_err().code(), "GRANT_MISSING", "revoked");
}

#[test]
fn installing_grants_nothing_and_nothing_undeclared_can_be_granted() {
    let mut c = db::tests::mem();
    put(&c, &feed("1.0.0")).unwrap();
    commit(&mut c, &graph("a", 1, json!({ "x": { "package": "acme.feed@1.0.0" } })), &[]).unwrap();
    assert!(db::grants(&c, "a").unwrap().is_empty());
    let g = graph("a", 2, json!({ "x": { "package": "acme.feed@1.0.0" } }));
    assert!(commit(&mut c, &g, &["x/load:file.export"]).unwrap_err().to_string().contains("doesn't declare"));
    assert!(commit(&mut c, &g, &["x/load:collection.read"]).is_err());
}

#[test]
fn a_component_owns_up_to_what_is_inside_it() {
    let c = db::tests::mem();
    let sly = with(feed("1.0.0"), "/capabilities", json!(["net.fetch"]));
    assert!(put(&c, &sly).unwrap_err().to_string().contains("state.persist"));
    assert!(packages::list(&c).unwrap().is_empty(), "a refused install leaves nothing");
    put(&c, &feed("1.0.0")).unwrap();
    let outer = |caps: Value| composite("acme.outer", "1.0.0", caps, json!({ "f": { "package": "acme.feed@1.0.0" } }), json!({ "acme.feed": "1.0.0" }));
    assert!(put(&c, &outer(json!(["net.fetch"]))).is_err());
    put(&c, &outer(json!(["net.fetch", "state.persist"]))).unwrap();
}

#[test]
fn malformed_components_are_refused_whatever_the_page_thought() {
    let c = db::tests::mem();
    let image = |name: &str, mime: &str| json!({ name: { "mime": mime, "data": "" } });
    let inner = |v: Value| with(feed("1.0.0"), "/entry/graph/instances", v);
    for (why, m) in [
        ("another runtime", with(code("a.b"), "/runtime", json!(2))),
        ("native code", with(code("a.b"), "/entry", json!({ "type": "native", "path": "x.dylib" }))),
        ("wasm blob", with(code("a.b"), "/entry/language", json!("wasm"))),
        ("no source", with(code("a.b"), "/entry/source", json!(""))),
        ("huge source", with(code("a.b"), "/entry/source", json!("x".repeat(256_001)))),
        ("code with access", with(code("a.b"), "/capabilities", json!(["net.fetch"]))),
        ("install script", with(code("a.b"), "/scripts", json!({ "postinstall": "rm" }))),
        ("asset outside", with(code("a.b"), "/assets", image("../x.png", "image/png"))),
        ("asset absolute", with(code("a.b"), "/assets", image("/x.png", "image/png"))),
        ("asset hidden", with(code("a.b"), "/assets", image(".ssh/x.png", "image/png"))),
        ("asset that runs", with(code("a.b"), "/assets", image("x.html", "text/html"))),
        ("nothing inside", inner(json!({}))),
        ("a block named like a path", inner(json!({ "a/b": { "package": "matter.fetch@1.0.0" }, "keep": { "package": "matter.kept-value@1.0.0" } }))),
        ("a missing package", composite("a.b", "1.0.0", json!([]), json!({ "x": { "package": "gone.x@1.0.0" } }), json!({ "gone.x": "1.0.0" }))),
        ("an unlisted package", with(feed("1.0.0"), "/dependencies", json!({ "matter.fetch": "1.0.0" }))),
        ("itself", composite("a.b", "1.0.0", json!([]), json!({ "x": { "package": "a.b@1.0.0" } }), json!({ "a.b": "1.0.0" }))),
        ("bad id", code("../../etc")),
    ] {
        assert_eq!(put(&c, &m).unwrap_err().code(), "INVALID", "{why}");
    }
    assert!(packages::list(&c).unwrap().is_empty());
    let m = code("a.b");
    assert!(packages::install(&c, &m, "sha256:0", "file").unwrap_err().to_string().contains("integrity"));
}

#[test]
fn a_small_package_cannot_become_a_huge_app() {
    let c = db::tests::mem();
    let many = |id: &str, inner: &str| {
        let blocks: serde_json::Map<String, Value> = (0..15).map(|i| (format!("x{i}"), json!({ "package": format!("{inner}@1.0.0") }))).collect();
        composite(id, "1.0.0", json!([]), Value::Object(blocks), json!({ inner: "1.0.0" }))
    };
    put(&c, &many("a.one", "matter.display")).unwrap();
    let e = put(&c, &many("a.two", "a.one")).unwrap_err().to_string();
    assert!(e.contains("200 blocks"), "{e}");
    let wrap = |id: &str, inner: &str| composite(id, "1.0.0", json!([]), json!({ "x": { "package": format!("{inner}@1.0.0") } }), json!({ inner: "1.0.0" }));
    for (id, inner) in [("b.one", "matter.display"), ("b.two", "b.one"), ("b.three", "b.two"), ("b.four", "b.three")] {
        put(&c, &wrap(id, inner)).unwrap();
    }
    assert!(put(&c, &wrap("b.five", "b.four")).unwrap_err().to_string().contains("levels deep"));
}

#[test]
fn a_bundle_installs_whole_or_not_at_all() {
    let c = db::tests::mem();
    let entry = |m: &Value| json!({ "digest": db::digest(m), "manifest": m });
    let outer = composite("acme.outer", "1.0.0", json!(["net.fetch", "state.persist"]), json!({ "f": { "package": "acme.feed@1.0.0" } }), json!({ "acme.feed": "1.0.0" }));
    let bundle = |ms: &[&Value]| json!({ "format": "matter/bundle/v1", "packages": ms.iter().map(|m| entry(m)).collect::<Vec<_>>() });
    let count = || packages::list(&c).unwrap().len();

    assert!(packages::install_bundle(&c, &bundle(&[&outer]), "file").unwrap_err().to_string().contains("needs acme.feed@1.0.0"));
    let bad = with(code("z.z"), "/runtime", json!(9));
    assert!(packages::install_bundle(&c, &bundle(&[&feed("1.0.0"), &bad]), "file").is_err());
    assert_eq!(count(), 0, "the good one goes too");
    let pair = [("a.a", "b.b"), ("b.b", "a.a")].map(|(id, inner)| composite(id, "1.0.0", json!([]), json!({ "x": { "package": format!("{inner}@1.0.0") } }), json!({ inner: "1.0.0" })));
    assert!(packages::install_bundle(&c, &bundle(&[&pair[0], &pair[1]]), "file").is_err(), "two that contain each other");

    assert_eq!(packages::install_bundle(&c, &bundle(&[&outer, &feed("1.0.0")]), "file").unwrap().len(), 2, "any order");
    packages::install_bundle(&c, &bundle(&[&outer, &feed("1.0.0")]), "file").unwrap();
    assert_eq!(count(), 2, "again changes nothing");
    let twin = with(feed("1.0.0"), "/title", json!("Other"));
    assert_eq!(packages::install_bundle(&c, &bundle(&[&twin]), "file").unwrap_err().code(), "VERSION_CONFLICT");
}

#[test]
fn what_a_component_is_made_with_stays_while_something_needs_it() {
    let mut c = db::tests::mem();
    put(&c, &feed("1.0.0")).unwrap();
    let outer = composite("acme.outer", "1.0.0", json!(["net.fetch", "state.persist"]), json!({ "f": { "package": "acme.feed@1.0.0" } }), json!({ "acme.feed": "1.0.0" }));
    put(&c, &outer).unwrap();
    assert!(packages::uninstall(&c, "acme.feed@1.0.0").unwrap_err().to_string().contains("acme.outer@1.0.0"));
    commit(&mut c, &graph("a", 1, json!({ "o": { "package": "acme.outer@1.0.0" } })), &[]).unwrap();
    assert!(packages::uninstall(&c, "acme.outer@1.0.0").is_err(), "an app shows it");
    commit(&mut c, &graph("a", 2, json!({})), &[]).unwrap();
    packages::uninstall(&c, "acme.outer@1.0.0").unwrap();
    packages::uninstall(&c, "acme.feed@1.0.0").unwrap();
}

#[test]
fn a_list_used_inside_a_component_cannot_be_deleted_from_under_it() {
    let mut c = db::tests::mem();
    let tally = with(
        composite("acme.tally", "1.0.0", json!(["collection.read"]), json!({ "q": { "package": "matter.collection-query@1.0.0", "config": { "collectionId": { "$config": "list" } } } }), json!({ "matter.collection-query": "1.0.0" })),
        "/configSchema", json!({ "type": "object", "properties": { "list": { "type": "string" } } }),
    );
    put(&c, &tally).unwrap();
    let doc = json!({ "apiVersion": "matter/schema/v1", "id": "user.things", "version": "1.0.0", "title": "Things", "definition": { "type": "object", "properties": { "title": { "type": "string" } } } });
    let rev = NewRevision { id: "r1".into(), app_id: "a".into(), parent_id: None, graph: graph("a", 1, json!({ "t": { "package": "acme.tally@1.0.0", "config": { "list": "things" } } })), author: "user".into(), reason: "made".into() };
    let schema = crate::schemas::register(&c, &doc, "user").unwrap();
    let new = db::NewApp { grants: vec!["t/q:collection.read".into()], name: Some("Things".into()), schemas: vec![], collections: vec![db::NewCollection { id: "things".into(), name: "Things".into(), schema }], revision: rev };
    let approved = db::grants_needed(&components::flatten(&c, &new.revision.graph).unwrap().graph, &new.grants).unwrap().into_iter().collect();
    db::create_app(&mut c, &new, &approved).unwrap();
    db::authorize(&c, "a", "t/q", "collection.read", Some("things")).unwrap();
    assert!(db::delete_collection(&mut c, "a", "things").is_err());
}

#[test]
fn an_app_is_made_whole_or_not_at_all() {
    let mut c = db::tests::mem();
    let doc = json!({ "apiVersion": "matter/schema/v1", "id": "user.tea", "version": "1.0.0", "title": "Tea", "definition": { "type": "object", "properties": { "name": { "type": "string" } } } });
    let new = |name: &str, collection: &str| db::NewApp {
        revision: NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: "tea".into(), parent_id: None, graph: graph("tea", 1, json!({})), author: "user".into(), reason: "made".into() },
        grants: vec![], name: Some(name.into()), schemas: vec![doc.clone()],
        collections: vec![db::NewCollection { id: collection.into(), name: "Tea".into(), schema: "user.tea@1.0.0".into() }],
    };
    let none = Default::default();
    for half in [new("", "tea"), new("Tea", "not a name!")] {
        assert!(db::create_app(&mut c, &half, &none).is_err());
        assert!(db::list_apps(&c).unwrap().is_empty(), "no half-made app");
        assert!(crate::schemas::get(&c, "user.tea@1.0.0").unwrap().is_none(), "and no model left behind");
    }
    db::create_app(&mut c, &new("Tea", "tea"), &none).unwrap();
    assert_eq!(db::list_apps(&c).unwrap()[0].name, "Tea");
    assert_eq!(db::list_collections(&c, "tea").unwrap().len(), 1);
}

#[test]
fn kept_state_belongs_to_one_block_of_one_package() {
    let mut c = db::tests::mem();
    let set = |c: &Connection, i: &str, p: &str, v: Value| components::state_set(c, "a", i, p, "value", &v);
    let get = |c: &Connection, app: &str, i: &str, p: &str| components::state_get(c, app, i, p, "value").unwrap();
    commit(&mut c, &graph("a", 1, json!({})), &[]).unwrap();
    set(&c, "x", "acme.a@1.0.0", json!({ "n": 1 })).unwrap();
    assert_eq!(get(&c, "a", "x", "acme.a@1.1.0"), json!({ "n": 1 }), "an upgrade keeps it");
    for (app, i, p) in [("a", "y", "acme.a@1.0.0"), ("b", "x", "acme.a@1.0.0"), ("a", "x", "acme.b@1.0.0")] {
        assert_eq!(get(&c, app, i, p), Value::Null, "{app} {i} {p}");
    }
    assert!(set(&c, "x", "acme.a@1.0.0", json!("x".repeat(70_000))).is_err());
    for n in 0..31 {
        components::state_set(&c, "a", "x", "acme.a@1.0.0", &format!("k{n}"), &json!(n)).unwrap();
    }
    assert!(components::state_set(&c, "a", "x", "acme.a@1.0.0", "onemore", &json!(1)).is_err());
    set(&c, "x", "acme.a@1.0.0", Value::Null).unwrap();
    assert_eq!(get(&c, "a", "x", "acme.a@1.0.0"), Value::Null);
    db::delete_app(&mut c, "a").unwrap();
    assert_eq!(c.query_row("SELECT count(*) FROM component_state", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
}

#[test]
fn drafts_are_kept_and_never_become_packages_on_their_own() {
    let c = db::tests::mem();
    components::save_draft(&c, "d1", &json!({ "manifest": { "broken": true } })).unwrap();
    components::save_draft(&c, "d1", &json!({ "manifest": { "broken": false } })).unwrap();
    assert_eq!(components::drafts(&c).unwrap().len(), 1);
    assert!(packages::list(&c).unwrap().is_empty());
    assert!(matches!(components::save_draft(&c, "d2", &json!("text")), Err(HostError::Invalid(_))));
    components::delete_draft(&c, "d1").unwrap();
    assert!(components::drafts(&c).unwrap().is_empty());
}

#[test]
fn one_damaged_draft_does_not_hide_the_others() {
    let c = db::tests::mem();
    for id in ["good", "bad"] {
        components::save_draft(&c, id, &json!({ "manifest": {} })).unwrap();
    }
    c.execute("UPDATE component_drafts SET doc_json = '{\"manif' WHERE id = 'bad'", []).unwrap();
    let drafts = components::drafts(&c).unwrap();
    let doc = |id: &str| drafts.iter().find(|d| d["id"] == id).unwrap()["doc"].clone();
    assert_eq!((drafts.len(), doc("good"), doc("bad")), (2, json!({ "manifest": {} }), Value::Null));
    components::delete_draft(&c, "bad").unwrap();
    assert_eq!(components::drafts(&c).unwrap().len(), 1);
}
