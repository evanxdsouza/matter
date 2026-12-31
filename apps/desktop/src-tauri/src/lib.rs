//! Trusted desktop host (blueprint section 08). The renderer gets these narrow
//! commands and nothing else: no filesystem, no SQL, no generic bridge.

mod assistant;
mod assets;
mod db;
mod export;
mod packages;
mod recovery;

use db::{HostError, NewRevision, Result};
use rusqlite::Connection;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{ipc::Response, AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

struct Host {
    // One serialized writer, as section 14 asks.
    conn: Mutex<Connection>,
    assets: PathBuf,
    backups: PathBuf,
}

impl Host {
    fn db<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut conn = self.conn.lock().map_err(|_| HostError::Internal("database lock poisoned".into()))?;
        f(&mut conn)
    }
}

fn describe(grant: &str) -> String {
    let (instance, capability) = grant.split_once(':').unwrap_or((grant, ""));
    let what = match capability {
        "collection.read" => "read its records",
        "collection.write" => "add and change its records",
        "asset.import" => "import files you pick",
        "asset.read" => "open files you imported",
        other => other,
    };
    format!("• {instance}: {what}")
}

#[tauri::command]
async fn apps_list(host: State<'_, Host>) -> Result<Vec<db::AppSummary>> {
    host.db(|c| db::list_apps(c))
}

#[tauri::command]
async fn revision_head(host: State<'_, Host>, app_id: String) -> Result<Option<db::Revision>> {
    host.db(|c| db::head(c, &app_id))
}

#[tauri::command]
async fn revision_get(host: State<'_, Host>, id: String) -> Result<Option<db::Revision>> {
    host.db(|c| db::get_revision(c, &id))
}

#[tauri::command]
async fn revision_history(host: State<'_, Host>, app_id: String) -> Result<Vec<db::Revision>> {
    host.db(|c| db::history(c, &app_id, 100))
}

/// The user picks a parent folder natively; the export goes into a new folder inside it.
#[tauri::command]
async fn workspace_export(app: AppHandle, host: State<'_, Host>, app_id: String) -> Result<Option<export::ExportReport>> {
    let Some(parent) = app.dialog().file().set_title("Export workspace to…").blocking_pick_folder() else {
        return Ok(None);
    };
    let parent = parent.into_path().map_err(|e| HostError::Invalid(format!("unusable folder: {e}")))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| HostError::Internal(e.to_string()))?
        .as_secs();
    let dest = parent.join(format!("Matter export {stamp}"));
    host.db(|c| export::export_workspace(c, &host.assets, &app_id, &dest)).map(Some)
}

#[tauri::command]
async fn assistant_status() -> bool {
    assistant::connected()
}

#[tauri::command]
async fn assistant_connect(key: String) -> Result<()> {
    assistant::save_key(&key)
}

#[tauri::command]
async fn assistant_forget() -> Result<()> {
    assistant::forget_key()
}

#[tauri::command]
async fn assistant_step(messages: Vec<anthropic::types::beta::messages::BetaMessageParam>) -> Result<anthropic::types::beta::messages::BetaMessage> {
    assistant::step(messages).await
}

#[tauri::command]
async fn packages_list(host: State<'_, Host>) -> Result<Vec<packages::Installed>> {
    host.db(|c| packages::list(c))
}

#[tauri::command]
async fn package_install(host: State<'_, Host>, manifest: serde_json::Value, digest: String) -> Result<packages::Installed> {
    host.db(|c| packages::install(c, &manifest, &digest, "catalogue"))
}

/// The host opens the picker and reads the file, so the renderer can't point it at arbitrary paths.
#[tauri::command]
async fn package_install_file(app: AppHandle, host: State<'_, Host>) -> Result<Option<packages::Installed>> {
    let Some(file) = app.dialog().file().add_filter("Matter package", &["json"]).set_title("Install a block package").blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| HostError::Invalid(format!("unusable file: {e}")))?;
    if std::fs::metadata(&path)?.len() > 256 * 1024 {
        return Err(HostError::Invalid("a package file is at most 256 KB".into()));
    }
    let doc: serde_json::Value = serde_json::from_slice(&std::fs::read(&path)?).map_err(|e| HostError::Invalid(format!("not JSON: {e}")))?;
    let digest = doc["digest"].as_str().ok_or_else(|| HostError::Invalid("the file has no digest".into()))?.to_string();
    host.db(|c| packages::install(c, &doc["manifest"], &digest, "file")).map(Some)
}

