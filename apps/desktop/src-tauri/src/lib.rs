//! Trusted desktop host (blueprint section 08). The renderer gets these narrow
//! commands and nothing else: no filesystem, no SQL, no generic bridge.
//!
//! This host is a whole app by itself. Another edition adds to it through `Edition` and the few
//! public functions on `Host`; it never gets the database, the grants or the access dialog.

#[cfg(test)]
mod acceptance;
#[cfg(test)]
mod hardening;
#[cfg(test)]
mod phase10;
#[cfg(test)]
mod phase11;
#[cfg(test)]
mod phase12;
#[cfg(test)]
mod phase13;
mod assets;
mod broker;
pub mod changes;
mod compatible;
mod components;
mod db;
mod export;
pub mod inference;
mod packages;
mod recovery;
mod research_export;
mod schemas;

use db::NewRevision;
pub use db::{HostError, Result, Revision};
use rusqlite::Connection;
use std::collections::BTreeSet;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    ipc::{Invoke, Response},
    AppHandle, Emitter, Manager, State, Wry,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// What an edition of Matter brings to this host. The community edition brings nothing.
pub struct Edition {
    /// Commands `handler` answers. It's asked before the host, so don't reuse one of the host's names.
    pub commands: &'static [&'static str],
    pub handler: fn(Invoke<Wry>) -> bool,
}

impl Default for Edition {
    fn default() -> Self {
        Edition { commands: &[], handler: |_| false }
    }
}

pub struct Host {
    // One serialized writer, as section 14 asks.
    conn: Mutex<Connection>,
    assets: PathBuf,
    backups: PathBuf,
    handles: broker::Handles,
    running: broker::Running,
}

impl Host {
    fn db<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut conn = self.conn.lock().map_err(|_| HostError::Internal("database lock poisoned".into()))?;
        f(&mut conn)
    }

    /// Runs `work` until it's done or the page cancels `id`.
    pub async fn race<T>(&self, id: &str, work: impl Future<Output = Result<T>>) -> Result<T> {
        self.running.race(id, work).await
    }

    /// What a change would really do, worked out here and then undone. Nothing is saved.
    pub fn check_change(&self, change: &changes::Change) -> Result<changes::Report> {
        self.db(|c| changes::check(c, change, describe))
    }

    /// Saves the change `seal` names, whole. New access is asked for natively, in the host's own words,
    /// and everything is worked out again after the answer.
    pub fn apply_change(&self, app: &AppHandle, change: &changes::Change, seal: &str) -> Result<Revision> {
        let (report, name) = self.db(|c| {
            let name = db::list_apps(c)?.into_iter().find(|a| a.id == change.app_id).map_or("This app".to_owned(), |a| a.name);
            Ok((changes::recheck(c, change, seal, describe)?, name))
        })?;
        let approved = confirm_access(app, &name, report.pending, &report.access.iter().map(|l| format!("• {l}")).collect::<Vec<_>>())?;
        self.db(|c| after_commit(changes::apply(c, change, seal, &approved, describe), || changed_all(app)))
    }

    pub fn past_changes(&self, app_id: &str) -> Result<Vec<changes::Past>> {
        self.db(|c| changes::history(c, app_id))
    }
}

/// Tells the page a collection changed, after the change committed and only then. It names the
/// owning app and collection, never a record, so it's safe to send to every open session.
const CHANGED: &str = "matter:changed";

fn after_commit<T>(r: Result<T>, notice: impl FnOnce()) -> Result<T> {
    if r.is_ok() {
        notice();
    }
    r
}

fn changed(app: &AppHandle, owner: &str, collection: &str) {
    if let Err(e) = app.emit(CHANGED, serde_json::json!({ "owner": owner, "collection": collection })) {
        eprintln!("couldn't announce a change to {owner}/{collection}: {e}");
    }
}

fn changed_all(app: &AppHandle) {
    if let Err(e) = app.emit(CHANGED, serde_json::json!({ "all": true })) {
        eprintln!("couldn't announce a change: {e}");
    }
}

