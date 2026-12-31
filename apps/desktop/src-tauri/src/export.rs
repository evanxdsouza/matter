//! Portable workspace export (blueprint section 26): the app definition, its collections with
//! the exact schema documents they pin, records and files. Enough to validate the data without
//! this installation. Grants, revisions and local paths stay behind.

use crate::db::{self, HostError, Result, WORKSPACE};
use crate::schemas;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub path: String,
    pub records: usize,
    pub assets: usize,
}

/// Records of one export, grouped by schema family ("acme.task@1").
pub type ByFamily = std::collections::HashMap<String, Vec<db::Record>>;

/// Readable extras built into Matter. Each looks at the records by family and may add one file
/// next to workspace.json, which is complete without them. Generic export knows none of their
/// schema names: a new extra is a module and a line here, not a change to the code above.
const EXTRAS: [fn(&ByFamily) -> Option<(&'static str, String)>; 1] = [crate::research_export::notes_md];

pub fn export_workspace(conn: &Connection, assets_dir: &Path, app_id: &str, dest: &Path) -> Result<ExportReport> {
    if dest.exists() {
        return Err(HostError::Invalid(format!("{} already exists", dest.display())));
    }
    let head = db::head(conn, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;

    // Everything this app owns (even collections no block shows any more) plus what it binds to.
    let mut stmt = conn.prepare("SELECT id FROM collections WHERE workspace_id = ?1 AND app_id = ?2")?;
    let mut named: Vec<String> = stmt.query_map([WORKSPACE, app_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    named.extend(db::bindings(&head.graph)?.into_iter().map(|(local, _)| local));
    named.sort();
    named.dedup();
    let mut by_family = ByFamily::default();
    let mut schema_docs = std::collections::BTreeMap::new();
    let mut out_collections = vec![];
    let mut total = 0;
    let mut asset_ids = std::collections::BTreeSet::new();
    for local in &named {
        let (owner, name) = db::resolve_collection(conn, app_id, local)?;
        let meta: Option<(String, String)> = conn
            .query_row(
                "SELECT schema_id, name FROM collections WHERE workspace_id = ?1 AND app_id = ?2 AND id = ?3",
                [WORKSPACE, owner.as_str(), name.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((schema, display)) = meta else { continue };
        let doc = schemas::require(conn, &schema)?;
        let records = db::list_records(conn, &owner, &name)?;
        total += records.len();
        asset_ids.extend(records.iter().flat_map(|r| schemas::asset_refs(&doc, &r.values)));
        schema_docs.insert(schema.clone(), doc);
        out_collections.push(json!({
            "id": local,
            "name": display,
            "schema": schema,
            "owner": if owner == app_id { Value::Null } else { json!({ "app": owner, "collection": name }) },
            "records": records.iter().map(|r| json!({ "id": r.id, "values": r.values, "createdAt": r.created_at, "updatedAt": r.updated_at })).collect::<Vec<_>>(),
        }));
        by_family.entry(schemas::family(&schema)).or_default().extend(records);
    }

    let mut stmt = conn.prepare("SELECT id, sha256, mime, size, name FROM assets WHERE workspace_id = ?1 ORDER BY created_at")?;
    let assets: Vec<(String, String, String, i64, String)> = stmt
        .query_map([WORKSPACE], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|(id, ..)| asset_ids.contains(id))
        .collect();

    // Write into a temp sibling and rename at the end, so a failed export leaves no half folder.
    let staging = dest.with_extension("partial");
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    let result = (|| -> Result<()> {
        fs::create_dir_all(staging.join("assets"))?;
        let mut out_assets = vec![];
        for (id, sha, mime, size, name) in &assets {
            let file = format!("assets/{sha}.pdf");
            fs::write(staging.join(&file), crate::assets::read_asset(conn, assets_dir, id)?)?;
            out_assets.push(json!({ "id": id, "sha256": sha, "mime": mime, "size": size, "name": name, "file": file }));
        }
        let bundle = json!({
            "format": 2,
            "app": { "id": head.app_id, "graph": head.graph, "digest": head.digest },
            "schemas": schema_docs.iter().map(|(r, doc)| json!({ "ref": r, "digest": db::digest(doc), "doc": doc })).collect::<Vec<_>>(),
            "collections": out_collections,
            "assets": out_assets,
        });
        let pretty = serde_json::to_vec_pretty(&bundle).map_err(|e| HostError::Internal(e.to_string()))?;
        fs::write(staging.join("workspace.json"), pretty)?;
        for (file, contents) in EXTRAS.iter().filter_map(|extra| extra(&by_family)) {
            fs::write(staging.join(file), contents)?;
        }
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_dir_all(&staging); // best effort; report the real failure
        return Err(e);
    }
    fs::rename(&staging, dest)?;
    Ok(ExportReport { path: dest.display().to_string(), records: total, assets: assets.len() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{assets, db};
    use std::collections::BTreeSet;
    use tempfile::tempdir;

    #[test]
    fn export_has_graph_records_files_and_readable_notes_but_no_grants() {
        let tmp = tempdir().unwrap();
        let mut conn = db::open(&tmp.path().join("m.sqlite")).unwrap();
        let store = tmp.path().join("assets");
        fs::create_dir_all(&store).unwrap();

        let graph = json!({ "schemaVersion": 1, "appId": "research", "revision": 1,
            "instances": { "sources": { "package": "matter.sources@1.0.0", "config": { "collectionId": "sources" } } },
            "edges": [], "layout": { "panels": [] } });
        let wanted = vec!["sources:collection.read".to_string()];
        let rev = db::NewRevision { id: "r1".into(), app_id: "research".into(), parent_id: None, graph, author: "system".into(), reason: "t".into() };
        db::commit_revision(&mut conn, &rev, None, &wanted, &db::grants_needed(&rev.graph, &wanted).unwrap().into_iter().collect::<BTreeSet<_>>()).unwrap();

        let pdf = tmp.path().join("Smith 2024.pdf");
        fs::write(&pdf, b"%PDF-1.7 body").unwrap();
        let src = assets::import_sources(&mut conn, &store, "research", "sources", &[pdf]).unwrap().records.remove(0);
        db::create_record(&mut conn, "research", "notes", "matter.note@1", &json!({ "content": "Key claim", "sourceId": src.id, "page": 4, "quote": "the effect holds" })).unwrap();
        db::create_record(&mut conn, "research", "notes", "matter.note@1", &json!({ "content": "stray thought" })).unwrap();
        db::create_record(&mut conn, "research", "tasks", "matter.task@1", &json!({ "title": "Draft intro", "status": "done", "dueAt": "2027-01-10" })).unwrap();

        let dest = tmp.path().join("out");
        let report = export_workspace(&conn, &store, "research", &dest).unwrap();
        assert_eq!((report.records, report.assets), (4, 1));

        let bundle: Value = serde_json::from_slice(&fs::read(dest.join("workspace.json")).unwrap()).unwrap();
        assert_eq!(bundle["app"]["graph"]["appId"], "research");
        assert!(bundle.get("grants").is_none());
        let file = bundle["assets"][0]["file"].as_str().unwrap();
        assert_eq!(fs::read(dest.join(file)).unwrap(), b"%PDF-1.7 body");

        let md = fs::read_to_string(dest.join("notes.md")).unwrap();
        assert!(md.contains("## Smith 2024\n"), "{md}");
        assert!(md.contains("> the effect holds (p. 4)\n\nKey claim"), "{md}");
        assert!(md.contains("## Other notes\n\nstray thought"), "{md}");
        assert!(md.contains("- [x] Draft intro (due 2027-01-10)"), "{md}");
        assert!(!tmp.path().join("out.partial").exists());

        assert_eq!(export_workspace(&conn, &store, "research", &dest).unwrap_err().code(), "INVALID", "never overwrite an export");
    }
}
