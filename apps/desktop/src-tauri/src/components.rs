//! Components (matter/v2): what the host checks about one before storing it, and how a graph that
//! uses them opens up into the blocks that really run. The host opens its own saved copy, so the
//! page can't decide which blocks exist or what they're set to. `expandGraph` in the protocol
//! package does the same for the page; expand-cases.json holds both to one answer.

use crate::db::{self, HostError, Result};
use crate::packages;
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS component_state (
  app_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  key TEXT NOT NULL,
  package_id TEXT NOT NULL,
  package_version TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, instance, key)
);
CREATE TABLE IF NOT EXISTS component_drafts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  doc_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS app_drafts (
  app_id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);";

const RUNTIME: i64 = 1;
const DEPTH: usize = 4;
const INSTANCES: usize = 200;
const SOURCE: usize = 256_000;
pub const MANIFEST_BYTES: usize = 1_000_000;

/// A graph with every component opened up: `outer/inner` ids, settings filled in.
pub struct Flat {
    pub graph: Value,
    /// Every component by flat id, and the package it is.
    pub components: BTreeMap<String, String>,
}

pub fn flatten(conn: &Connection, graph: &Value) -> Result<Flat> {
    let mut flat = Flat { graph: graph.clone(), components: BTreeMap::new() };
    let mut out = Map::new();
    if let Some(instances) = graph["instances"].as_object() {
        open(conn, "", instances, None, &mut vec![], &mut out, &mut flat.components)?;
        flat.graph["instances"] = Value::Object(out);
    }
    Ok(flat)
}

fn defaults(m: &Value) -> Map<String, Value> {
    let props = m["configSchema"]["properties"].as_object().into_iter().flatten();
    props.filter_map(|(k, spec)| spec.get("default").map(|d| (k.clone(), d.clone()))).collect()
}

/// `{ "$config": "name" }`: an inner setting that takes one of the component's own.
fn config_ref(v: &Value) -> Option<&str> {
    v.as_object().filter(|o| o.len() == 1)?.get("$config")?.as_str()
}

fn open(
    conn: &Connection,
    scope: &str,
    instances: &Map<String, Value>,
    settings: Option<&Map<String, Value>>,
    trail: &mut Vec<String>,
    out: &mut Map<String, Value>,
    components: &mut BTreeMap<String, String>,
) -> Result<()> {
    for (name, inst) in instances {
        let id = format!("{scope}{name}");
        let package = inst["package"].as_str().unwrap_or("");
        let mut config = Map::new();
        for (key, v) in inst["config"].as_object().into_iter().flatten() {
            match settings.and_then(|s| config_ref(v).map(|r| s.get(r))) {
                None => drop(config.insert(key.clone(), v.clone())),
                Some(Some(set)) => drop(config.insert(key.clone(), set.clone())),
                Some(None) => {} // the component's setting is unset, so the inner block's own default stands
            }
        }
        let v2 = if packages::is_built_in(package) { None } else { packages::manifest(conn, package)?.filter(|m| m["apiVersion"] == "matter/v2") };
        let Some(m) = v2 else {
            if out.len() >= INSTANCES {
                return Err(HostError::Invalid(format!("more than {INSTANCES} blocks once components are opened up")));
            }
            let has_config = inst.get("config").is_some();
            out.insert(id, if has_config { json!({ "package": package, "config": config }) } else { json!({ "package": package }) });
            continue;
        };
        let mut own = defaults(&m);
        own.extend(config);
        if m["entry"]["type"] != "composite" {
            if out.len() >= INSTANCES {
                return Err(HostError::Invalid(format!("more than {INSTANCES} blocks once components are opened up")));
            }
            out.insert(id, json!({ "package": package, "config": own }));
            continue;
        }
        if trail.iter().any(|t| t == package) {
            return Err(HostError::Invalid(format!("{id}: {package} contains itself")));
        }
        if trail.len() >= DEPTH {
            return Err(HostError::Invalid(format!("{id}: components go at most {DEPTH} levels deep")));
        }
        components.insert(id.clone(), package.to_owned());
        trail.push(package.to_owned());
        if let Some(inner) = m["entry"]["graph"]["instances"].as_object() {
            open(conn, &format!("{id}/"), inner, Some(&own), trail, out, components)?;
        }
        trail.pop();
    }
    Ok(())
}

fn declares(m: &Value, capability: &str) -> bool {
    m["capabilities"].as_array().into_iter().flatten().any(|c| c == capability)
}

/// Refuses a capability unless the block's own package and every component around it declare it.
/// Nesting can only narrow what a block may do.
pub fn check_declared(conn: &Connection, flat: &Flat, instance: &str, capability: &str) -> Result<()> {
    let own = flat.graph["instances"][instance]["package"].as_str().unwrap_or("").to_owned();
    let around = instance.match_indices('/').filter_map(|(i, _)| flat.components.get(&instance[..i]).cloned());
    for package in around.chain([own]) {
        if let Some(m) = packages::manifest(conn, &package)? {
            if !declares(&m, capability) {
                return Err(HostError::GrantMissing(format!("{package} doesn't declare {capability}, so {instance} can't be given it")));
            }
        }
    }
    Ok(())
}

