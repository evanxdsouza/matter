//! Installed block packages (blueprint sections 21–22). A v1 package is a manifest only: code is
//! either built into the app or a declarative view (ADR 004). A v2 package is a component, which
//! may carry source for the sandbox (components.rs). Installing either runs nothing and grants nothing.
//! `id@version` is immutable once installed, and the host recomputes every digest itself.
//! A package may also bring data models (`data.provides`): plain schema documents, registered
//! under the package's own namespace in the same transaction as the install.

use crate::components;
use crate::db::{self, HostError, Result, WORKSPACE};
use crate::schemas;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS packages (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  key TEXT NOT NULL,
  digest TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  source TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, key)
);";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    pub key: String,
    pub digest: String,
    pub manifest: Value,
    pub source: String,
    pub installed_at: String,
}

fn text<'a>(m: &'a Value, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

// The renderer runs the full JSON Schema check; this is the part that must hold even if it didn't.
fn check_shape(m: &Value) -> Result<String> {
    let bad = |why: &str| Err(HostError::Invalid(format!("not a Matter package: {why}")));
    let v2 = match text(m, "apiVersion") {
        Some("matter/v1") => false,
        Some("matter/v2") => true,
        _ => return bad("apiVersion must be matter/v1 or matter/v2"),
    };
    let id = text(m, "id").unwrap_or("");
    let id_ok = id.len() <= 128
        && id.split('.').count() >= 2
        && id.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        && id.as_bytes()[0].is_ascii_lowercase();
    if !id_ok {
        return bad("bad id");
    }
    let version = text(m, "version").unwrap_or("");
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
        return bad("version must be x.y.z");
    }
    let size = serde_json::to_vec(m).map(|v| v.len()).unwrap_or(usize::MAX);
    if v2 {
        if size > components::MANIFEST_BYTES {
            return bad("component is larger than 1 MB");
        }
        components::check_manifest(m)?;
        return Ok(format!("{id}@{version}"));
    }
    match m.get("entry").and_then(|e| text(e, "type")) {
        Some("builtin") | Some("declarative") => {}
        _ => return bad("entry must be builtin or declarative; Matter doesn't run package code"),
    }
    if size > 256 * 1024 {
        return bad("manifest is larger than 256 KB");
    }
    if let Some(data) = m.get("data") {
        check_data(id, data)?;
    }
    Ok(format!("{id}@{version}"))
}

// data: { provides?: [schema docs], requires?: ["id@major"], collections?: { configKey: "id@major" } }
fn check_data(id: &str, data: &Value) -> Result<()> {
    let bad = |why: String| Err(HostError::Invalid(format!("not a Matter package: data.{why}")));
    let Some(obj) = data.as_object() else { return bad("must be an object".into()) };
    if let Some(k) = obj.keys().find(|k| !["provides", "requires", "collections"].contains(&k.as_str())) {
        return bad(format!("{k} isn't supported"));
    }
    let provides = obj.get("provides").map(|p| p.as_array().filter(|a| a.len() <= 16));
    for doc in provides.unwrap_or(Some(&vec![])).ok_or_else(|| HostError::Invalid("not a Matter package: data.provides lists at most 16 schemas".into()))? {
        let problems = schemas::check_definition(doc);
        if !problems.is_empty() {
            return bad(format!("provides: {}", schemas::describe(&problems)));
        }
        let sid = doc["id"].as_str().unwrap_or("");
        if sid != id && !sid.starts_with(&format!("{id}.")) {
            return bad(format!("provides {sid}, outside this package's namespace {id}.*"));
        }
    }
    let requires = obj.get("requires").map(|r| r.as_array().filter(|a| a.len() <= 32 && a.iter().all(|x| x.as_str().is_some_and(schemas::is_family))));
    if requires.is_some_and(|r| r.is_none()) {
        return bad("requires lists at most 32 schema families like acme.task@1".into());
    }
    if let Some(c) = obj.get("collections") {
        let ok = c.as_object().is_some_and(|m| m.len() <= 16 && m.iter().all(|(k, v)| schemas::is_field_name(k) && v.as_str().is_some_and(schemas::is_family)));
        if !ok {
            return bad("collections maps config fields to schema families like acme.task@1".into());
        }
    }
    Ok(())
}

