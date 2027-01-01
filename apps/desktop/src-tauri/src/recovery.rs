//! Pilot hardening (blueprint section 33, phase 6): know when the store is damaged, keep
//! daily backups without being asked, and restore one without ever destroying the current data.

use crate::assets::{self, blob_path};
use crate::db::{self, HostError, Result};
use rusqlite::{Connection, OpenFlags, MAIN_DB};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;

pub const DAY: u64 = 24 * 60 * 60;
const KEEP_AUTO: usize = 7;

#[derive(Debug, Serialize)]
pub struct Health {
    pub ok: bool,
    pub problems: Vec<String>,
}

// SQLite's own page check, then every app's head must match its digest and walk back to revision 1.
pub fn check(conn: &Connection) -> Result<Health> {
    let mut problems = vec![];
    let quick: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if quick != "ok" {
        problems.push(format!("the database file is damaged ({quick})"));
        return Ok(Health { ok: false, problems });
    }
    for app in db::list_apps(conn)? {
        let Some(head) = db::head(conn, &app.id)? else { continue };
        if db::digest(&head.graph) != head.digest {
            problems.push(format!("{}'s current layout doesn't match its digest", app.id));
        }
        let chain = db::history(conn, &app.id, usize::MAX >> 1)?;
        let n = head.graph["revision"].as_i64().unwrap_or(0);
        if chain.len() as i64 != n || chain.last().and_then(|r| r.graph["revision"].as_i64()) != Some(1) {
            problems.push(format!("{}'s history is broken: {} of {n} revisions reachable", app.id, chain.len()));
        }
    }
    Ok(Health { ok: problems.is_empty(), problems })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub name: String,
    pub created_at: u64,
    pub automatic: bool,
    pub records: Option<i64>,
}

// Backup folders are named "<unix secs>" (manual), "<secs>-auto" or "<secs>-before-restore".
pub fn list(dir: &Path) -> Result<Vec<BackupInfo>> {
    let mut out = vec![];
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name().to_string_lossy().into_owned();
        let Some(created_at) = name.split('-').next().and_then(|s| s.parse().ok()) else { continue };
        let db_path = dir.join(&name).join("matter.sqlite");
        if !db_path.exists() {
            continue;
        }
        let records = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok().and_then(|c| db::count_records(&c).ok());
        out.push(BackupInfo { automatic: name.ends_with("-auto"), name, created_at, records });
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.name.cmp(&a.name)));
    Ok(out)
}

/// Backs up if the newest backup of any kind is a day old, then keeps only the newest automatic ones.
pub fn auto_backup(conn: &Connection, assets_dir: &Path, dir: &Path, now: u64) -> Result<Option<assets::BackupReport>> {
    let all = list(dir)?;
    if all.first().is_some_and(|b| now.saturating_sub(b.created_at) < DAY) {
        return Ok(None);
    }
    let report = assets::backup(conn, assets_dir, &dir.join(format!("{now}-auto")))?;
    for old in list(dir)?.into_iter().filter(|b| b.automatic).skip(KEEP_AUTO) {
        fs::remove_dir_all(dir.join(&old.name))?;
    }
    Ok(Some(report))
}

/// Restores a backup into the live connection. The current data is first saved as its own
/// backup, so a restore can itself be undone. Assets are content-addressed and never deleted,
/// so only the database moves; every file the backup lists must still be present and intact.
pub fn restore(conn: &mut Connection, assets_dir: &Path, dir: &Path, name: &str, now: u64) -> Result<String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err(HostError::Invalid("bad backup name".into()));
    }
    let src = dir.join(name);
    let db_path = src.join("matter.sqlite");
    let copy = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| HostError::NotFound(format!("no backup {name}: {e}")))?;
    let health = check(&copy)?;
    if !health.ok {
        return Err(HostError::Invalid(format!("that backup is damaged: {}", health.problems.join("; "))));
    }
    let listed: Value = serde_json::from_slice(&fs::read(src.join("assets.json"))?).map_err(|e| HostError::Invalid(format!("assets.json: {e}")))?;
    for a in listed["assets"].as_array().into_iter().flatten() {
        let sha = a["sha256"].as_str().unwrap_or("");
        let ok = fs::read(blob_path(assets_dir, sha)?).is_ok_and(|b| format!("{:x}", Sha256::digest(&b)) == sha);
        if !ok {
            return Err(HostError::Invalid(format!("a file that backup needs is missing or damaged ({sha})")));
        }
    }
    drop(copy);
    let safety = format!("{now}-before-restore");
    if let Err(e) = assets::backup(conn, assets_dir, &dir.join(&safety)) {
        // A damaged store may not back up cleanly; keep its raw bytes rather than refuse to repair.
        eprintln!("safety backup failed ({e}); keeping a raw copy instead");
        raw_copy(conn, &dir.join(&safety))?;
    }
    conn.restore(MAIN_DB, &db_path, None::<fn(rusqlite::backup::Progress)>)?;
    db::migrate(conn)?;
    Ok(safety)
}

