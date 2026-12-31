//! Local store (blueprint section 14). One SQLite file per profile, one writer.
//! Everything here takes a plain Connection so it runs in tests without a window.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::Path;

// v1 has one workspace per profile; every query still scopes by it so adding more is a data change.
pub const WORKSPACE: &str = "default";
const MAX_RECORD_BYTES: usize = 256 * 1024;
pub const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

#[derive(Debug, thiserror::Error)]
pub enum HostError {
    #[error("{0}")]
    RevisionConflict(String),
    #[error("{0}")]
    GrantMissing(String),
    #[error("not allowed: {0}")]
    GrantDenied(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    VersionConflict(String),
    #[error("{0}")]
    AssetRejected(String),
    #[error("{0}")]
    Internal(String),
    #[error("storage: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("file: {0}")]
    Io(#[from] std::io::Error),
}

impl HostError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::RevisionConflict(_) => "REVISION_CONFLICT",
            Self::GrantMissing(_) => "GRANT_MISSING",
            Self::GrantDenied(_) => "GRANT_DENIED",
            Self::NotFound(_) => "NOT_FOUND",
            Self::Invalid(_) => "INVALID",
            Self::VersionConflict(_) => "VERSION_CONFLICT",
            Self::AssetRejected(_) => "ASSET_REJECTED",
            Self::Internal(_) => "INTERNAL",
            Self::Storage(_) => "STORAGE",
            Self::Io(_) => "IO",
        }
    }
}

// The renderer gets `{ code, message }` so it can branch on code, never on wording.
impl Serialize for HostError {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("HostError", 2)?;
        st.serialize_field("code", self.code())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

pub type Result<T> = std::result::Result<T, HostError>;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  head_revision_id TEXT
);
CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  parent_id TEXT REFERENCES revisions(id),
  number INTEGER NOT NULL,
  graph_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  author TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (app_id, number)
);
CREATE TABLE IF NOT EXISTS grants (
  app_id TEXT NOT NULL REFERENCES apps(id),
  grant_key TEXT NOT NULL,
  PRIMARY KEY (app_id, grant_key)
);
CREATE TABLE IF NOT EXISTS collections (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  app_id TEXT NOT NULL,
  id TEXT NOT NULL,
  schema_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, app_id, id)
);
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  values_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (workspace_id, app_id, collection_id) REFERENCES collections(workspace_id, app_id, id)
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, sha256)
);
"#;

pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    migrate(&conn)?;
    Ok(conn)
}

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(crate::packages::SCHEMA)?;
    own_collections_by_app(conn)?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS records_by_collection ON records(workspace_id, app_id, collection_id, created_at);
         PRAGMA user_version = 2;",
    )?;
    conn.execute(
        &format!("INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?1, 'Personal', {NOW})"),
        [WORKSPACE],
    )?;
    Ok(())
}

/// v1 keyed collections by name alone, so two apps using "notes" would have shared one.
/// v2 gives every collection an owning app. v1 only ever had one app, so its data goes to
/// the oldest app; if there were none, there were no records either.
fn own_collections_by_app(conn: &Connection) -> Result<()> {
    let has_owner: bool = conn
        .prepare("SELECT 1 FROM pragma_table_info('collections') WHERE name = 'app_id'")?
        .exists([])?;
    if has_owner {
        return Ok(());
    }
    conn.execute_batch(
        "PRAGMA foreign_keys = OFF;
         BEGIN;
         CREATE TABLE collections_v2 (
           workspace_id TEXT NOT NULL REFERENCES workspaces(id),
           app_id TEXT NOT NULL,
           id TEXT NOT NULL,
           schema_id TEXT NOT NULL,
           PRIMARY KEY (workspace_id, app_id, id)
         );
         CREATE TABLE records_v2 (
           id TEXT PRIMARY KEY,
           workspace_id TEXT NOT NULL,
           app_id TEXT NOT NULL,
           collection_id TEXT NOT NULL,
           values_json TEXT NOT NULL,
           version INTEGER NOT NULL,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           FOREIGN KEY (workspace_id, app_id, collection_id) REFERENCES collections_v2(workspace_id, app_id, id)
         );
         INSERT INTO collections_v2
           SELECT c.workspace_id, COALESCE((SELECT a.id FROM apps a WHERE a.workspace_id = c.workspace_id ORDER BY a.rowid LIMIT 1), ''), c.id, c.schema_id
           FROM collections c;
         INSERT INTO records_v2
           SELECT r.id, r.workspace_id, c.app_id, r.collection_id, r.values_json, r.version, r.created_at, r.updated_at
           FROM records r JOIN collections_v2 c ON c.workspace_id = r.workspace_id AND c.id = r.collection_id;
         DROP INDEX IF EXISTS records_by_collection;
         DROP TABLE records;
         DROP TABLE collections;
         ALTER TABLE collections_v2 RENAME TO collections;
         ALTER TABLE records_v2 RENAME TO records;
         COMMIT;
         PRAGMA foreign_keys = ON;",
    )?;
    Ok(())
}

// ---------- canonical digest (same idea as protocol/src/digest.ts) ----------