/// The packages a manifest depends on, as exact keys.
pub fn dependencies(m: &Value) -> Vec<String> {
    m["dependencies"].as_object().into_iter().flatten().map(|(id, v)| format!("{id}@{}", v.as_str().unwrap_or(""))).collect()
}

/// True if `key` is `package`, or is somewhere inside it.
pub fn contains(conn: &Connection, package: &str, key: &str) -> Result<bool> {
    if package == key {
        return Ok(true);
    }
    if packages::is_built_in(package) {
        return Ok(false);
    }
    let Some(m) = packages::manifest(conn, package)? else { return Ok(false) };
    for d in dependencies(&m) {
        if contains(conn, &d, key)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn bad<T>(why: impl std::fmt::Display) -> Result<T> {
    Err(HostError::Invalid(format!("not a Matter component: {why}")))
}

const KEYS: [&str; 17] = [
    "apiVersion", "id", "version", "kind", "title", "description", "documentation", "runtime", "ports", "configSchema",
    "capabilities", "dependencies", "entry", "state", "ui", "assets", "tests",
];

/// What must hold about a v2 manifest whatever the page checked. Its id and version are already fine.
pub fn check_manifest(m: &Value) -> Result<()> {
    if let Some(k) = m.as_object().into_iter().flatten().map(|(k, _)| k).find(|k| !KEYS.contains(&k.as_str())) {
        return bad(format!("{k} isn't something a component can have"));
    }
    if m["kind"] != "component" {
        return bad("kind must be component");
    }
    if m["runtime"].as_i64() != Some(RUNTIME) {
        return bad(format!("it's made for component runtime {}; this Matter has {RUNTIME}", m["runtime"]));
    }
    let capabilities = m["capabilities"].as_array().map_or(0, Vec::len);
    for (name, asset) in m["assets"].as_object().into_iter().flatten() {
        let plain = !name.is_empty() && name.split('/').all(|p| !p.is_empty() && !p.starts_with('.') && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b)));
        if !plain || name.contains("..") {
            return bad(format!("asset {name:?} isn't a plain path inside the package"));
        }
        if !["image/png", "image/jpeg", "image/webp"].contains(&asset["mime"].as_str().unwrap_or("")) {
            return bad(format!("asset {name} isn't an image"));
        }
    }
    match m["entry"]["type"].as_str() {
        Some("sandboxed") => {
            if m["entry"]["language"] != "javascript" {
                return bad("the only language it can use is javascript");
            }
            match m["entry"]["source"].as_str() {
                Some(s) if !s.is_empty() && s.len() <= SOURCE => {}
                _ => return bad(format!("its source must be 1 to {SOURCE} bytes")),
            }
            if capabilities > 0 {
                return bad("sandboxed code can't be given access; put it in a component next to the block that has it");
            }
            if !dependencies(m).is_empty() {
                return bad("sandboxed code has no dependencies");
            }
        }
        Some("composite") => {
            let Some(inner) = m["entry"]["graph"]["instances"].as_object().filter(|i| !i.is_empty()) else { return bad("it has no blocks inside") };
            if let Some(id) = inner.keys().find(|k| k.contains(['/', ':', '@']) || k.is_empty()) {
                return bad(format!("{id:?} can't name a block"));
            }
            let used: std::collections::BTreeSet<_> = inner.values().map(|i| i["package"].as_str().unwrap_or("").to_owned()).collect();
            let listed: std::collections::BTreeSet<_> = dependencies(m).into_iter().collect();
            if used != listed {
                return bad("dependencies must list exactly the packages it uses, each at one exact version");
            }
        }
        _ => return bad("entry must be composite or sandboxed"),
    }
    Ok(())
}

/// Checks a stored component against what it's built from: everything is here, nothing loops or
/// explodes, and it owns up to every capability inside it. Runs after its row is in the transaction.
pub fn check_inside(conn: &Connection, key: &str, m: &Value) -> Result<()> {
    for d in dependencies(m) {
        let Some(inner) = packages::manifest(conn, &d)? else {
            return Err(HostError::Invalid(format!("{key} needs {d}, which isn't installed")));
        };
        for c in inner["capabilities"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !declares(m, c) {
                return bad(format!("{d} inside it can {c}, which {key} doesn't declare"));
            }
        }
    }
    flatten(conn, &json!({ "instances": { "it": { "package": key } } })).map(|_| ())
}

// ---------- kept state ----------

const STATE_BYTES: usize = 64 * 1024;
const STATE_KEYS: i64 = 32;

fn state_key(key: &str) -> Result<()> {
    if key.is_empty() || key.len() > 64 || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err(HostError::Invalid("a state key is 1 to 64 letters, digits, _ or -".into()));
    }
    Ok(())
}