pub fn install(conn: &Connection, manifest: &Value, expected_digest: &str, source: &str) -> Result<Installed> {
    let tx = conn.unchecked_transaction()?;
    let key = install_in(&tx, manifest, expected_digest, source)?;
    tx.commit()?;
    list(conn)?.into_iter().find(|p| p.key == key).ok_or_else(|| HostError::Internal("install vanished".into()))
}

pub const BUNDLE_BYTES: u64 = 4_000_000;

/// The packages of a bundle file, or of an old one-package file, in the order they're listed.
pub fn unbundle(doc: &Value) -> Result<Vec<(Value, String)>> {
    let bad = || HostError::Invalid("that isn't a Matter package file".into());
    let entries = if doc["format"] == "matter/bundle/v1" {
        doc["packages"].as_array().filter(|p| !p.is_empty() && p.len() <= 64).ok_or_else(bad)?.iter().collect()
    } else {
        vec![doc]
    };
    entries.into_iter().map(|p| Ok((p.get("manifest").ok_or_else(bad)?.clone(), p["digest"].as_str().ok_or_else(bad)?.to_owned()))).collect()
}

/// Installs every package in a bundle or none of them. Each is checked against what's already in
/// the transaction, so one that comes before what it needs waits; if nothing more fits, the first
/// reason is the answer. Two that need each other therefore never install.
pub fn install_bundle(conn: &Connection, doc: &Value, source: &str) -> Result<Vec<Installed>> {
    let tx = conn.unchecked_transaction()?;
    let keys = install_all(&tx, unbundle(doc)?, source)?;
    tx.commit()?;
    Ok(list(conn)?.into_iter().filter(|p| keys.contains(&p.key)).collect())
}

/// `install_bundle` inside the caller's transaction.
pub fn install_all(tx: &Connection, mut left: Vec<(Value, String)>, source: &str) -> Result<Vec<String>> {
    let mut keys = vec![];
    while !left.is_empty() {
        let (mut stuck, mut why, before) = (vec![], None, left.len());
        for (manifest, digest) in left {
            let missing = components::dependencies(&manifest).into_iter().find(|d| !matches!(self::manifest(tx, d), Ok(Some(_))));
            match missing {
                Some(d) => {
                    why.get_or_insert_with(|| HostError::Invalid(format!("{} needs {d}, which isn't in the file or installed", manifest["id"].as_str().unwrap_or("a package"))));
                    stuck.push((manifest, digest));
                }
                None => keys.push(install_in(tx, &manifest, &digest, source)?),
            }
        }
        if stuck.len() == before {
            return Err(why.unwrap_or_else(|| HostError::Internal("the bundle didn't install".into())));
        }
        left = stuck;
    }
    Ok(keys)
}

fn install_in(tx: &Connection, manifest: &Value, expected_digest: &str, source: &str) -> Result<String> {
    let key = check_shape(manifest)?;
    if is_built_in(&key) {
        return Err(HostError::VersionConflict(format!("{key} is built into Matter; publish your package under its own id")));
    }
    let digest = db::digest(manifest);
    if digest != expected_digest {
        return Err(HostError::Invalid(format!("{key} failed its integrity check: expected {expected_digest}, got {digest}")));
    }
    // All in the caller's transaction: a schema conflict or a missing requirement leaves nothing behind.
    let existing: Option<String> = tx
        .query_row("SELECT digest FROM packages WHERE workspace_id = ?1 AND key = ?2", params![WORKSPACE, key], |r| r.get(0))
        .optional()?;
    match existing {
        Some(d) if d == digest => {}
        Some(_) => return Err(HostError::VersionConflict(format!("{key} is already installed with different contents; publish a new version instead"))),
        None => {
            tx.execute(
                &format!("INSERT INTO packages (workspace_id, key, digest, manifest_json, source, installed_at) VALUES (?1, ?2, ?3, ?4, ?5, {})", db::NOW),
                params![WORKSPACE, key, digest, manifest.to_string(), source],
            )?;
        }
    }
    let owner = format!("package:{}", manifest["id"].as_str().unwrap_or(""));
    for doc in manifest["data"]["provides"].as_array().into_iter().flatten() {
        schemas::register(tx, doc, &owner)?;
    }
    for family in required_families(manifest) {
        if schemas::newest(tx, &family)?.is_none() {
            return Err(HostError::Invalid(format!("{key} needs data of type {family}, which isn't installed")));
        }
    }
    if manifest["apiVersion"] == "matter/v2" {
        components::check_inside(tx, &key, manifest)?;
    }
    Ok(key)
}