/// One line of the native "Allow access?" dialog. Only host-derived grants are described:
/// every block grant has a scope twin that says which package and which collection it covers.
fn describe(conn: &Connection, app_id: &str, grant: &str) -> Option<String> {
    let app_name = |app: &str| db::list_apps(conn).ok().and_then(|a| a.into_iter().find(|a| a.id == app)).map_or(app.to_owned(), |a| a.name);
    if let Some(rest) = grant.strip_prefix("@bind:") {
        let (local, target) = rest.split_once('=').unwrap_or((rest, ""));
        let (app, collection) = target.split_once('/').unwrap_or((target, ""));
        return Some(format!("• share \"{collection}\" from {} into this app as {local}", app_name(app)));
    }
    let rest = grant.strip_prefix("@scope:")?;
    let (who, target) = rest.split_once('=').unwrap_or((rest, ""));
    let (instance, capability) = who.split_once(':').unwrap_or((who, ""));
    let (package, resource) = target.split_once('>').unwrap_or((target, "-"));
    let (owner, collection) = resource.split_once('/').unwrap_or((resource, ""));
    let place = if owner == app_id { format!("\"{collection}\" in this app") } else { format!("\"{collection}\" from {}", app_name(owner)) };
    // Matter's own blocks in the app's own records: say it plainly. Anything installed, or reaching
    // into another app, is still named in full.
    let ours = packages::is_built_in(package) && !instance.contains('/');
    if ours && owner == app_id {
        match capability {
            "collection.read" => return Some(format!("• see what you keep in \"{collection}\"")),
            "collection.write" => return Some(format!("• add, change and delete what you keep in \"{collection}\"")),
            _ => {}
        }
    }
    let what = match capability {
        "collection.read" => format!("read records in {place} (read-only)"),
        "collection.write" => format!("add, change and delete records in {place}"),
        "asset.import" => "import files you pick".to_owned(),
        "asset.read" => "open files you pick here, or that this app's records point to".to_owned(),
        "file.pick" => format!("ask you to choose a file ({})", resource.replace(',', " or ")),
        "file.export" => "save text to a file, where you choose each time".to_owned(),
        "net.fetch" if resource == "-" => "reach no web address yet".to_owned(),
        "net.fetch" => format!("load from {} over the internet", resource.replace(',', ", ")),
        "state.persist" => "remember its own data between visits".to_owned(),
        "ai.generate" => "send text to your model provider when you press its button".to_owned(),
        other => other.to_owned(),
    };
    if ours && !capability.starts_with("collection.") {
        return Some(format!("• {what}"));
    }
    Some(format!("• {instance} ({package}): {what}"))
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
async fn packages_list(host: State<'_, Host>) -> Result<Vec<packages::Installed>> {
    host.db(|c| packages::list(c))
}

#[tauri::command]
async fn package_install(host: State<'_, Host>, manifest: serde_json::Value, digest: String) -> Result<packages::Installed> {
    host.db(|c| packages::install(c, &manifest, &digest, "catalogue"))
}

/// The host opens the picker and reads the file, so the renderer can't point it at arbitrary paths.
#[tauri::command]
async fn package_pick_file(app: AppHandle) -> Result<Option<serde_json::Value>> {
    let Some(file) = app.dialog().file().add_filter("Matter package", &["json"]).set_title("Install a block package").blocking_pick_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| HostError::Invalid(format!("unusable file: {e}")))?;
    if std::fs::metadata(&path)?.len() > packages::BUNDLE_BYTES {
        return Err(HostError::Invalid("a package file is at most 4 MB".into()));
    }
    serde_json::from_slice(&std::fs::read(&path)?).map(Some).map_err(|e| HostError::Invalid(format!("not JSON: {e}")))
}

/// Installs a file the person has looked over, all of it or nothing. No access comes with it.
#[tauri::command]
async fn bundle_install(host: State<'_, Host>, bundle: serde_json::Value, source: String) -> Result<Vec<packages::Installed>> {
    host.db(|c| packages::install_bundle(c, &bundle, if source == "file" { "file" } else { "made here" }))
}

