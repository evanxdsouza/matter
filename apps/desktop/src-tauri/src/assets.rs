//! Content-addressed attachment store and backups (blueprint section 14).
//! Imported files are copied in; the user's original is never touched.

use crate::db::{self, HostError, Result, WORKSPACE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const MAX_PDF_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub sha256: String,
    pub mime: String,
    pub size: i64,
    pub name: String,
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

// Physical paths come from the hash only; a display name never becomes a path.
pub fn blob_path(dir: &Path, sha: &str) -> Result<PathBuf> {
    if !is_sha(sha) {
        return Err(HostError::Internal(format!("bad asset hash {sha:?}")));
    }
    Ok(dir.join(sha))
}

fn get_asset(conn: &Connection, id: &str) -> Result<Option<Asset>> {
    Ok(conn
        .query_row(
            "SELECT id, sha256, mime, size, name FROM assets WHERE workspace_id = ?1 AND id = ?2",
            [WORKSPACE, id],
            |r| Ok(Asset { id: r.get(0)?, sha256: r.get(1)?, mime: r.get(2)?, size: r.get(3)?, name: r.get(4)? }),
        )
        .optional()?)
}

/// Copies `src` into the store as a PDF: magic-byte check, size cap, SHA-256,
/// write to a temp file, then an atomic rename. Same bytes twice yield the same asset.
pub fn import_pdf(conn: &Connection, dir: &Path, src: &Path) -> Result<Asset> {
    let reject = |why: String| Err(HostError::AssetRejected(why));
    let meta = fs::metadata(src)?;
    if !meta.is_file() {
        return reject("not a regular file".into());
    }
    if meta.len() > MAX_PDF_BYTES {
        return reject(format!("larger than {} MB", MAX_PDF_BYTES / 1024 / 1024));
    }

    let mut input = File::open(src)?;
    let mut magic = [0u8; 5];
    if input.read_exact(&mut magic).is_err() || &magic != b"%PDF-" {
        return reject("not a PDF".into());
    }

    let tmp_dir = dir.join("tmp");
    fs::create_dir_all(&tmp_dir)?;
    let tmp = tmp_dir.join(uuid::Uuid::new_v4().to_string());
    let stash = (|| -> Result<(String, u64)> {
        let mut out = File::create(&tmp)?;
        let mut hasher = Sha256::new();
        hasher.update(magic);
        out.write_all(&magic)?;
        let mut total = magic.len() as u64;
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            total += n as u64;
            // The file can grow between the stat and the copy; enforce the cap on what we actually read.
            if total > MAX_PDF_BYTES {
                return Err(HostError::AssetRejected("file grew past the size limit while importing".into()));
            }
            hasher.update(&buf[..n]);
            out.write_all(&buf[..n])?;
        }
        out.sync_all()?;
        Ok((format!("{:x}", hasher.finalize()), total))
    })();
    let (sha, size) = match stash {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_file(&tmp); // best effort; the original error is what matters
            return Err(e);
        }
    };

    let dest = blob_path(dir, &sha)?;
    if dest.exists() {
        fs::remove_file(&tmp)?;
    } else {
        fs::rename(&tmp, &dest)?;
    }

    let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "document.pdf".into());
    let existing: Option<String> = conn
        .query_row("SELECT id FROM assets WHERE workspace_id = ?1 AND sha256 = ?2", [WORKSPACE, &sha], |r| r.get(0))
        .optional()?;
    let id = match existing {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO assets (id, workspace_id, sha256, mime, size, name, created_at)
                 VALUES (?1, ?2, ?3, 'application/pdf', ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                params![id, WORKSPACE, sha, size as i64, name],
            )?;
            id
        }
    };
    get_asset(conn, &id)?.ok_or_else(|| HostError::Internal("asset vanished after insert".into()))
}

