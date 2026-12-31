//! Installed block packages (blueprint sections 21–22). A package is a manifest only: code
//! is either built into the app or a declarative view (ADR 004), so installing runs nothing.
//! `id@version` is immutable once installed, and the host recomputes every digest itself.

use crate::db::{self, HostError, Result, WORKSPACE};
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
    if text(m, "apiVersion") != Some("matter/v1") {
        return bad("apiVersion must be matter/v1");
    }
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
    match m.get("entry").and_then(|e| text(e, "type")) {
        Some("builtin") | Some("declarative") => {}
        _ => return bad("entry must be builtin or declarative; Matter doesn't run package code"),
    }
    if serde_json::to_vec(m).map(|v| v.len()).unwrap_or(usize::MAX) > 64 * 1024 {
        return bad("manifest is larger than 64 KB");
    }
    Ok(format!("{id}@{version}"))
}

pub fn install(conn: &Connection, manifest: &Value, expected_digest: &str, source: &str) -> Result<Installed> {
    let key = check_shape(manifest)?;
    let digest = db::digest(manifest);
    if digest != expected_digest {
        return Err(HostError::Invalid(format!("{key} failed its integrity check: expected {expected_digest}, got {digest}")));
    }
    let existing: Option<String> = conn
        .query_row("SELECT digest FROM packages WHERE workspace_id = ?1 AND key = ?2", params![WORKSPACE, key], |r| r.get(0))
        .optional()?;
    match existing {
        Some(d) if d == digest => {}
        Some(_) => return Err(HostError::VersionConflict(format!("{key} is already installed with different contents; publish a new version instead"))),
        None => {
            conn.execute(
                &format!("INSERT INTO packages (workspace_id, key, digest, manifest_json, source, installed_at) VALUES (?1, ?2, ?3, ?4, ?5, {})", db::NOW),
                params![WORKSPACE, key, digest, manifest.to_string(), source],
            )?;
        }
    }
    list(conn)?.into_iter().find(|p| p.key == key).ok_or_else(|| HostError::Internal("install vanished".into()))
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

// Refuse while any app's current layout uses it; old revisions may still name it, which only
// means restoring them shows a "not installed" placeholder.
pub fn uninstall(conn: &Connection, key: &str) -> Result<()> {
    for app in db::list_apps(conn)? {
        if let Some(head) = db::head(conn, &app.id)? {
            let used = head.graph["instances"].as_object().is_some_and(|i| i.values().any(|inst| inst["package"] == key));
            if used {
                return Err(HostError::Invalid(format!("{key} is used by your workspace; remove its blocks in Compose first")));
            }
        }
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
        assert_eq!(list(&conn).unwrap().len(), 2);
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