pub fn list(conn: &Connection) -> Result<Vec<Installed>> {
    let mut stmt = conn.prepare("SELECT key, digest, manifest_json, source, installed_at FROM packages WHERE workspace_id = ?1 ORDER BY key")?;
    let rows = stmt.query_map([WORKSPACE], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get::<_, String>(2)?, r.get(3)?, r.get(4)?)))?;
    rows.map(|row| {
        let (key, digest, json, source, installed_at) = row?;
        let manifest = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored package {key} is corrupt: {e}")))?;
        Ok(Installed { key, digest, manifest, source, installed_at })
    })
    .collect()
}

/// Every schema family a manifest can't work without: `data.requires` plus the families its
/// collection settings expect.
pub fn required_families(m: &Value) -> Vec<String> {
    let requires = m["data"]["requires"].as_array().into_iter().flatten();
    let collections = m["data"]["collections"].as_object().into_iter().flat_map(|c| c.values());
    let mut out: Vec<String> = requires.chain(collections).filter_map(Value::as_str).map(str::to_owned).collect();
    out.sort();
    out.dedup();
    out
}

/// Contracts that ship with Matter: the generic library and the reading kit. They're the same
/// files the renderer loads, and they answer to the same checks as installed packages.
const BUILT_IN: [&str; 2] = [include_str!("../../../../packages/runtime/src/library.json"), include_str!("../../src/blocks/kit.json")];

fn built_in() -> &'static [(String, Value)] {
    static ALL: std::sync::OnceLock<Vec<(String, Value)>> = std::sync::OnceLock::new();
    ALL.get_or_init(|| {
        BUILT_IN
            .iter()
            .flat_map(|text| serde_json::from_str::<Vec<Value>>(text).expect("bundled manifests are valid JSON"))
            .map(|m| (format!("{}@{}", m["id"].as_str().unwrap_or(""), m["version"].as_str().unwrap_or("")), m))
            .collect()
    })
}

pub fn is_built_in(key: &str) -> bool {
    built_in().iter().any(|(k, _)| k == key)
}

/// One way to find any block's contract: built in first, then installed. Built in doesn't mean exempt.
pub fn manifest(conn: &Connection, package_key: &str) -> Result<Option<Value>> {
    if let Some((_, m)) = built_in().iter().find(|(k, _)| k == package_key) {
        return Ok(Some(m.clone()));
    }
    let json: Option<String> = conn
        .query_row("SELECT manifest_json FROM packages WHERE workspace_id = ?1 AND key = ?2", params![WORKSPACE, package_key], |r| r.get(0))
        .optional()?;
    json.map(|j| serde_json::from_str(&j).map_err(|e| HostError::Internal(format!("stored package {package_key} is corrupt: {e}")))).transpose()
}

/// A block whose package (built in or installed) expects a schema family behind one of its collection settings.
pub struct Requirement {
    pub instance: String,
    pub package: String,
    pub collection: String,
    pub family: String,
}

/// What every block in `graph` expects from the collections its settings name.
pub fn collection_requirements(conn: &Connection, graph: &Value) -> Result<Vec<Requirement>> {
    let mut out = vec![];
    for (instance, inst) in components::flatten(conn, graph)?.graph["instances"].as_object().into_iter().flatten() {
        let package = inst["package"].as_str().unwrap_or("");
        let Some(m) = manifest(conn, package)? else { continue };
        for (key, family) in m["data"]["collections"].as_object().into_iter().flatten() {
            if let (Some(collection), Some(family)) = (inst["config"][key].as_str(), family.as_str()) {
                out.push(Requirement { instance: instance.clone(), package: package.to_owned(), collection: collection.to_owned(), family: family.to_owned() });
            }
        }
    }
    Ok(out)
}