/// Saves a bundle where the person chooses. False if they cancel.
#[tauri::command]
async fn bundle_export(app: AppHandle, bundle: serde_json::Value, name: String) -> Result<bool> {
    packages::unbundle(&bundle)?;
    let plain: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).take(120).collect();
    let Some(file) = app.dialog().file().add_filter("Matter package", &["json"]).set_file_name(format!("{plain}.json")).set_title("Export component").blocking_save_file() else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|e| HostError::Invalid(format!("unusable file: {e}")))?;
    let text = serde_json::to_string_pretty(&bundle).map_err(|e| HostError::Internal(e.to_string()))?;
    broker::write_text(&path, &text)?;
    Ok(true)
}

#[tauri::command]
async fn drafts_list(host: State<'_, Host>) -> Result<Vec<serde_json::Value>> {
    host.db(|c| components::drafts(c))
}

#[tauri::command]
async fn draft_save(host: State<'_, Host>, id: String, doc: serde_json::Value) -> Result<()> {
    host.db(|c| components::save_draft(c, &id, &doc))
}

#[tauri::command]
async fn draft_delete(host: State<'_, Host>, id: String) -> Result<()> {
    host.db(|c| components::delete_draft(c, &id))
}

#[tauri::command]
async fn app_draft_get(host: State<'_, Host>, app_id: String) -> Result<Option<serde_json::Value>> {
    host.db(|c| components::app_draft(c, &app_id))
}

#[tauri::command]
async fn app_draft_save(host: State<'_, Host>, app_id: String, base_id: String, steps: serde_json::Value) -> Result<()> {
    host.db(|c| components::save_app_draft(c, &app_id, &base_id, &steps))
}

#[tauri::command]
async fn app_draft_delete(host: State<'_, Host>, app_id: String) -> Result<()> {
    host.db(|c| components::delete_app_draft(c, &app_id))
}

/// A block asking for something outside its app's collections. `admit` checks it against the
/// host's own graph and grants; only then does any dialog open or anything leave this computer.
#[tauri::command]
async fn capability_request(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    instance: String,
    package: String,
    operation: String,
    args: serde_json::Value,
    request_id: String,
) -> Result<serde_json::Value> {
    let ask = broker::Ask { app: app_id, instance, package, operation, args };
    let config = host.db(|c| broker::admit(c, &ask))?;
    let args = &ask.args;
    match ask.operation.as_str() {
        "state.get" => host.db(|c| components::state_get(c, &ask.app, &ask.instance, &ask.package, args["key"].as_str().unwrap_or(""))),
        "state.set" => host.db(|c| components::state_set(c, &ask.app, &ask.instance, &ask.package, args["key"].as_str().unwrap_or(""), &args["value"])).map(|_| serde_json::Value::Null),
        "file.pick" => {
            let mut dialog = app.dialog().file().set_title("Choose a file for this app");
            for (name, extensions) in broker::kinds(&config) {
                dialog = dialog.add_filter(name, extensions);
            }
            let Some(file) = dialog.blocking_pick_file() else { return Ok(serde_json::Value::Null) };
            let path = file.into_path().map_err(|e| HostError::Invalid(format!("unusable file: {e}")))?;
            host.handles.add(&ask.app, &path, &config)
        }
        "file.export" => {
            let (name, text) = broker::export_args(args)?;
            let Some(file) = app.dialog().file().set_file_name(name).set_title("Save from this app").blocking_save_file() else { return Ok(serde_json::Value::Null) };
            let path = file.into_path().map_err(|e| HostError::Invalid(format!("unusable file: {e}")))?;
            broker::write_text(&path, text)?;
            Ok(serde_json::json!({ "name": path.file_name().map(|n| n.to_string_lossy()) }))
        }
        "net.fetch" => host.running.race(&request_id, broker::fetch(&config, args)).await,
        "ai.generate" => host.running.race(&request_id, inference::generate(args)).await,
        // admit refuses anything it doesn't know; this is for an operation added there and not here.
        other => Err(HostError::Internal(format!("{other} has no handler"))),
    }
}

#[tauri::command]
async fn capability_cancel(host: State<'_, Host>, request_id: String) -> Result<()> {
    host.running.cancel(&request_id)
}

/// Forgets the files picked in an app. The page calls it when the app closes.
#[tauri::command]
async fn files_release(host: State<'_, Host>, app_id: String) -> Result<()> {
    host.handles.release(&app_id)
}