#[tauri::command]
async fn package_uninstall(host: State<'_, Host>, key: String) -> Result<()> {
    host.db(|c| packages::uninstall(c, &key))
}

#[tauri::command]
async fn grants_list(host: State<'_, Host>, app_id: String) -> Result<Vec<String>> {
    host.db(|c| Ok(db::grants(c, &app_id)?.into_iter().collect()))
}

/// New grants are confirmed in a native dialog the renderer can't draw over or click
/// for the user; then the commit re-checks the head under the lock.
#[tauri::command]
async fn revision_commit(
    app: AppHandle,
    host: State<'_, Host>,
    revision: NewRevision,
    expected_head_id: Option<String>,
    grants: Vec<String>,
) -> Result<db::Revision> {
    let pending = host.db(|c| db::pending_grants(c, &revision.app_id, &grants))?;
    let mut approved = BTreeSet::new();
    if !pending.is_empty() {
        let lines: Vec<String> = pending.iter().map(|g| describe(g)).collect();
        let yes = app
            .dialog()
            .message(format!("{} wants to:\n\n{}", revision.app_id, lines.join("\n")))
            .title("Allow access?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Don't allow".into()))
            .blocking_show();
        if !yes {
            return Err(HostError::GrantDenied(pending.join(", ")));
        }
        approved.extend(pending);
    }
    host.db(|c| db::commit_revision(c, &revision, expected_head_id.as_deref(), &grants, &approved))
}

#[tauri::command]
async fn records_list(host: State<'_, Host>, app_id: String, instance_id: String, collection_id: String) -> Result<Vec<db::Record>> {
    host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "collection.read", Some(&collection_id))?;
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::list_records(c, &owner, &name)
    })
}

#[tauri::command]
async fn record_create(
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    schema: String,
    values: serde_json::Value,
) -> Result<db::Record> {
    host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "collection.write", Some(&collection_id))?;
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::create_record(c, &owner, &name, &schema, &values)
    })
}

#[tauri::command]
async fn record_update(
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    id: String,
    values: serde_json::Value,
    version: i64,
) -> Result<db::Record> {
    host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "collection.write", Some(&collection_id))?;
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::update_record(c, &owner, &name, &id, &values, version)
    })
}

#[tauri::command]
async fn record_delete(
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    id: String,
    version: i64,
) -> Result<()> {
    host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "collection.write", Some(&collection_id))?;
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::delete_record(c, &owner, &name, &id, version)
    })
}

/// The host opens the picker itself, so the renderer never hands it a path.
#[tauri::command]
async fn sources_import(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
) -> Result<assets::ImportReport> {
    let (owner, name) = host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "asset.import", None)?;
        db::authorize(c, &app_id, &instance_id, "collection.write", Some(&collection_id))?;
        db::resolve_collection(c, &app_id, &collection_id)
    })?;
    let picked = app.dialog().file().set_title("Import PDFs").add_filter("PDF", &["pdf"]).blocking_pick_files();
    let Some(picked) = picked else {
        return Ok(assets::ImportReport { records: vec![], rejected: vec![] });
    };
    let paths = picked
        .into_iter()
        .map(|p| p.into_path().map_err(|e| HostError::Invalid(format!("unusable file selection: {e}"))))
        .collect::<Result<Vec<_>>>()?;
    host.db(|c| assets::import_sources(c, &host.assets, &owner, &name, &paths))
}

#[tauri::command]
async fn asset_read(host: State<'_, Host>, app_id: String, instance_id: String, asset_id: String) -> Result<Response> {
    let bytes = host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "asset.read", None)?;
        assets::read_asset(c, &host.assets, &asset_id)
    })?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn app_rename(host: State<'_, Host>, app_id: String, name: String) -> Result<()> {
    host.db(|c| db::rename_app(c, &app_id, &name))
}