// Schemas a package brought stay registered after it goes: collections may pin them, and a
// version never changes, so keeping them can't break anything. They can be deleted once unused.
// Refuse while any app's current layout uses it; old revisions may still name it, which only
// means restoring them shows a "not installed" placeholder.
pub fn uninstall(conn: &Connection, key: &str) -> Result<()> {
    for app in db::list_apps(conn)? {
        if let Some(head) = db::head(conn, &app.id)? {
            for inst in head.graph["instances"].as_object().into_iter().flat_map(|i| i.values()) {
                if components::contains(conn, inst["package"].as_str().unwrap_or(""), key)? {
                    return Err(HostError::Invalid(format!("{key} is used by your workspace; remove its blocks in Compose first")));
                }
            }
        }
    }
    if let Some(p) = list(conn)?.into_iter().find(|p| components::dependencies(&p.manifest).iter().any(|d| d == key)) {
        return Err(HostError::Invalid(format!("{} is made with {key}; uninstall that first", p.key)));
    }
    let n = conn.execute("DELETE FROM packages WHERE workspace_id = ?1 AND key = ?2", params![WORKSPACE, key])?;
    if n == 0 {
        return Err(HostError::NotFound(format!("{key} isn't installed")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn catalogue() -> Vec<(String, Value)> {
        let c: Value = serde_json::from_str(include_str!("../../src/registry.json")).unwrap();
        c["packages"].as_array().unwrap().iter().map(|p| (p["digest"].as_str().unwrap().to_string(), p["manifest"].clone())).collect()
    }

    #[test]
    fn the_shipped_catalogue_verifies_here_too() {
        let conn = db::tests::seeded();
        for (digest, manifest) in catalogue() {
            install(&conn, &manifest, &digest, "catalogue").unwrap();
        }
        assert_eq!(list(&conn).unwrap().len(), catalogue().len());
    }

    #[test]
    fn the_example_package_file_installs() {
        let conn = db::tests::seeded();
        let doc: Value = serde_json::from_str(include_str!("../../../../docs/packages/task-table.json")).unwrap();
        install(&conn, &doc["manifest"], doc["digest"].as_str().unwrap(), "file").unwrap();
    }

    #[test]
    fn a_tampered_manifest_is_rejected() {
        let conn = db::tests::seeded();
        let (digest, mut manifest) = catalogue().remove(0);
        manifest["capabilities"] = json!(["collection.read", "collection.write"]);
        assert_eq!(install(&conn, &manifest, &digest, "file").unwrap_err().code(), "INVALID");
        assert!(list(&conn).unwrap().is_empty());
    }

    #[test]
    fn a_version_is_pinned_once_installed() {
        let conn = db::tests::seeded();
        let (digest, manifest) = catalogue().remove(0);
        install(&conn, &manifest, &digest, "catalogue").unwrap();
        install(&conn, &manifest, &digest, "catalogue").unwrap(); // same bytes: fine
        let mut changed = manifest.clone();
        changed["description"] = json!("sneaky");
        let d2 = db::digest(&changed);
        assert_eq!(install(&conn, &changed, &d2, "file").unwrap_err().code(), "VERSION_CONFLICT");
    }

    #[test]
    fn executable_entries_are_refused() {
        let conn = db::tests::seeded();
        let mut m = catalogue().remove(0).1;
        m["entry"] = json!({ "type": "script", "src": "evil.js" });
        let d = db::digest(&m);
        assert!(install(&conn, &m, &d, "file").unwrap_err().to_string().contains("doesn't run package code"));
    }

    #[test]
    fn uninstall_refuses_while_in_use() {
        let mut conn = db::tests::seeded();
        let (digest, manifest) = catalogue().remove(0);
        install(&conn, &manifest, &digest, "catalogue").unwrap();
        let head = db::head(&conn, "research").unwrap().unwrap();
        let mut graph = head.graph.clone();
        graph["revision"] = json!(2);
        graph["instances"]["cite"] = json!({ "package": "matter.citations@1.0.0", "config": { "collectionId": "sources" } });
        let rev = db::NewRevision { id: "r2".into(), app_id: "research".into(), parent_id: Some(head.id.clone()), graph, author: "user".into(), reason: "t".into() };
        db::commit_revision(&mut conn, &rev, Some(&head.id), &[], &Default::default()).unwrap();
        assert_eq!(uninstall(&conn, "matter.citations@1.0.0").unwrap_err().code(), "INVALID");
    }
}
