//! Trusted desktop host (blueprint section 08). The renderer gets these narrow
//! commands and nothing else: no filesystem, no SQL, no generic bridge.

#[cfg(test)]
mod acceptance;
mod assistant;
mod assets;
mod db;
mod export;
mod packages;
mod recovery;
mod schemas;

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

fn describe(conn: &Connection, grant: &str) -> String {
    if let Some(rest) = grant.strip_prefix("@bind:") {
        let (local, target) = rest.split_once('=').unwrap_or((rest, ""));
        let (app, collection) = target.split_once('/').unwrap_or((target, ""));
        let name = db::list_apps(conn).ok().and_then(|a| a.into_iter().find(|a| a.id == app)).map_or(app.to_owned(), |a| a.name);
        return format!("• use \"{collection}\" from {name} (as {local}): read and change its records");
    }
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
    let (pending, lines) = host.db(|c| {
        let pending = db::pending_grants(c, &revision.app_id, &db::grants_needed(&revision.graph, &grants)?)?;
        let lines: Vec<String> = pending.iter().map(|g| describe(c, g)).collect();
        Ok((pending, lines))
    })?;
    let mut approved = BTreeSet::new();
    if !pending.is_empty() {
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

/// A block's door to one collection: its grant, its configured collection, the binding behind
/// that name, and (for installed packages that say so) the schema family it expects there.
fn scoped(c: &Connection, app_id: &str, instance: &str, capability: &str, collection: &str) -> Result<(String, String)> {
    db::authorize(c, app_id, instance, capability, Some(collection))?;
    let (owner, name) = db::resolve_collection(c, app_id, collection)?;
    let head = db::head(c, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;
    let package = head.graph["instances"][instance]["package"].as_str().unwrap_or("");
    if let (Some(family), Ok(pinned)) = (packages::required_family(c, package, "collectionId")?, db::pinned_schema(c, &owner, &name)) {
        if schemas::family(&pinned) != family {
            return Err(HostError::Invalid(format!("{package} works with {family}, but {collection} holds {pinned}")));
        }
    }
    Ok((owner, name))
}

#[tauri::command]
async fn records_list(host: State<'_, Host>, app_id: String, instance_id: String, collection_id: String) -> Result<Vec<db::Record>> {
    host.db(|c| {
        let (owner, name) = scoped(c, &app_id, &instance_id, "collection.read", &collection_id)?;
        db::list_records(c, &owner, &name)
    })
}

#[tauri::command]
async fn records_query(host: State<'_, Host>, app_id: String, instance_id: String, collection_id: String, query: db::Query) -> Result<db::Page> {
    host.db(|c| {
        let (owner, name) = scoped(c, &app_id, &instance_id, "collection.read", &collection_id)?;
        db::query_records(c, &owner, &name, &query)
    })
}

#[tauri::command]
async fn record_create(
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    schema: Option<String>,
    values: serde_json::Value,
) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = scoped(c, &app_id, &instance_id, "collection.write", &collection_id)?;
        db::check_asset_refs(c, &app_id, &db::write_schema(c, &owner, &name, schema.as_deref())?, &values)?;
        db::insert_record(c, &owner, &name, schema.as_deref(), &values)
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
        let (owner, name) = scoped(c, &app_id, &instance_id, "collection.write", &collection_id)?;
        db::check_asset_refs(c, &app_id, &db::pinned_schema(c, &owner, &name)?, &values)?;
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
        let (owner, name) = scoped(c, &app_id, &instance_id, "collection.write", &collection_id)?;
        db::delete_record(c, &owner, &name, &id, version)
    })
}

// ---------- Data Manager: the person acting on one app's data, not a block ----------
// These skip instance grants (there is no block), but never app isolation: every name goes
// through the app's own collections or its approved bindings, and the host validates every write.

#[tauri::command]
async fn schemas_list(host: State<'_, Host>) -> Result<Vec<schemas::Registered>> {
    host.db(|c| schemas::list(c))
}

#[tauri::command]
async fn schema_register(host: State<'_, Host>, doc: serde_json::Value) -> Result<String> {
    host.db(|c| schemas::register(c, &doc, "user"))
}

#[tauri::command]
async fn schema_delete(host: State<'_, Host>, reference: String) -> Result<()> {
    host.db(|c| schemas::delete(c, &reference))
}