fn raw_copy(conn: &Connection, dest: &Path) -> Result<()> {
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);"); // best effort on a damaged file
    let live = conn.path().ok_or_else(|| HostError::Internal("the live store has no file".into()))?;
    fs::create_dir_all(dest)?;
    let target = dest.join("matter.sqlite");
    if target.exists() {
        fs::remove_file(&target)?; // a half-written VACUUM INTO from the failed attempt
    }
    fs::copy(live, target)?;
    fs::write(dest.join("assets.json"), br#"{"format":1,"assets":[]}"#)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::tests::graph;
    use serde_json::json;
    use std::collections::BTreeSet;
    use std::time::Duration;
    use tempfile::tempdir;

    fn commit_next(conn: &mut Connection, note: usize) {
        let head = db::head(conn, "research").unwrap();
        let n = head.as_ref().map_or(1, |h| h.graph["revision"].as_i64().unwrap() + 1);
        let mut g = graph(n);
        // Bulk so a kill is likely to land inside a write, not between them.
        g["instances"]["sources"]["config"]["padding"] = json!("x".repeat(20_000 + note % 7 * 1000));
        let grants = vec!["sources:collection.read".to_string()];
        let rev = db::NewRevision {
            id: format!("r{n}"),
            app_id: "research".into(),
            parent_id: head.as_ref().map(|h| h.id.clone()),
            graph: g,
            author: if n == 1 { "system" } else { "user" }.into(),
            reason: format!("hammer {note}"),
        };
        let approved: BTreeSet<_> = db::grants_needed(&rev.graph, &grants).unwrap().into_iter().collect();
        db::commit_revision(conn, &rev, head.as_ref().map(|h| h.id.as_str()), &grants, &approved).unwrap();
        db::create_record(conn, "research", "notes", "matter.note@1", &json!({ "content": format!("note {note}") })).unwrap();
    }

    // Child mode: when spawned with MATTER_HAMMER_DB, commit forever until killed.
    fn hammer_if_child() -> bool {
        let Ok(path) = std::env::var("MATTER_HAMMER_DB") else { return false };
        let mut conn = db::open(Path::new(&path)).unwrap();
        for i in 0.. {
            commit_next(&mut conn, i);
            if i == 0 {
                fs::write(Path::new(&path).with_extension("landed"), "").unwrap();
            }
        }
        true
    }

    #[test]
    fn force_quit_mid_commit_keeps_the_last_committed_graph() {
        if hammer_if_child() {
            return;
        }
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("matter.sqlite");
        let landed = path.with_extension("landed");
        let me = std::env::current_exe().unwrap();
        let mut last = 0;
        for round in 0..5u64 {
            let _ = fs::remove_file(&landed);
            let mut child = std::process::Command::new(&me)
                .args(["--exact", "recovery::tests::force_quit_mid_commit_keeps_the_last_committed_graph", "--nocapture", "--test-threads=1"])
                .env("MATTER_HAMMER_DB", &path)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            // A slow machine can need a while to get going, so the clock starts at the first commit.
            let patience = std::time::Instant::now() + Duration::from_secs(30);
            while !landed.exists() && std::time::Instant::now() < patience {
                std::thread::sleep(Duration::from_millis(5));
            }
            std::thread::sleep(Duration::from_millis(50 + round * 90));
            child.kill().unwrap(); // SIGKILL: no destructors, no clean shutdown
            child.wait().unwrap();

            let conn = db::open(&path).unwrap();
            let health = check(&conn).unwrap();
            assert!(health.ok, "round {round}: {:?}", health.problems);
            let head = db::head(&conn, "research").unwrap().expect("some commit landed");
            let n = head.graph["revision"].as_i64().unwrap();
            assert!(n > last, "round {round}: no progress ({n})");
            assert_eq!(head.id, format!("r{n}"));
            last = n;
        }
    }

    fn live() -> (Connection, tempfile::TempDir) {
        let tmp = tempdir().unwrap();
        let mut conn = db::open(&tmp.path().join("matter.sqlite")).unwrap();
        fs::create_dir_all(tmp.path().join("assets")).unwrap();
        fs::create_dir_all(tmp.path().join("backups")).unwrap();
        commit_next(&mut conn, 0);
        (conn, tmp)
    }

    #[test]
    fn a_healthy_store_checks_out_and_a_tampered_head_does_not() {
        let (conn, _tmp) = live();
        assert!(check(&conn).unwrap().ok);
        conn.execute("UPDATE revisions SET graph_json = replace(graph_json, 'notes', 'n0tes')", []).unwrap();
        let h = check(&conn).unwrap();
        assert!(!h.ok && h.problems[0].contains("digest"), "{:?}", h.problems);
    }

    #[test]
    fn auto_backup_runs_once_a_day_and_keeps_seven() {
        let (conn, tmp) = live();
        let (assets_dir, dir) = (tmp.path().join("assets"), tmp.path().join("backups"));
        assert!(auto_backup(&conn, &assets_dir, &dir, 1_000_000).unwrap().is_some());
        assert!(auto_backup(&conn, &assets_dir, &dir, 1_000_000 + 60).unwrap().is_none(), "not twice a day");
        assets::backup(&conn, &assets_dir, &dir.join("5")).unwrap(); // a manual one, old
        for day in 1..=9 {
            auto_backup(&conn, &assets_dir, &dir, 1_000_000 + day * DAY).unwrap();
        }
        let all = list(&dir).unwrap();
        assert_eq!(all.iter().filter(|b| b.automatic).count(), 7);
        assert!(all.iter().any(|b| b.name == "5"), "manual backups are never pruned");
    }

    #[test]
    fn restore_brings_back_old_data_and_saves_the_current_first() {
        let (mut conn, tmp) = live();
        let (assets_dir, dir) = (tmp.path().join("assets"), tmp.path().join("backups"));
        assets::backup(&conn, &assets_dir, &dir.join("100")).unwrap();
        commit_next(&mut conn, 1);
        commit_next(&mut conn, 2);
        assert_eq!(db::count_records(&conn).unwrap(), 3);

        let safety = restore(&mut conn, &assets_dir, &dir, "100", 200).unwrap();
        assert_eq!(db::count_records(&conn).unwrap(), 1);
        assert_eq!(db::head(&conn, "research").unwrap().unwrap().graph["revision"], 1);
        assert!(check(&conn).unwrap().ok);

        // And the restore itself can be undone.
        restore(&mut conn, &assets_dir, &dir, &safety, 300).unwrap();
        assert_eq!(db::count_records(&conn).unwrap(), 3);
    }

    #[test]
    fn restore_still_works_when_the_live_store_cannot_back_up() {
        let (mut conn, tmp) = live();
        let (assets_dir, dir) = (tmp.path().join("assets"), tmp.path().join("backups"));
        assets::backup(&conn, &assets_dir, &dir.join("100")).unwrap();
        // The live store now lists a file that isn't on disk, so a normal backup of it fails.
        conn.execute(
            &format!("INSERT INTO assets (id, workspace_id, sha256, mime, size, name, created_at) VALUES ('a1', 'default', '{}', 'application/pdf', 1, 'gone.pdf', 'x')", "a".repeat(64)),
            [],
        )
        .unwrap();
        let safety = restore(&mut conn, &assets_dir, &dir, "100", 200).unwrap();
        assert!(dir.join(&safety).join("matter.sqlite").exists(), "the damaged store is kept");
        assert!(check(&conn).unwrap().ok);
    }

    #[test]
    fn restore_refuses_bad_names_and_damaged_backups() {
        let (mut conn, tmp) = live();
        let (assets_dir, dir) = (tmp.path().join("assets"), tmp.path().join("backups"));
        assert_eq!(restore(&mut conn, &assets_dir, &dir, "../etc", 1).unwrap_err().code(), "INVALID");
        assets::backup(&conn, &assets_dir, &dir.join("100")).unwrap();
        let bad = Connection::open(dir.join("100/matter.sqlite")).unwrap();
        bad.execute("UPDATE revisions SET digest = 'sha256:0'", []).unwrap();
        drop(bad);
        assert!(restore(&mut conn, &assets_dir, &dir, "100", 2).unwrap_err().to_string().contains("damaged"));
        assert_eq!(db::count_records(&conn).unwrap(), 1, "live data untouched");
    }
}