fn canonical(v: &Value, out: &mut String) {
    match v {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (i, k) in keys.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(k.clone()).to_string());
                out.push(':');
                canonical(&map[k], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                canonical(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&other.to_string()),
    }
}

pub fn digest(v: &Value) -> String {
    let mut s = String::new();
    canonical(v, &mut s);
    format!("sha256:{:x}", Sha256::digest(s.as_bytes()))
}

// ---------- apps, revisions, grants ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub id: String,
    pub app_id: String,
    pub parent_id: Option<String>,
    pub graph: Value,
    pub digest: String,
    pub author: String,
    pub reason: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewRevision {
    pub id: String,
    pub app_id: String,
    pub parent_id: Option<String>,
    pub graph: Value,
    pub author: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSummary {
    pub id: String,
    pub name: String,
    pub head_revision_id: Option<String>,
    pub revision: Option<i64>,
    pub updated_at: Option<String>,
}

const REVISION_COLS: &str = "id, app_id, parent_id, graph_json, digest, author, reason, created_at";

fn row_to_revision(row: &rusqlite::Row) -> rusqlite::Result<(Revision, String)> {
    let graph_json: String = row.get(3)?;
    Ok((
        Revision {
            id: row.get(0)?,
            app_id: row.get(1)?,
            parent_id: row.get(2)?,
            graph: Value::Null,
            digest: row.get(4)?,
            author: row.get(5)?,
            reason: row.get(6)?,
            created_at: row.get(7)?,
        },
        graph_json,
    ))
}

fn parse_revision((mut rev, json): (Revision, String)) -> Result<Revision> {
    rev.graph = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored graph is corrupt: {e}")))?;
    Ok(rev)
}

pub fn list_apps(conn: &Connection) -> Result<Vec<AppSummary>> {
    let mut stmt = conn.prepare(
        "SELECT a.id, a.name, a.head_revision_id, r.number, r.created_at
         FROM apps a LEFT JOIN revisions r ON r.id = a.head_revision_id
         WHERE a.workspace_id = ?1 ORDER BY a.name COLLATE NOCASE, a.id",
    )?;
    let apps = stmt
        .query_map([WORKSPACE], |r| {
            Ok(AppSummary { id: r.get(0)?, name: r.get(1)?, head_revision_id: r.get(2)?, revision: r.get(3)?, updated_at: r.get(4)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(apps)
}

pub fn get_revision(conn: &Connection, id: &str) -> Result<Option<Revision>> {
    conn.query_row(&format!("SELECT {REVISION_COLS} FROM revisions WHERE id = ?1"), [id], row_to_revision)
        .optional()?
        .map(parse_revision)
        .transpose()
}

pub fn head(conn: &Connection, app_id: &str) -> Result<Option<Revision>> {
    let head_id: Option<String> = conn
        .query_row("SELECT head_revision_id FROM apps WHERE id = ?1 AND workspace_id = ?2", [app_id, WORKSPACE], |r| r.get(0))
        .optional()?
        .flatten();
    match head_id {
        Some(id) => get_revision(conn, &id),
        None => Ok(None),
    }
}

pub fn grants(conn: &Connection, app_id: &str) -> Result<BTreeSet<String>> {
    let mut stmt = conn.prepare("SELECT grant_key FROM grants WHERE app_id = ?1")?;
    let set = stmt.query_map([app_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(set)
}

/// Grants in `wanted` that the app doesn't hold yet: these need the user's yes.
pub fn pending_grants(conn: &Connection, app_id: &str, wanted: &[String]) -> Result<Vec<String>> {
    let held = grants(conn, app_id)?;
    Ok(wanted.iter().filter(|g| !held.contains(*g)).cloned().collect())
}

/// Compare-and-set commit of a new head revision plus its full grant set.
/// `approved` must cover every grant the app doesn't already hold.
pub fn commit_revision(
    conn: &mut Connection,
    rev: &NewRevision,
    expected_head: Option<&str>,
    wanted: &[String],
    approved: &BTreeSet<String>,
) -> Result<Revision> {
    // Agents propose; only a user-driven flow (or first-run setup) commits.
    if !matches!(rev.author.as_str(), "user" | "system") {
        return Err(HostError::Invalid(format!("author {:?} cannot commit revisions", rev.author)));
    }
    if rev.parent_id.as_deref() != expected_head {
        return Err(HostError::Invalid("parentId must equal the expected head".into()));
    }
    if rev.graph.get("appId").and_then(Value::as_str) != Some(rev.app_id.as_str()) {
        return Err(HostError::Invalid("graph.appId does not match appId".into()));
    }
    let number = rev
        .graph
        .get("revision")
        .and_then(Value::as_i64)
        .ok_or_else(|| HostError::Invalid("graph.revision must be an integer".into()))?;
    let instances = rev
        .graph
        .get("instances")
        .and_then(Value::as_object)
        .ok_or_else(|| HostError::Invalid("graph.instances must be an object".into()))?;
    for g in wanted {
        let instance = g.split_once(':').map(|(i, _)| i).unwrap_or("");
        if !instances.contains_key(instance) {
            return Err(HostError::Invalid(format!("grant {g} names no instance in this graph")));
        }
    }
    for (local, target) in bindings(&rev.graph)? {
        if target.app == rev.app_id {
            return Err(HostError::Invalid(format!("binding {local} points at its own app; use the collection name directly")));
        }
        if !app_exists(conn, &target.app)? {
            return Err(HostError::Invalid(format!("binding {local} points at {}, which doesn't exist", target.app)));
        }
        // Binding over a collection this app already owns would hide those records, not merge them.
        if collection_schema(conn, &rev.app_id, &local)?.is_some() {
            return Err(HostError::Invalid(format!("this app already has its own {local}; bind under another name")));
        }
    }

    let tx = conn.transaction()?;
    let current: Option<Option<String>> = tx
        .query_row("SELECT head_revision_id FROM apps WHERE id = ?1 AND workspace_id = ?2", [&rev.app_id, WORKSPACE], |r| r.get(0))
        .optional()?;
    let current_head = current.clone().flatten();
    if current_head.as_deref() != expected_head {
        return Err(HostError::RevisionConflict(format!(
            "head of {} is {:?}, not {:?}",
            rev.app_id, current_head, expected_head
        )));
    }
    let head_number: i64 = match &current_head {
        Some(id) => tx.query_row("SELECT number FROM revisions WHERE id = ?1", [id], |r| r.get(0))?,
        None => 0,
    };
    if number != head_number + 1 {
        return Err(HostError::Invalid(format!("revision must be {}, got {number}", head_number + 1)));
    }

    let held = {
        let mut stmt = tx.prepare("SELECT grant_key FROM grants WHERE app_id = ?1")?;
        let set: BTreeSet<String> = stmt.query_map([&rev.app_id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        set
    };
    if let Some(g) = wanted.iter().find(|g| !held.contains(*g) && !approved.contains(*g)) {
        return Err(HostError::GrantMissing(format!("{g} was not approved")));
    }

    if current.is_none() {
        tx.execute("INSERT INTO apps (id, workspace_id, name) VALUES (?1, ?2, ?1)", [&rev.app_id, WORKSPACE])?;
    }
    let graph_json = rev.graph.to_string();
    let digest = digest(&rev.graph);
    tx.execute(
        &format!(
            "INSERT INTO revisions (id, app_id, parent_id, number, graph_json, digest, author, reason, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, {NOW})"
        ),
        params![rev.id, rev.app_id, rev.parent_id, number, graph_json, digest, rev.author, rev.reason],
    )?;
    tx.execute("UPDATE apps SET head_revision_id = ?1 WHERE id = ?2", [&rev.id, &rev.app_id])?;
    tx.execute("DELETE FROM grants WHERE app_id = ?1", [&rev.app_id])?;
    for g in wanted {
        tx.execute("INSERT OR IGNORE INTO grants (app_id, grant_key) VALUES (?1, ?2)", [&rev.app_id, g])?;
    }
    tx.commit()?;
    get_revision(conn, &rev.id)?.ok_or_else(|| HostError::Internal("revision vanished after commit".into()))
}

pub struct Binding {
    pub app: String,
    pub collection: String,
}

/// `graph.bindings` maps a collection name used inside this app to another app's collection.
/// That is the only way two apps see the same records; same-named collections never meet.
pub fn bindings(graph: &Value) -> Result<Vec<(String, Binding)>> {
    let Some(map) = graph.get("bindings") else { return Ok(vec![]) };
    let map = map.as_object().ok_or_else(|| HostError::Invalid("graph.bindings must be an object".into()))?;
    map.iter()
        .map(|(local, b)| {
            let field = |f: &str| b.get(f).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned);
            match (field("app"), field("collection")) {
                (Some(app), Some(collection)) => Ok((local.clone(), Binding { app, collection })),
                _ => Err(HostError::Invalid(format!("binding {local} needs an app and a collection"))),
            }
        })
        .collect()
}

fn app_exists(conn: &Connection, app_id: &str) -> Result<bool> {
    Ok(conn.prepare("SELECT 1 FROM apps WHERE id = ?1 AND workspace_id = ?2")?.exists([app_id, WORKSPACE])?)
}

/// Where a collection name used by `app_id` actually lives: (owning app, collection).
/// Bindings are one hop: they name the target app's own collection, never its bindings.
pub fn resolve_collection(conn: &Connection, app_id: &str, collection: &str) -> Result<(String, String)> {
    let head = head(conn, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;
    match bindings(&head.graph)?.into_iter().find(|(local, _)| local == collection) {
        Some((_, b)) if app_exists(conn, &b.app)? => Ok((b.app, b.collection)),
        Some((_, b)) => Err(HostError::NotFound(format!("{collection} is bound to {}, which no longer exists", b.app))),
        None => Ok((app_id.to_owned(), collection.to_owned())),
    }
}

pub fn rename_app(conn: &Connection, app_id: &str, name: &str) -> Result<()> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(HostError::Invalid("a name needs 1 to 80 characters".into()));
    }
    if conn.execute("UPDATE apps SET name = ?1 WHERE id = ?2 AND workspace_id = ?3", [name, app_id, WORKSPACE])? == 0 {
        return Err(HostError::NotFound(format!("no app {app_id}")));
    }
    Ok(())
}

/// Removes an app with its history, grants and the collections it owns. Refused while another
/// app binds to its collections, since that app would silently lose its data.
pub fn delete_app(conn: &mut Connection, app_id: &str) -> Result<()> {
    if !app_exists(conn, app_id)? {
        return Err(HostError::NotFound(format!("no app {app_id}")));
    }
    for other in list_apps(conn)?.into_iter().filter(|a| a.id != app_id) {
        let Some(h) = head(conn, &other.id)? else { continue };
        if bindings(&h.graph)?.iter().any(|(_, b)| b.app == app_id) {
            return Err(HostError::Invalid(format!("{} uses this app's data; remove that binding first", other.name)));
        }
    }
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM records WHERE workspace_id = ?1 AND app_id = ?2", [WORKSPACE, app_id])?;
    tx.execute("DELETE FROM collections WHERE workspace_id = ?1 AND app_id = ?2", [WORKSPACE, app_id])?;
    tx.execute("DELETE FROM grants WHERE app_id = ?1", [app_id])?;
    tx.execute("UPDATE apps SET head_revision_id = NULL WHERE id = ?1", [app_id])?;
    tx.execute("DELETE FROM revisions WHERE app_id = ?1", [app_id])?;
    tx.execute("DELETE FROM apps WHERE id = ?1", [app_id])?;
    tx.commit()?;
    Ok(())
}

/// The host-side bouncer: an instance may act only with a grant it holds, on the
/// collection its config binds it to.
pub fn authorize(conn: &Connection, app_id: &str, instance: &str, capability: &str, collection: Option<&str>) -> Result<()> {
    let head = head(conn, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;
    let inst = head
        .graph
        .get("instances")
        .and_then(|i| i.get(instance))
        .ok_or_else(|| HostError::GrantMissing(format!("{instance} is not part of {app_id}")))?;
    let key = format!("{instance}:{capability}");
    let held: bool = conn
        .query_row("SELECT 1 FROM grants WHERE app_id = ?1 AND grant_key = ?2", [app_id, &key], |_| Ok(true))
        .optional()?
        .is_some();
    if !held {
        return Err(HostError::GrantMissing(format!("{key} has not been granted")));
    }
    if let Some(c) = collection {
        let bound = inst.get("config").and_then(|c| c.get("collectionId")).and_then(Value::as_str);
        if bound != Some(c) {
            return Err(HostError::GrantMissing(format!("{instance} is not bound to collection {c}")));
        }
    }
    Ok(())
}

// ---------- records ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub collection_id: String,
    pub values: Value,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
}

fn str_field<'a>(v: &'a Value, field: &str) -> Option<&'a str> {
    v.get(field).and_then(Value::as_str)
}

/// Boundary check for the curated v1 schemas (blueprint section 15). Unknown schemas are refused.
pub fn validate_values(schema: &str, v: &Value) -> Result<()> {
    let bad = |why: &str| Err(HostError::Invalid(format!("{schema}: {why}")));
    if !v.is_object() {
        return bad("values must be an object");
    }
    if v.to_string().len() > MAX_RECORD_BYTES {
        return bad("record is too large");
    }
    let optional_str = |f: &str| v.get(f).map_or(true, |x| x.is_string() || x.is_null());
    match schema {
        "matter.source@1" => {
            if str_field(v, "title").map_or(true, |t| t.trim().is_empty()) {
                return bad("title is required");
            }
            if str_field(v, "type").is_none() {
                return bad("type is required");
            }
            let authors_ok = v.get("authors").and_then(Value::as_array).is_some_and(|a| a.iter().all(Value::is_string));
            if !authors_ok {
                return bad("authors must be a list of names");
            }
            if !optional_str("date") || !optional_str("assetId") {
                return bad("date and assetId must be text");
            }
        }
        "matter.note@1" => {
            if str_field(v, "content").is_none() {
                return bad("content is required");
            }
            if !optional_str("sourceId") || !optional_str("quote") {
                return bad("sourceId and quote must be text");
            }
            if v.get("page").is_some_and(|p| !p.is_null() && !p.as_u64().is_some_and(|n| n >= 1)) {
                return bad("page must be a positive number");
            }
        }
        "matter.task@1" => {
            if str_field(v, "title").map_or(true, |t| t.trim().is_empty()) {
                return bad("title is required");
            }
            if !matches!(str_field(v, "status"), Some("todo" | "doing" | "done")) {
                return bad("status must be todo, doing or done");
            }
            if !optional_str("dueAt") {
                return bad("dueAt must be text");
            }
        }
        _ => return Err(HostError::Invalid(format!("unknown schema {schema}"))),
    }
    Ok(())
}

fn collection_schema(conn: &Connection, owner: &str, collection: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT schema_id FROM collections WHERE workspace_id = ?1 AND app_id = ?2 AND id = ?3",
            [WORKSPACE, owner, collection],
            |r| r.get(0),
        )
        .optional()?)
}

fn row_to_record(r: &rusqlite::Row) -> rusqlite::Result<(Record, String)> {
    let values_json: String = r.get(2)?;
    Ok((
        Record {
            id: r.get(0)?,
            collection_id: r.get(1)?,
            values: Value::Null,
            version: r.get(3)?,
            created_at: r.get(4)?,
            updated_at: r.get(5)?,
        },
        values_json,
    ))
}

fn parse_record((mut rec, json): (Record, String)) -> Result<Record> {
    rec.values = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored record is corrupt: {e}")))?;
    Ok(rec)
}

const RECORD_COLS: &str = "id, collection_id, values_json, version, created_at, updated_at";

pub fn get_record(conn: &Connection, owner: &str, collection: &str, id: &str) -> Result<Option<Record>> {
    conn.query_row(
        &format!("SELECT {RECORD_COLS} FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3 AND id = ?4"),
        [WORKSPACE, owner, collection, id],
        row_to_record,
    )
    .optional()?
    .map(parse_record)
    .transpose()
}

pub fn list_records(conn: &Connection, owner: &str, collection: &str) -> Result<Vec<Record>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {RECORD_COLS} FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3 ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map([WORKSPACE, owner, collection], row_to_record)?;
    rows.map(|r| parse_record(r?)).collect()
}

pub fn create_record(conn: &mut Connection, owner: &str, collection: &str, schema: &str, values: &Value) -> Result<Record> {
    validate_values(schema, values)?;
    let tx = conn.transaction()?;
    match collection_schema(&tx, owner, collection)? {
        Some(existing) if existing != schema => {
            return Err(HostError::Invalid(format!("collection {collection} holds {existing}, not {schema}")));
        }
        Some(_) => {}
        None => {
            tx.execute(
                "INSERT INTO collections (workspace_id, app_id, id, schema_id) VALUES (?1, ?2, ?3, ?4)",
                [WORKSPACE, owner, collection, schema],
            )?;
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    tx.execute(
        &format!(
            "INSERT INTO records (id, workspace_id, app_id, collection_id, values_json, version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, {NOW}, {NOW})"
        ),
        params![id, WORKSPACE, owner, collection, values.to_string()],
    )?;
    tx.commit()?;
    get_record(conn, owner, collection, &id)?.ok_or_else(|| HostError::Internal("record vanished after insert".into()))
}

/// Optimistic write: succeeds only if the caller saw the current `version`.
pub fn update_record(conn: &Connection, owner: &str, collection: &str, id: &str, values: &Value, version: i64) -> Result<Record> {
    let schema = collection_schema(conn, owner, collection)?.ok_or_else(|| HostError::NotFound(format!("no collection {collection}")))?;
    validate_values(&schema, values)?;
    let changed = conn.execute(
        &format!(
            "UPDATE records SET values_json = ?1, version = version + 1, updated_at = {NOW}
             WHERE workspace_id = ?2 AND app_id = ?3 AND collection_id = ?4 AND id = ?5 AND version = ?6"
        ),
        params![values.to_string(), WORKSPACE, owner, collection, id, version],
    )?;
    if changed == 0 {
        return Err(stale_or_missing(conn, owner, collection, id, version)?);
    }
    get_record(conn, owner, collection, id)?.ok_or_else(|| HostError::Internal("record vanished after update".into()))
}

pub fn delete_record(conn: &Connection, owner: &str, collection: &str, id: &str, version: i64) -> Result<()> {
    let changed = conn.execute(
        "DELETE FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3 AND id = ?4 AND version = ?5",
        params![WORKSPACE, owner, collection, id, version],
    )?;
    if changed == 0 {
        return Err(stale_or_missing(conn, owner, collection, id, version)?);
    }
    Ok(())
}

fn stale_or_missing(conn: &Connection, owner: &str, collection: &str, id: &str, version: i64) -> Result<HostError> {
    Ok(match get_record(conn, owner, collection, id)? {
        Some(r) => HostError::VersionConflict(format!("record {id} is at version {}, not {version}", r.version)),
        None => HostError::NotFound(format!("no record {id} in {collection}")),
    })
}

/// Newest first, following parent links from the head so abandoned branches never show.
pub fn history(conn: &Connection, app_id: &str, limit: usize) -> Result<Vec<Revision>> {
    let mut stmt = conn.prepare(&format!(
        "WITH RECURSIVE chain(id, depth) AS (
           SELECT head_revision_id, 0 FROM apps WHERE id = ?1 AND workspace_id = ?2
           UNION ALL
           SELECT r.parent_id, c.depth + 1 FROM revisions r JOIN chain c ON r.id = c.id
           WHERE r.parent_id IS NOT NULL AND c.depth + 1 < ?3
         )
         SELECT {REVISION_COLS} FROM revisions JOIN chain USING (id) ORDER BY chain.depth"
    ))?;
    let rows = stmt.query_map(params![app_id, WORKSPACE, limit as i64], row_to_revision)?;
    rows.map(|r| parse_revision(r?)).collect()
}

pub fn count_records(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT count(*) FROM records WHERE workspace_id = ?1", [WORKSPACE], |r| r.get(0))?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;

    pub fn mem() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        c
    }

    pub fn graph(revision: i64) -> Value {
        json!({
            "schemaVersion": 1, "appId": "research", "revision": revision,
            "instances": {
                "sources": { "package": "matter.sources@1.0.0", "config": { "collectionId": "sources" } },
                "notes": { "package": "matter.notes@1.0.0", "config": { "collectionId": "notes" } }
            },
            "edges": [], "layout": { "panels": [] }
        })
    }

    fn rev(id: &str, parent: Option<&str>, n: i64) -> NewRevision {
        NewRevision {
            id: id.into(),
            app_id: "research".into(),
            parent_id: parent.map(Into::into),
            graph: graph(n),
            author: "system".into(),
            reason: "test".into(),
        }
    }

    fn all_approved(g: &[String]) -> BTreeSet<String> {
        g.iter().cloned().collect()
    }

    pub fn seeded() -> Connection {
        let mut c = mem();
        let g = vec!["sources:collection.read".to_string(), "sources:collection.write".to_string()];
        commit_revision(&mut c, &rev("r1", None, 1), None, &g, &all_approved(&g)).unwrap();
        c
    }

    #[test]
    fn first_commit_creates_the_app() {
        let c = seeded();
        assert_eq!(list_apps(&c).unwrap().len(), 1);
        let h = head(&c, "research").unwrap().unwrap();
        assert_eq!(h.id, "r1");
        assert_eq!(h.digest, digest(&graph(1)));
    }

    #[test]
    fn stale_head_is_rejected_and_nothing_moves() {
        let mut c = seeded();
        commit_revision(&mut c, &rev("r2", Some("r1"), 2), Some("r1"), &[], &BTreeSet::new()).unwrap();
        let err = commit_revision(&mut c, &rev("r2b", Some("r1"), 2), Some("r1"), &[], &BTreeSet::new()).unwrap_err();
        assert_eq!(err.code(), "REVISION_CONFLICT");
        assert_eq!(head(&c, "research").unwrap().unwrap().id, "r2");
    }

    #[test]
    fn creating_an_app_twice_is_a_conflict() {
        let mut c = seeded();
        let err = commit_revision(&mut c, &rev("again", None, 1), None, &[], &BTreeSet::new()).unwrap_err();
        assert_eq!(err.code(), "REVISION_CONFLICT");
    }

    #[test]
    fn unapproved_new_grant_is_refused() {
        let mut c = seeded();
        let wanted = vec!["sources:collection.read".to_string(), "notes:collection.write".to_string()];
        let err = commit_revision(&mut c, &rev("r2", Some("r1"), 2), Some("r1"), &wanted, &BTreeSet::new()).unwrap_err();
        assert_eq!(err.code(), "GRANT_MISSING");
        assert_eq!(pending_grants(&c, "research", &wanted).unwrap(), vec!["notes:collection.write"]);
    }

    #[test]
    fn agents_cannot_commit() {
        let mut c = seeded();
        let mut r = rev("r2", Some("r1"), 2);
        r.author = "agent".into();
        assert_eq!(commit_revision(&mut c, &r, Some("r1"), &[], &BTreeSet::new()).unwrap_err().code(), "INVALID");
    }

    #[test]
    fn revision_numbers_cannot_skip() {
        let mut c = seeded();
        let err = commit_revision(&mut c, &rev("r5", Some("r1"), 5), Some("r1"), &[], &BTreeSet::new()).unwrap_err();
        assert_eq!(err.code(), "INVALID");
    }

    #[test]
    fn bouncer_checks_grant_and_collection_binding() {
        let c = seeded();
        authorize(&c, "research", "sources", "collection.read", Some("sources")).unwrap();
        // not granted
        assert_eq!(authorize(&c, "research", "notes", "collection.read", Some("notes")).unwrap_err().code(), "GRANT_MISSING");
        // granted, but the wrong collection
        assert_eq!(authorize(&c, "research", "sources", "collection.read", Some("notes")).unwrap_err().code(), "GRANT_MISSING");
        // not in the graph at all
        assert_eq!(authorize(&c, "research", "intruder", "collection.read", None).unwrap_err().code(), "GRANT_MISSING");
    }

    #[test]
    fn record_round_trip_with_optimistic_versions() {
        let mut c = mem();
        let r = create_record(&mut c, "research", "tasks", "matter.task@1", &json!({ "title": "Read ch. 3", "status": "todo" })).unwrap();
        assert_eq!(r.version, 1);
        let r2 = update_record(&c, "research", "tasks", &r.id, &json!({ "title": "Read ch. 3", "status": "done" }), 1).unwrap();
        assert_eq!(r2.version, 2);
        // a second tab still holding version 1 loses
        let stale = update_record(&c, "research", "tasks", &r.id, &json!({ "title": "x", "status": "todo" }), 1).unwrap_err();
        assert_eq!(stale.code(), "VERSION_CONFLICT");
        assert_eq!(delete_record(&c, "research", "tasks", &r.id, 1).unwrap_err().code(), "VERSION_CONFLICT");
        delete_record(&c, "research", "tasks", &r.id, 2).unwrap();
        assert_eq!(delete_record(&c, "research", "tasks", &r.id, 2).unwrap_err().code(), "NOT_FOUND");
    }

    #[test]
    fn records_are_validated_at_the_boundary() {
        let mut c = mem();
        let gremlins = [
            ("matter.task@1", json!({ "title": "x", "status": "someday" })),
            ("matter.task@1", json!({ "title": "  ", "status": "todo" })),
            ("matter.note@1", json!({ "content": "x", "page": 0 })),
            ("matter.source@1", json!({ "title": "x", "type": "pdf", "authors": [1] })),
            ("matter.mystery@1", json!({})),
            ("matter.note@1", json!("just a string")),
        ];
        for (schema, v) in gremlins {
            assert_eq!(create_record(&mut c, "research", "c", schema, &v).unwrap_err().code(), "INVALID", "{schema} {v}");
        }
        assert_eq!(count_records(&c).unwrap(), 0);
    }

    #[test]
    fn a_collection_keeps_its_schema() {
        let mut c = mem();
        create_record(&mut c, "research", "notes", "matter.note@1", &json!({ "content": "hi" })).unwrap();
        let err = create_record(&mut c, "research", "notes", "matter.task@1", &json!({ "title": "x", "status": "todo" })).unwrap_err();
        assert_eq!(err.code(), "INVALID");
    }

    #[test]
    fn history_walks_back_from_the_head() {
        let mut c = seeded();
        commit_revision(&mut c, &rev("r2", Some("r1"), 2), Some("r1"), &[], &BTreeSet::new()).unwrap();
        commit_revision(&mut c, &rev("r3", Some("r2"), 3), Some("r2"), &[], &BTreeSet::new()).unwrap();
        let ids: Vec<_> = history(&c, "research", 50).unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(ids, ["r3", "r2", "r1"]);
        assert_eq!(history(&c, "research", 2).unwrap().len(), 2);
        assert!(history(&c, "nope", 50).unwrap().is_empty());
    }

    #[test]
    fn digest_ignores_key_order() {
        assert_eq!(digest(&json!({ "a": 1, "b": { "c": 2, "d": [1, 2] } })), digest(&json!({ "b": { "d": [1, 2], "c": 2 }, "a": 1 })));
    }

    // ---------- Phase 8: apps own their collections ----------

    fn commit_app(c: &mut Connection, app: &str, graph: Value, grants: &[&str]) -> Revision {
        let parent = head(c, app).unwrap().map(|h| h.id);
        let rev = NewRevision {
            id: uuid::Uuid::new_v4().to_string(),
            app_id: app.into(),
            parent_id: parent.clone(),
            graph,
            author: "user".into(),
            reason: "t".into(),
        };
        let wanted: Vec<String> = grants.iter().map(|g| g.to_string()).collect();
        commit_revision(c, &rev, parent.as_deref(), &wanted, &wanted.iter().cloned().collect()).unwrap()
    }

    fn notes_app(app: &str, revision: i64, bindings: Value) -> Value {
        json!({ "schemaVersion": 1, "appId": app, "revision": revision,
            "instances": { "n": { "package": "matter.notes@1.0.0", "config": { "collectionId": "notes" } } },
            "edges": [], "layout": { "panels": [] }, "bindings": bindings })
    }

    #[test]
    fn a_blank_app_commits_and_reopens_with_no_instances() {
        let mut c = mem();
        let blank = json!({ "schemaVersion": 1, "appId": "blank", "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } });
        commit_app(&mut c, "blank", blank.clone(), &[]);
        rename_app(&c, "blank", "  Empty canvas ").unwrap();
        assert_eq!(head(&c, "blank").unwrap().unwrap().graph, blank);
        let apps = list_apps(&c).unwrap();
        assert_eq!((apps[0].name.as_str(), apps[0].revision), ("Empty canvas", Some(1)));
        assert!(grants(&c, "blank").unwrap().is_empty());
    }

    #[test]
    fn same_named_collections_in_two_apps_never_share_records() {
        let mut c = mem();
        commit_app(&mut c, "a", notes_app("a", 1, json!({})), &["n:collection.write"]);
        commit_app(&mut c, "b", notes_app("b", 1, json!({})), &["n:collection.write"]);
        let (owner_a, name_a) = resolve_collection(&c, "a", "notes").unwrap();
        create_record(&mut c, &owner_a, &name_a, "matter.note@1", &json!({ "content": "only in a" })).unwrap();
        let (owner_b, name_b) = resolve_collection(&c, "b", "notes").unwrap();
        assert!(list_records(&c, &owner_b, &name_b).unwrap().is_empty());
        assert_eq!(list_records(&c, "a", "notes").unwrap().len(), 1);
    }

    #[test]
    fn an_explicit_binding_shares_one_collection_both_ways() {
        let mut c = mem();
        commit_app(&mut c, "reading", notes_app("reading", 1, json!({})), &["n:collection.write"]);
        create_record(&mut c, "reading", "notes", "matter.note@1", &json!({ "content": "from reading" })).unwrap();
        let shared = json!({ "schemaVersion": 1, "appId": "writing", "revision": 1,
            "instances": { "n": { "package": "matter.notes@1.0.0", "config": { "collectionId": "readingNotes" } } },
            "edges": [], "layout": { "panels": [] },
            "bindings": { "readingNotes": { "app": "reading", "collection": "notes" } } });
        commit_app(&mut c, "writing", shared, &["n:collection.write"]);
        let (owner, name) = resolve_collection(&c, "writing", "readingNotes").unwrap();
        assert_eq!((owner.as_str(), name.as_str()), ("reading", "notes"));
        create_record(&mut c, &owner, &name, "matter.note@1", &json!({ "content": "from writing" })).unwrap();
        assert_eq!(list_records(&c, "reading", "notes").unwrap().len(), 2);
        // The owner can't be deleted out from under the app that binds to it.
        assert!(delete_app(&mut c, "reading").unwrap_err().to_string().contains("uses this app's data"));
    }

    #[test]
    fn bindings_must_name_another_existing_app_and_not_shadow_own_data() {
        let mut c = mem();
        commit_app(&mut c, "a", notes_app("a", 1, json!({})), &["n:collection.write"]);
        create_record(&mut c, "a", "notes", "matter.note@1", &json!({ "content": "mine" })).unwrap();
        commit_app(&mut c, "b", notes_app("b", 1, json!({})), &["n:collection.write"]);
        let try_commit = |c: &mut Connection, bindings: Value| {
            let parent = head(c, "a").unwrap().unwrap();
            let n = parent.graph["revision"].as_i64().unwrap() + 1;
            let rev = NewRevision { id: format!("a{n}"), app_id: "a".into(), parent_id: Some(parent.id.clone()), graph: notes_app("a", n, bindings), author: "user".into(), reason: "t".into() };
            let wanted = vec!["n:collection.write".to_string()];
            commit_revision(c, &rev, Some(&parent.id), &wanted, &BTreeSet::new()).map(|_| ())
        };
        assert!(try_commit(&mut c, json!({ "x": { "app": "ghost", "collection": "notes" } })).unwrap_err().to_string().contains("doesn't exist"));
        assert!(try_commit(&mut c, json!({ "x": { "app": "a", "collection": "notes" } })).unwrap_err().to_string().contains("its own app"));
        assert!(try_commit(&mut c, json!({ "notes": { "app": "b", "collection": "notes" } })).unwrap_err().to_string().contains("already has its own"));
        assert!(try_commit(&mut c, json!({ "x": { "app": "b" } })).unwrap_err().to_string().contains("needs an app and a collection"));
        try_commit(&mut c, json!({ "fromB": { "app": "b", "collection": "notes" } })).unwrap();
    }

    #[test]
    fn deleting_an_app_removes_only_its_own_data() {
        let mut c = mem();
        commit_app(&mut c, "a", notes_app("a", 1, json!({})), &["n:collection.write"]);
        commit_app(&mut c, "b", notes_app("b", 1, json!({})), &["n:collection.write"]);
        create_record(&mut c, "a", "notes", "matter.note@1", &json!({ "content": "a" })).unwrap();
        create_record(&mut c, "b", "notes", "matter.note@1", &json!({ "content": "b" })).unwrap();
        delete_app(&mut c, "a").unwrap();
        assert!(head(&c, "a").unwrap().is_none());
        assert_eq!(count_records(&c).unwrap(), 1);
        assert_eq!(list_records(&c, "b", "notes").unwrap()[0].values["content"], "b");
        assert_eq!(list_apps(&c).unwrap().len(), 1);
    }

    #[test]
    fn v1_data_moves_to_the_app_that_existed() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
             CREATE TABLE apps (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, name TEXT NOT NULL, head_revision_id TEXT);
             CREATE TABLE collections (workspace_id TEXT NOT NULL, id TEXT NOT NULL, schema_id TEXT NOT NULL, PRIMARY KEY (workspace_id, id));
             CREATE TABLE records (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, collection_id TEXT NOT NULL, values_json TEXT NOT NULL,
               version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
               FOREIGN KEY (workspace_id, collection_id) REFERENCES collections(workspace_id, id));
             CREATE INDEX records_by_collection ON records(workspace_id, collection_id, created_at);
             INSERT INTO workspaces VALUES ('default', 'Personal', '{}', 'x');
             INSERT INTO apps VALUES ('research', 'default', 'research', NULL);
             INSERT INTO collections VALUES ('default', 'notes', 'matter.note@1');
             INSERT INTO records VALUES ('r1', 'default', 'notes', '{\"content\":\"kept\"}', 3, 't0', 't1');
             PRAGMA user_version = 1;",
        )
        .unwrap();
        migrate(&c).unwrap();
        let kept = list_records(&c, "research", "notes").unwrap();
        assert_eq!((kept.len(), kept[0].version, kept[0].values["content"].as_str()), (1, 3, Some("kept")));
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 2);
        let fk_errors: i64 = c.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0)).unwrap();
        assert_eq!(fk_errors, 0);
        migrate(&c).unwrap(); // and running it again changes nothing
        assert_eq!(list_records(&c, "research", "notes").unwrap().len(), 1);
    }
}