#[tauri::command]
async fn collections_list(host: State<'_, Host>, app_id: String) -> Result<Vec<db::Collection>> {
    host.db(|c| db::list_collections(c, &app_id))
}

#[tauri::command]
async fn collection_create(host: State<'_, Host>, app_id: String, id: String, name: String, schema: String) -> Result<db::Collection> {
    host.db(|c| db::create_collection(c, &app_id, &id, &name, &schema))
}

#[tauri::command]
async fn collection_rename(host: State<'_, Host>, app_id: String, id: String, name: String) -> Result<()> {
    host.db(|c| db::rename_collection(c, &app_id, &id, &name))
}

/// Asks natively and backs up first, like deleting an app.
#[tauri::command]
async fn collection_delete(app: AppHandle, host: State<'_, Host>, app_id: String, id: String) -> Result<bool> {
    let col = host.db(|c| db::get_collection(c, &app_id, &id))?;
    let yes = app
        .dialog()
        .message(format!("Delete \"{}\" and its {} record(s)? Matter makes a backup first.", col.name, col.records))
        .title("Delete collection?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Delete".into(), "Cancel".into()))
        .blocking_show();
    if !yes {
        return Ok(false);
    }
    let dest = host.backups.join(format!("{}-before-delete", unix_now()?));
    host.db(|c| {
        assets::backup(c, &host.assets, &dest)?;
        db::delete_collection(c, &app_id, &id)
    })?;
    Ok(true)
}

#[tauri::command]
async fn data_query(host: State<'_, Host>, app_id: String, collection_id: String, query: db::Query) -> Result<db::Page> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::query_records(c, &owner, &name, &query)
    })
}

#[tauri::command]
async fn data_create(host: State<'_, Host>, app_id: String, collection_id: String, values: serde_json::Value) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::check_asset_refs(c, &app_id, &db::pinned_schema(c, &owner, &name)?, &values)?;
        db::insert_record(c, &owner, &name, None, &values)
    })
}

#[tauri::command]
async fn data_update(host: State<'_, Host>, app_id: String, collection_id: String, id: String, values: serde_json::Value, version: i64) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::check_asset_refs(c, &app_id, &db::pinned_schema(c, &owner, &name)?, &values)?;
        db::update_record(c, &owner, &name, &id, &values, version)
    })
}

#[tauri::command]
async fn data_delete(host: State<'_, Host>, app_id: String, collection_id: String, id: String, version: i64) -> Result<()> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::delete_record(c, &owner, &name, &id, version)
    })
}

#[tauri::command]
async fn migration_preview(host: State<'_, Host>, app_id: String, collection_id: String, target: String) -> Result<db::MigrationPreview> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::preview_migration(c, &owner, &name, &target)
    })
}

/// Rewrites records, so it asks natively and backs up first; `expected_from` is the preview's pin.
#[tauri::command]
async fn migration_apply(app: AppHandle, host: State<'_, Host>, app_id: String, collection_id: String, target: String, expected_from: String) -> Result<Option<db::MigrationPreview>> {
    let preview = host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::preview_migration(c, &owner, &name, &target)
    })?;
    let yes = app
        .dialog()
        .message(format!("Move {collection_id} from {} to {target}? {} record(s) fit; {}", preview.from, preview.compatible, if preview.changes.is_empty() { "nothing else changes.".to_string() } else { preview.changes.join(", ") + "." }))
        .title("Migrate collection?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Migrate".into(), "Cancel".into()))
        .blocking_show();
    if !yes {
        return Ok(None);
    }
    let dest = host.backups.join(format!("{}-before-migrate", unix_now()?));
    host.db(|c| {
        assets::backup(c, &host.assets, &dest)?;
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::migrate_collection(c, &owner, &name, &target, &expected_from)
    })
    .map(Some)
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
        scoped(c, &app_id, &instance_id, "collection.write", &collection_id)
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
        if !db::asset_reachable(c, &app_id, &asset_id)? {
            return Err(HostError::GrantMissing(format!("no record in this app refers to file {asset_id}")));
        }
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
            records_query,
            schemas_list,
            schema_register,
            schema_delete,
            collections_list,
            collection_create,
            collection_rename,
            collection_delete,
            data_query,
            data_create,
            data_update,
            data_delete,
            migration_preview,
            migration_apply,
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