/// What this block kept under `key`, or null. A block that now runs a different package doesn't see
/// what the one before it kept; another version of the same package does.
pub fn state_get(conn: &Connection, app: &str, instance: &str, package: &str, key: &str) -> Result<Value> {
    use rusqlite::OptionalExtension;
    state_key(key)?;
    let id = package.split('@').next().unwrap_or("");
    let json: Option<String> = conn
        .query_row("SELECT value_json FROM component_state WHERE app_id = ?1 AND instance = ?2 AND key = ?3 AND package_id = ?4", [app, instance, key, id], |r| r.get(0))
        .optional()?;
    json.map_or(Ok(Value::Null), |j| serde_json::from_str(&j).map_err(|e| HostError::Internal(format!("kept state is corrupt: {e}"))))
}

pub fn state_set(conn: &Connection, app: &str, instance: &str, package: &str, key: &str, value: &Value) -> Result<()> {
    state_key(key)?;
    if value.is_null() {
        conn.execute("DELETE FROM component_state WHERE app_id = ?1 AND instance = ?2 AND key = ?3", [app, instance, key])?;
        return Ok(());
    }
    let json = value.to_string();
    if json.len() > STATE_BYTES {
        return Err(HostError::Invalid(format!("a kept value is at most {} KB", STATE_BYTES / 1024)));
    }
    let others: i64 = conn.query_row("SELECT count(*) FROM component_state WHERE app_id = ?1 AND instance = ?2 AND key <> ?3", [app, instance, key], |r| r.get(0))?;
    if others >= STATE_KEYS {
        return Err(HostError::Invalid(format!("a block keeps at most {STATE_KEYS} values")));
    }
    let (id, version) = package.split_once('@').unwrap_or((package, ""));
    conn.execute(
        &format!("INSERT OR REPLACE INTO component_state (app_id, instance, key, package_id, package_version, value_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, {})", db::NOW),
        params![app, instance, key, id, version, json],
    )?;
    Ok(())
}

// ---------- drafts ----------

const DRAFT_BYTES: usize = 2_000_000;

/// Components being made. A draft is the person's own unfinished document: never installed, never
/// run outside a test, and checked in full only when they save a version. One that can't be read is
/// listed with no document, so it can be deleted and the others still open.
pub fn drafts(conn: &Connection) -> Result<Vec<Value>> {
    let mut stmt = conn.prepare("SELECT id, doc_json, updated_at FROM component_drafts WHERE workspace_id = ?1 ORDER BY updated_at DESC")?;
    let rows = stmt.query_map([db::WORKSPACE], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    rows.map(|row| {
        let (id, json, updated) = row?;
        let doc: Option<Value> = serde_json::from_str(&json).ok();
        Ok(json!({ "id": id, "doc": doc, "updatedAt": updated }))
    })
    .collect()
}

pub fn save_draft(conn: &Connection, id: &str, doc: &Value) -> Result<()> {
    if id.is_empty() || id.len() > 64 || !doc.is_object() {
        return Err(HostError::Invalid("a draft needs an id and a document".into()));
    }
    let json = doc.to_string();
    if json.len() > DRAFT_BYTES {
        return Err(HostError::Invalid("this draft is too large to save".into()));
    }
    conn.execute(
        &format!("INSERT OR REPLACE INTO component_drafts (id, workspace_id, doc_json, updated_at) VALUES (?1, ?2, ?3, {})", db::NOW),
        params![id, db::WORKSPACE, json],
    )?;
    Ok(())
}

pub fn delete_draft(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM component_drafts WHERE id = ?1 AND workspace_id = ?2", [id, db::WORKSPACE])?;
    Ok(())
}

/// What someone did to an app and hasn't saved, and the revision they did it to. It changes nothing
/// in the app and grants nothing: saving goes through a revision like any other change. The steps are
/// given back as they were stored, so a damaged draft can't stop its app from opening.
pub fn app_draft(conn: &Connection, app_id: &str) -> Result<Option<Value>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row("SELECT base_id, steps_json FROM app_drafts WHERE app_id = ?1", [app_id], |r| {
            Ok(json!({ "baseId": r.get::<_, String>(0)?, "steps": r.get::<_, String>(1)? }))
        })
        .optional()?)
}

pub fn save_app_draft(conn: &Connection, app_id: &str, base_id: &str, steps: &Value) -> Result<()> {
    if !steps.is_array() {
        return Err(HostError::Invalid("a draft needs a list of steps".into()));
    }
    let json = steps.to_string();
    if json.len() > DRAFT_BYTES {
        return Err(HostError::Invalid("this draft is too large to keep".into()));
    }
    let based: bool = conn.prepare("SELECT 1 FROM revisions WHERE id = ?1 AND app_id = ?2")?.exists([base_id, app_id])?;
    if !based {
        return Err(HostError::NotFound(format!("{app_id} has no version {base_id}")));
    }
    conn.execute(
        &format!("INSERT OR REPLACE INTO app_drafts (app_id, base_id, steps_json, updated_at) VALUES (?1, ?2, ?3, {})", db::NOW),
        params![app_id, base_id, json],
    )?;
    Ok(())
}

pub fn delete_app_draft(conn: &Connection, app_id: &str) -> Result<()> {
    conn.execute("DELETE FROM app_drafts WHERE app_id = ?1", [app_id])?;
    Ok(())
}