#[tauri::command]
async fn package_uninstall(host: State<'_, Host>, key: String) -> Result<()> {
    host.db(|c| packages::uninstall(c, &key))
}

#[tauri::command]
async fn grants_list(host: State<'_, Host>, app_id: String) -> Result<Vec<String>> {
    host.db(|c| Ok(db::grants(c, &app_id)?.into_iter().collect()))
}

/// Asks natively for whatever `revision` needs and its app doesn't hold, in a dialog the page can't
/// draw over or answer. Returns what the person said yes to.
fn ask_access(app: &AppHandle, host: &Host, revision: &NewRevision, grants: &[String], name: Option<&str>) -> Result<BTreeSet<String>> {
    let (pending, lines, name) = host.db(|c| {
        let flat = components::flatten(c, &revision.graph)?;
        let pending = db::pending_grants(c, &revision.app_id, &db::grants_needed(&flat.graph, grants)?)?;
        let lines: BTreeSet<String> = pending.iter().filter_map(|g| describe(c, &revision.app_id, g)).collect();
        let saved = db::list_apps(c)?.into_iter().find(|a| a.id == revision.app_id).map(|a| a.name);
        Ok((pending, lines.into_iter().collect::<Vec<_>>(), saved.or(name.map(str::to_owned)).unwrap_or("This app".to_owned())))
    })?;
    confirm_access(app, &name, pending, &lines)
}

fn confirm_access(app: &AppHandle, name: &str, pending: Vec<String>, lines: &[String]) -> Result<BTreeSet<String>> {
    if pending.is_empty() {
        return Ok(BTreeSet::new());
    }
    let yes = app
        .dialog()
        .message(format!("{name} wants to:\n\n{}", lines.join("\n")))
        .title("Allow access?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Don't allow".into()))
        .blocking_show();
    if !yes {
        return Err(HostError::GrantDenied(pending.join(", ")));
    }
    Ok(pending.into_iter().collect())
}

/// Makes an app with its data models, name and lists in one go, or leaves nothing behind.
#[tauri::command]
async fn app_create(app: AppHandle, host: State<'_, Host>, new: db::NewApp) -> Result<db::Revision> {
    let approved = ask_access(&app, &host, &new.revision, &new.grants, new.name.as_deref())?;
    host.db(|c| after_commit(db::create_app(c, &new, &approved), || changed_all(&app)))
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
    let approved = ask_access(&app, &host, &revision, &grants, None)?;
    host.db(|c| db::commit_revision(c, &revision, expected_head_id.as_deref(), &grants, &approved))
}