pub fn read_asset(conn: &Connection, dir: &Path, id: &str) -> Result<Vec<u8>> {
    let asset = get_asset(conn, id)?.ok_or_else(|| HostError::NotFound(format!("no asset {id}")))?;
    let bytes = fs::read(blob_path(dir, &asset.sha256)?)?;
    if bytes.len() as i64 != asset.size {
        return Err(HostError::Internal(format!("asset {id} is damaged on disk")));
    }
    Ok(bytes)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejected {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub records: Vec<db::Record>,
    pub rejected: Vec<Rejected>,
}

/// Imports picked PDFs as `matter.source@1` records. Good files go in even if some are refused.
pub fn import_sources(conn: &mut Connection, dir: &Path, owner: &str, collection: &str, paths: &[PathBuf]) -> Result<ImportReport> {
    let mut report = ImportReport { records: vec![], rejected: vec![] };
    for path in paths {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let asset = match import_pdf(conn, dir, path) {
            Ok(a) => a,
            Err(e @ (HostError::AssetRejected(_) | HostError::Io(_))) => {
                report.rejected.push(Rejected { name, reason: e.to_string() });
                continue;
            }
            Err(e) => return Err(e),
        };
        let dupe: bool = conn
            .query_row(
                "SELECT 1 FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3 AND json_extract(values_json, '$.assetId') = ?4",
                [WORKSPACE, owner, collection, &asset.id],
                |_| Ok(true),
            )
            .optional()?
            .is_some();
        if dupe {
            report.rejected.push(Rejected { name, reason: "already in your sources".into() });
            continue;
        }
        let title = Path::new(&asset.name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or(asset.name.clone());
        let values = json!({ "title": title, "type": "pdf", "authors": [], "assetId": asset.id });
        report.records.push(db::create_record(conn, owner, collection, "matter.source@1", &values)?);
    }
    Ok(report)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    pub path: String,
    pub records: i64,
    pub assets: usize,
}

/// Consistent snapshot (VACUUM INTO, not a raw file copy) plus a manifest of asset hashes,
/// then verified by opening the copy and re-hashing every blob. Assets are content-addressed,
/// so the manifest is enough to prove the blobs are intact.
pub fn backup(conn: &Connection, assets_dir: &Path, dest: &Path) -> Result<BackupReport> {
    fs::create_dir_all(dest)?;
    let db_path = dest.join("matter.sqlite");
    if db_path.exists() {
        return Err(HostError::Invalid(format!("{} already exists", db_path.display())));
    }
    let db_str = db_path.to_str().ok_or_else(|| HostError::Internal("backup path is not UTF-8".into()))?;
    conn.execute("VACUUM INTO ?1", [db_str])?;

    let mut stmt = conn.prepare("SELECT sha256, size FROM assets WHERE workspace_id = ?1 ORDER BY sha256")?;
    let herd: Vec<(String, i64)> = stmt.query_map([WORKSPACE], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let manifest: Vec<_> = herd.iter().map(|(sha, size)| json!({ "sha256": sha, "size": size })).collect();
    fs::write(dest.join("assets.json"), serde_json::to_vec_pretty(&json!({ "format": 1, "assets": manifest })).map_err(|e| HostError::Internal(e.to_string()))?)?;

    let copy = Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let (live, copied) = (db::count_records(conn)?, db::count_records(&copy)?);
    if live != copied {
        return Err(HostError::Internal(format!("backup has {copied} records, live store has {live}")));
    }
    for (sha, _) in &herd {
        let bytes = fs::read(blob_path(assets_dir, sha)?)?;
        if format!("{:x}", Sha256::digest(&bytes)) != *sha {
            return Err(HostError::Internal(format!("asset {sha} is damaged on disk")));
        }
    }
    Ok(BackupReport { path: dest.display().to_string(), records: copied, assets: herd.len() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use tempfile::tempdir;

    fn pdf(dir: &Path, name: &str, body: &[u8]) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, [b"%PDF-1.7\n".as_slice(), body].concat()).unwrap();
        p
    }

    fn store() -> (Connection, tempfile::TempDir) {
        let tmp = tempdir().unwrap();
        let conn = db::open(&tmp.path().join("matter.sqlite")).unwrap();
        fs::create_dir_all(tmp.path().join("assets")).unwrap();
        (conn, tmp)
    }

    #[test]
    fn import_copies_hashes_and_dedupes() {
        let (mut conn, tmp) = store();
        let assets = tmp.path().join("assets");
        let src = pdf(tmp.path(), "Paper One.pdf", b"hello");
        let original = fs::read(&src).unwrap();

        let report = import_sources(&mut conn, &assets, "research", "sources", &[src.clone(), src.clone()]).unwrap();
        assert_eq!(report.records.len(), 1);
        assert_eq!(report.rejected[0].reason, "already in your sources");
        assert_eq!(report.records[0].values["title"], "Paper One");

        let asset_id = report.records[0].values["assetId"].as_str().unwrap();
        assert_eq!(read_asset(&conn, &assets, asset_id).unwrap(), original);
        assert_eq!(fs::read(&src).unwrap(), original, "the user's file is untouched");
        assert!(fs::read_dir(assets.join("tmp")).unwrap().next().is_none(), "no temp files left behind");
    }

    #[test]
    fn non_pdfs_are_refused_but_good_files_still_go_in() {
        let (mut conn, tmp) = store();
        let assets = tmp.path().join("assets");
        let fake = tmp.path().join("evil.pdf");
        fs::write(&fake, b"#!/bin/sh\necho gotcha").unwrap();
        let empty = tmp.path().join("empty.pdf");
        fs::write(&empty, b"").unwrap();
        let good = pdf(tmp.path(), "fine.pdf", b"ok");

        let report = import_sources(&mut conn, &assets, "research", "sources", &[fake, empty, tmp.path().to_path_buf(), good]).unwrap();
        assert_eq!(report.records.len(), 1);
        let reasons: Vec<_> = report.rejected.iter().map(|r| r.reason.as_str()).collect();
        assert_eq!(reasons, ["not a PDF", "not a PDF", "not a regular file"]);
    }

    #[test]
    fn hash_names_cannot_escape_the_store() {
        let dir = Path::new("/tmp/assets");
        assert!(blob_path(dir, "../../etc/passwd").is_err());
        assert!(blob_path(dir, &"A".repeat(64)).is_err());
        assert!(blob_path(dir, &"a".repeat(64)).is_ok());
    }

    #[test]
    fn backup_restores_into_a_separate_directory_with_everything_intact() {
        let (mut conn, tmp) = store();
        let assets = tmp.path().join("assets");
        import_sources(&mut conn, &assets, "research", "sources", &[pdf(tmp.path(), "a.pdf", b"a"), pdf(tmp.path(), "b.pdf", b"b")]).unwrap();
        db::create_record(&mut conn, "research", "notes", "matter.note@1", &json!({ "content": "page 3 is key", "page": 3 })).unwrap();

        let dest = tmp.path().join("backups/one");
        let report = backup(&conn, &assets, &dest).unwrap();
        assert_eq!((report.records, report.assets), (3, 2));

        let restored = db::open(&dest.join("matter.sqlite")).unwrap();
        let notes = db::list_records(&restored, "research", "notes").unwrap();
        assert_eq!(notes[0].values["content"], "page 3 is key");
        assert_eq!(db::list_records(&restored, "research", "sources").unwrap().len(), 2);

        assert_eq!(backup(&conn, &assets, &dest).unwrap_err().code(), "INVALID", "never overwrite a backup");
    }

    #[test]
    fn backup_notices_a_damaged_blob() {
        let (mut conn, tmp) = store();
        let assets = tmp.path().join("assets");
        let r = import_sources(&mut conn, &assets, "research", "sources", &[pdf(tmp.path(), "a.pdf", b"a")]).unwrap();
        let sha: String = conn
            .query_row("SELECT sha256 FROM assets WHERE id = ?1", [r.records[0].values["assetId"].as_str().unwrap()], |x| x.get(0))
            .unwrap();
        fs::write(assets.join(&sha), b"%PDF-tampered").unwrap();
        assert_eq!(backup(&conn, &assets, &tmp.path().join("bk")).unwrap_err().code(), "INTERNAL");
    }
}