/// Asks natively and backs up first: deleting an app removes its records too.
#[tauri::command]
async fn app_delete(app: AppHandle, host: State<'_, Host>, app_id: String) -> Result<bool> {
    let name = host.db(|c| {
        db::list_apps(c)?.into_iter().find(|a| a.id == app_id).map(|a| a.name).ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))
    })?;
    let yes = app
        .dialog()
        .message(format!("Delete \"{name}\" and everything in it? Matter makes a backup first, so you can get it back from History → Backups."))
        .title("Delete app?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Delete".into(), "Cancel".into()))
        .blocking_show();
    if !yes {
        return Ok(false);
    }
    let dest = host.backups.join(format!("{}-before-delete", unix_now()?));
    host.db(|c| {
        assets::backup(c, &host.assets, &dest)?;
        db::delete_app(c, &app_id)
    })?;
    Ok(true)
}

#[tauri::command]
async fn health_check(host: State<'_, Host>) -> Result<recovery::Health> {
    host.db(|c| recovery::check(c))
}

#[tauri::command]
async fn backups_list(host: State<'_, Host>) -> Result<Vec<recovery::BackupInfo>> {
    recovery::list(&host.backups)
}

/// Asks natively, so a confirmation can't be faked by the page. Returns the safety backup's name.
#[tauri::command]
async fn backup_restore(app: AppHandle, host: State<'_, Host>, name: String) -> Result<Option<String>> {
    let yes = app
        .dialog()
        .message(format!("Restore the backup \"{name}\"? Your current workspace is saved as a backup first, so you can undo this."))
        .title("Restore backup?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Restore".into(), "Cancel".into()))
        .blocking_show();
    if !yes {
        return Ok(None);
    }
    host.db(|c| recovery::restore(c, &host.assets, &host.backups, &name, unix_now()?)).map(Some)
}

fn unix_now() -> Result<u64> {
    Ok(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| HostError::Internal(e.to_string()))?
        .as_secs())
}

#[tauri::command]
async fn backup_create(host: State<'_, Host>) -> Result<assets::BackupReport> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| HostError::Internal(e.to_string()))?
        .as_secs();
    let dest = host.backups.join(stamp.to_string());
    host.db(|c| assets::backup(c, &host.assets, &dest))
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let assets = data.join("assets");
            let backups = data.join("backups");
            std::fs::create_dir_all(&assets)?;
            std::fs::create_dir_all(&backups)?;
            let conn = db::open(&data.join("matter.sqlite"))?;
            app.manage(Host { conn: Mutex::new(conn), assets, backups });
            // Daily safety net, off the startup path. A failure is logged, never fatal.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let host = handle.state::<Host>();
                let done = unix_now().and_then(|now| host.db(|c| recovery::auto_backup(c, &host.assets, &host.backups, now)));
                if let Err(e) = done {
                    eprintln!("automatic backup failed: {e}");
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            apps_list,
            app_rename,
            app_delete,
            health_check,
            backups_list,
            backup_restore,
            revision_head,
            revision_get,
            revision_history,
            packages_list,
            package_install,
            package_install_file,
            package_uninstall,
            assistant_status,
            assistant_connect,
            assistant_forget,
            assistant_step,
            workspace_export,
            grants_list,
            revision_commit,
            records_list,
            record_create,
            record_update,
            record_delete,
            sources_import,
            asset_read,
            backup_create,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Matter");
}

#[cfg(test)]
mod privacy {
    use serde_json::Value;

    // The renderer holds record text and PDFs; if it could reach the network, a bug or a
    // malicious PDF could send them out. Only the host talks to the internet, and only to Anthropic.
    #[test]
    fn the_page_cannot_reach_the_network() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().expect("a CSP is set");
        for directive in csp.split(';').map(str::trim) {
            let mut parts = directive.split_whitespace();
            let name = parts.next().unwrap_or("");
            for src in parts {
                assert!(src != "*" && !src.starts_with("https:") && src != "http:", "{name} allows {src}");
                if name == "connect-src" {
                    assert!(src == "ipc:" || src == "http://ipc.localhost", "connect-src allows {src}");
                }
                if src.starts_with("http://") {
                    assert_eq!(src, "http://ipc.localhost", "{name} allows {src}");
                }
            }
        }
        assert!(csp.contains("connect-src"), "connect-src must be explicit");
    }

    #[test]
    fn the_window_gets_no_plugin_powers() {
        let cap: Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(cap["permissions"], serde_json::json!(["core:default"]));
    }
}