/// A block's door to one collection: its scoped grant, its configured collection, the binding
/// behind that name, and (for installed packages that say so) the schema family it expects there.
/// Returns where the collection lives and that family, which a first write must also respect.
fn scoped(c: &Connection, app_id: &str, instance: &str, capability: &str, collection: &str) -> Result<(String, String, Option<String>)> {
    db::authorize(c, app_id, instance, capability, Some(collection))?;
    let (owner, name) = db::resolve_collection(c, app_id, collection)?;
    let head = db::head(c, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;
    let family = packages::collection_requirements(c, &head.graph)?.into_iter().find(|r| r.instance == instance && r.collection == collection).map(|r| r.family);
    if let (Some(family), Ok(pinned)) = (&family, db::pinned_schema(c, &owner, &name)) {
        if schemas::family(&pinned) != *family {
            return Err(HostError::Invalid(format!("this block works with {family} data, but {collection} holds {pinned}; point it at a {family} collection")));
        }
    }
    Ok((owner, name, family))
}

/// The schema a block's first write may create a collection with: the package's family wins,
/// and a block naming another one is refused rather than starting the wrong kind of collection.
fn first_write_schema(schema: Option<String>, family: Option<String>) -> Result<Option<String>> {
    match (schema, family) {
        (Some(s), Some(f)) if schemas::family(&s) != f => Err(HostError::Invalid(format!("this block's package expects {f} data, not {s}"))),
        (s, f) => Ok(s.or(f)),
    }
}

#[tauri::command]
async fn records_list(host: State<'_, Host>, app_id: String, instance_id: String, collection_id: String) -> Result<Vec<db::Record>> {
    host.db(|c| {
        let (owner, name, _) = scoped(c, &app_id, &instance_id, "collection.read", &collection_id)?;
        db::list_records(c, &owner, &name)
    })
}

/// A block's read, with where the records live and the exact schema they're pinned to, so the
/// runtime can check every record it passes on.
#[derive(serde::Serialize)]
struct Dataset {
    collection: serde_json::Value,
    records: Vec<db::Record>,
    total: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<std::collections::BTreeMap<String, db::Summary>>,
}

#[tauri::command]
async fn records_query(host: State<'_, Host>, app_id: String, instance_id: String, collection_id: String, query: db::Query) -> Result<Dataset> {
    host.db(|c| scoped_query(c, &app_id, &instance_id, &collection_id, &query))
}

fn scoped_query(c: &Connection, app_id: &str, instance: &str, collection: &str, query: &db::Query) -> Result<Dataset> {
    let (owner, name, _) = scoped(c, app_id, instance, "collection.read", collection)?;
    // Checked after the grant, so only a block that may read it learns it doesn't exist yet.
    let schema = db::pinned_schema(c, &owner, &name).map_err(|e| match e {
        HostError::NotFound(_) => HostError::Uninitialized(format!("{collection} has no records yet; it's created by its first write")),
        e => e,
    })?;
    let page = db::query_records(c, &owner, &name, query)?;
    let offset = query.offset.filter(|o| *o > 0);
    Ok(Dataset { collection: serde_json::json!({ "owner": owner, "id": name, "schema": schema }), records: page.records, total: page.total, offset, summary: page.summary })
}

#[tauri::command]
async fn record_create(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    schema: Option<String>,
    values: serde_json::Value,
) -> Result<db::Record> {
    let rec = host.db(|c| block_create(c, &app_id, &instance_id, &collection_id, schema, &values))?;
    let (owner, name) = host.db(|c| db::resolve_collection(c, &app_id, &collection_id))?;
    changed(&app, &owner, &name);
    Ok(rec)
}

/// A block's write of a new record, all checks included. Split out so tests drive the same path.
fn block_create(c: &mut Connection, app_id: &str, instance: &str, collection: &str, schema: Option<String>, values: &serde_json::Value) -> Result<db::Record> {
    let (owner, name, family) = scoped(c, app_id, instance, "collection.write", collection)?;
    let schema = first_write_schema(schema, family)?;
    db::insert_record(c, app_id, &owner, &name, schema.as_deref(), values)
}

#[tauri::command]
async fn record_update(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    id: String,
    values: serde_json::Value,
    version: i64,
) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        after_commit(block_update(c, &app_id, &instance_id, &collection_id, &id, &values, version), || changed(&app, &owner, &name))
    })
}

/// A block's change to a record, all checks included. Split out so tests drive the same path.
fn block_update(c: &Connection, app_id: &str, instance: &str, collection: &str, id: &str, values: &serde_json::Value, version: i64) -> Result<db::Record> {
    let (owner, name, _) = scoped(c, app_id, instance, "collection.write", collection)?;
    db::update_record(c, app_id, &owner, &name, id, values, version)
}

#[tauri::command]
async fn record_delete(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    instance_id: String,
    collection_id: String,
    id: String,
    version: i64,
) -> Result<()> {
    host.db(|c| {
        let (owner, name, _) = scoped(c, &app_id, &instance_id, "collection.write", &collection_id)?;
        after_commit(db::delete_record(c, &owner, &name, &id, version), || changed(&app, &owner, &name))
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
async fn collection_create(app: AppHandle, host: State<'_, Host>, app_id: String, id: String, name: String, schema: String) -> Result<db::Collection> {
    host.db(|c| after_commit(db::create_collection(c, &app_id, &id, &name, &schema), || changed(&app, &app_id, &id)))
}

#[tauri::command]
async fn collection_rename(host: State<'_, Host>, app_id: String, id: String, name: String) -> Result<()> {
    host.db(|c| db::rename_collection(c, &app_id, &id, &name))
}

fn entries(n: i64) -> String {
    if n == 1 { "its 1 entry".into() } else { format!("its {n} entries") }
}

/// Asks natively and backs up first, like deleting an app.
#[tauri::command]
async fn collection_delete(app: AppHandle, host: State<'_, Host>, app_id: String, id: String) -> Result<bool> {
    let col = host.db(|c| db::get_collection(c, &app_id, &id))?;
    let yes = app
        .dialog()
        .message(format!("Delete \"{}\" and {}? Matter makes a backup first.", col.name, entries(col.records)))
        .title("Delete this list?")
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
    changed(&app, &app_id, &id);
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
async fn data_create(app: AppHandle, host: State<'_, Host>, app_id: String, collection_id: String, values: serde_json::Value) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        after_commit(db::insert_record(c, &app_id, &owner, &name, None, &values), || changed(&app, &owner, &name))
    })
}

#[tauri::command]
async fn data_update(app: AppHandle, host: State<'_, Host>, app_id: String, collection_id: String, id: String, values: serde_json::Value, version: i64) -> Result<db::Record> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        after_commit(db::update_record(c, &app_id, &owner, &name, &id, &values, version), || changed(&app, &owner, &name))
    })
}

#[tauri::command]
async fn data_delete(app: AppHandle, host: State<'_, Host>, app_id: String, collection_id: String, id: String, version: i64) -> Result<()> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        after_commit(db::delete_record(c, &owner, &name, &id, version), || changed(&app, &owner, &name))
    })
}

#[tauri::command]
async fn migration_preview(host: State<'_, Host>, app_id: String, collection_id: String, target: String) -> Result<db::MigrationPreview> {
    host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        db::preview_migration(c, &app_id, &owner, &name, &target)
    })
}

/// Rewrites records, so it asks natively and backs up first; `expected_from` is the preview's pin.
#[tauri::command]
async fn migration_apply(
    app: AppHandle,
    host: State<'_, Host>,
    app_id: String,
    collection_id: String,
    target: String,
    expected_from: String,
    expected_fingerprint: Option<String>,
) -> Result<Option<db::MigrationPreview>> {
    let (preview, name) = host.db(|c| {
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        Ok((db::preview_migration(c, &app_id, &owner, &name, &target)?, db::get_collection(c, &app_id, &collection_id)?.name))
    })?;
    if preview.from != expected_from {
        return Err(HostError::VersionConflict(format!("{collection_id} now uses {}, not {expected_from}; preview again", preview.from)));
    }
    // The person approved what they previewed: another collection or other records is another approval.
    if expected_fingerprint.is_some_and(|f| f != preview.fingerprint) {
        return Err(HostError::VersionConflict(format!("{collection_id} or its records changed since your preview; preview again")));
    }
    let yes = app
        .dialog()
        .message(format!(
            "Change the details kept in \"{name}\"? Matter keeps {} and makes a backup first.{}\n\nThis moves the list to version {}.",
            entries(preview.compatible as i64),
            if preview.changes.is_empty() { String::new() } else { format!(" It also {}.", preview.changes.join(", ")) },
            target.rsplit('@').next().unwrap_or(&target)
        ))
        .title("Change this list?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Change it".into(), "Cancel".into()))
        .blocking_show();
    if !yes {
        return Ok(None);
    }
    let dest = host.backups.join(format!("{}-before-migrate", unix_now()?));
    host.db(|c| {
        assets::backup(c, &host.assets, &dest)?;
        // Checked against what the dialog showed: anything that moved while it was open stops this.
        let (owner, name) = db::resolve_collection(c, &app_id, &collection_id)?;
        after_commit(db::migrate_collection(c, &app_id, &owner, &name, &target, &preview), || changed(&app, &owner, &name))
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
    let (owner, name, _) = host.db(|c| {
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
    host.db(|c| after_commit(assets::import_sources(c, &host.assets, &owner, &name, &paths), || changed(&app, &owner, &name)))
}

#[tauri::command]
async fn asset_read(host: State<'_, Host>, app_id: String, instance_id: String, asset_id: String) -> Result<Response> {
    let bytes = host.db(|c| {
        db::authorize(c, &app_id, &instance_id, "asset.read", None)?;
        if broker::Handles::is_handle(&asset_id) {
            return host.handles.read(&app_id, &asset_id);
        }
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
    host.handles.release(&app_id)?;
    changed_all(&app);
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
    host.db(|c| after_commit(recovery::restore(c, &host.assets, &host.backups, &name, unix_now()?), || changed_all(&app))).map(Some)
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

#[tauri::command]
async fn model_status() -> Result<inference::Status> {
    inference::status()
}

/// A new address is put to the person natively, so the page can't point a key somewhere by itself.
#[tauri::command]
async fn model_connect(app: AppHandle, ask: inference::Connect) -> Result<inference::Status> {
    inference::connect(&ask, |address| {
        app.dialog()
            .message(format!("Matter will send your key, and whatever you ask the model, to:\n\n{address}\n\nOnly allow an address you trust."))
            .title("Use this model server?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Use it".into(), "Cancel".into()))
            .blocking_show()
    })
}

/// Asks the saved model one small question. The page calls it only from its Test button; it can be cancelled.
#[tauri::command]
async fn model_test(host: State<'_, Host>, request_id: String) -> Result<inference::Status> {
    host.running.race(&request_id, inference::test()).await
}

#[tauri::command]
async fn model_forget() -> Result<()> {
    inference::forget()
}

pub fn run(context: tauri::Context<Wry>, edition: Edition) {
    let Edition { commands, handler } = edition;
    inference::SERVICE.get_or_init(|| context.config().identifier.clone());
    let own: fn(Invoke<Wry>) -> bool = tauri::generate_handler![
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
        package_pick_file,
        bundle_install,
        bundle_export,
        drafts_list,
        draft_save,
        draft_delete,
        app_draft_get,
        app_draft_save,
        app_draft_delete,
        capability_request,
        capability_cancel,
        files_release,
        app_create,
        package_uninstall,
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
        model_status,
        model_test,
        model_connect,
        model_forget,
    ];
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let data = app.path().app_data_dir()?;
            let assets = data.join("assets");
            let backups = data.join("backups");
            std::fs::create_dir_all(&assets)?;
            std::fs::create_dir_all(&backups)?;
            let conn = db::open(&data.join("matter.sqlite"))?;
            app.manage(Host { conn: Mutex::new(conn), assets, backups, handles: Default::default(), running: Default::default() });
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
        .invoke_handler(move |invoke| if commands.contains(&invoke.message.command()) { handler(invoke) } else { own(invoke) })
        .run(context)
        .expect("error while running Matter");
}

#[cfg(test)]
mod privacy {
    use serde_json::Value;

    // The renderer holds record text and PDFs; if it could reach the network, a bug or a
    // malicious PDF could send them out. Only the host talks to the internet: to the model provider,
    // and to the addresses a person allowed a block to load from.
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
        // Dragging only moves the window; with the title bar hidden there's no other way to.
        assert_eq!(cap["permissions"], serde_json::json!(["core:default", "core:window:allow-start-dragging"]));
    }

    #[test]
    fn the_access_dialog_is_plain_for_our_blocks_and_exact_for_everything_else() {
        let c = crate::db::tests::mem();
        let line = |g: &str| crate::describe(&c, "a", g).unwrap();
        assert_eq!(line("@scope:list:collection.read=matter.collection-query@1.1.0>a/stories"), "• see what you keep in \"stories\"");
        let installed = line("@scope:list:collection.read=acme.peek@1.0.0>a/stories");
        assert!(installed.contains("list (acme.peek@1.0.0)"), "{installed}");
        let posing = line("@scope:list:collection.write=matter.peek@1.0.0>a/stories");
        assert!(posing.contains("matter.peek@1.0.0"), "{posing}");
        let elsewhere = line("@scope:list:collection.write=matter.update-record@1.1.0>b/stories");
        assert!(elsewhere.contains("matter.update-record@1.1.0") && elsewhere.contains("from b"), "{elsewhere}");
        assert_eq!(line("@scope:load:net.fetch=matter.fetch@1.0.0>https://a.example,https://b.example"), "• load from https://a.example, https://b.example over the internet");
        // A block of ours inside someone else's component is theirs to answer for, so it's named.
        let inside = line("@scope:feed/load:net.fetch=matter.fetch@1.0.0>https://a.example");
        assert!(inside.contains("feed/load") && inside.contains("https://a.example"), "{inside}");
    }
}
