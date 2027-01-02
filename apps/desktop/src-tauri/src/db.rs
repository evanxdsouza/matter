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
    /// A collection a block may use but that hasn't been created yet: no records, not an error.
    #[error("{0}")]
    Uninitialized(String),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    VersionConflict(String),
    #[error("{0}")]
    AssetRejected(String),
    /// Allowed in general, but not this address or this file.
    #[error("{0}")]
    ScopeMismatch(String),
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    Inference(String),
    #[error("{0}")]
    Cancelled(String),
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
            Self::Uninitialized(_) => "COLLECTION_UNINITIALIZED",
            Self::Invalid(_) => "INVALID",
            Self::VersionConflict(_) => "VERSION_CONFLICT",
            Self::AssetRejected(_) => "ASSET_REJECTED",
            Self::ScopeMismatch(_) => "SCOPE_MISMATCH",
            Self::Network(_) => "NETWORK",
            Self::Inference(_) => "INFERENCE",
            Self::Cancelled(_) => "CANCELLED",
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
  name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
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
-- Records that stopped matching their schema (only ever set by a migration). Kept, never deleted:
-- they stay readable, and the next valid edit clears the flag.
CREATE TABLE IF NOT EXISTS record_issues (
  record_id TEXT PRIMARY KEY,
  problems TEXT NOT NULL,
  found_at TEXT NOT NULL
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
    conn.execute_batch(crate::schemas::SCHEMA)?;
    conn.execute_batch(crate::components::SCHEMA)?;
    conn.execute_batch(crate::changes::SCHEMA)?;
    own_collections_by_app(conn)?;
    conn.execute_batch("CREATE INDEX IF NOT EXISTS records_by_collection ON records(workspace_id, app_id, collection_id, created_at);")?;
    conn.execute(
        &format!("INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?1, 'Personal', {NOW})"),
        [WORKSPACE],
    )?;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 3 {
        explicit_collections(conn)?;
    } else {
        crate::schemas::seed_builtins(conn)?;
    }
    if version < 4 {
        scoped_grants(conn)?;
    }
    if version < 6 {
        // v5 (kept state, component drafts) and v6 (evolutions) only add tables, so there's nothing to move.
        conn.execute_batch("PRAGMA user_version = 6;")?;
    }
    Ok(())
}

/// v4: every block grant gets its host-derived scope (package version and the collection it
/// reaches), frozen to what the current layout uses today. Nothing is widened: a block that later
/// points somewhere else, or runs another package version, is asked about again.
fn scoped_grants(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for app in list_apps(&tx)? {
        let Some(h) = head(&tx, &app.id)? else { continue };
        for g in grants(&tx, &app.id)?.iter().filter(|g| !g.starts_with('@')) {
            // A graph the host can't read gets no scope, so it ends up with less access, never more.
            if let Ok(Some(scope)) = scope_grant(&h.graph, g) {
                tx.execute("INSERT OR IGNORE INTO grants (app_id, grant_key) VALUES (?1, ?2)", [&app.id, &scope])?;
            }
        }
    }
    tx.execute_batch("PRAGMA user_version = 4;")?;
    tx.commit()?;
    Ok(())
}

/// v3: collections get a display name and timestamps, pin an exact schema version from the
/// registry, and the host stops knowing any record shape. The three schemas v2 accepted become
/// bundled documents. Records that don't pass their schema are flagged in record_issues, never
/// changed or dropped. One transaction: a failure leaves the store at v2.
fn explicit_collections(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let has_name: bool = tx.prepare("SELECT 1 FROM pragma_table_info('collections') WHERE name = 'name'")?.exists([])?;
    if !has_name {
        tx.execute_batch(
            "ALTER TABLE collections ADD COLUMN name TEXT NOT NULL DEFAULT '';
             ALTER TABLE collections ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
             ALTER TABLE collections ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';",
        )?;
    }
    crate::schemas::seed_builtins(&tx)?;
    tx.execute_batch(&format!(
        "UPDATE collections SET schema_id = schema_id || '.0.0' WHERE schema_id IN ('matter.source@1', 'matter.note@1', 'matter.task@1');
         UPDATE collections SET name = id WHERE name = '';
         UPDATE collections SET created_at = COALESCE((SELECT min(r.created_at) FROM records r
             WHERE r.workspace_id = collections.workspace_id AND r.app_id = collections.app_id AND r.collection_id = collections.id), {NOW})
           WHERE created_at = '';
         UPDATE collections SET updated_at = COALESCE((SELECT max(r.updated_at) FROM records r
             WHERE r.workspace_id = collections.workspace_id AND r.app_id = collections.app_id AND r.collection_id = collections.id), created_at)
           WHERE updated_at = '';"
    ))?;
    let pins: Vec<(String, String, String)> = {
        let mut stmt = tx.prepare("SELECT app_id, id, schema_id FROM collections WHERE workspace_id = ?1")?;
        let rows = stmt.query_map([WORKSPACE], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        rows
    };
    for (app, collection, schema) in pins {
        let doc = crate::schemas::get(&tx, &schema)?
            .ok_or_else(|| HostError::Internal(format!("collection {app}/{collection} uses {schema}, which no schema matches")))?;
        for rec in list_records(&tx, &app, &collection)? {
            let problems = crate::schemas::validate(&doc, &rec.values);
            if !problems.is_empty() {
                tx.execute(
                    &format!("INSERT OR REPLACE INTO record_issues (record_id, problems, found_at) VALUES (?1, ?2, {NOW})"),
                    [&rec.id, &crate::schemas::describe(&problems)],
                )?;
            }
        }
    }
    tx.execute_batch("PRAGMA user_version = 3;")?;
    tx.commit()?;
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

/// `commit_in` in a transaction of its own.
pub fn commit_revision(conn: &mut Connection, rev: &NewRevision, expected_head: Option<&str>, wanted: &[String], approved: &BTreeSet<String>) -> Result<Revision> {
    let tx = conn.transaction()?;
    let done = commit_in(&tx, rev, expected_head, wanted, approved)?;
    tx.commit()?;
    Ok(done)
}

/// Compare-and-set commit of a new head revision plus its full grant set, inside the caller's
/// transaction. `approved` must cover every grant the app doesn't already hold.
pub fn commit_in(
    tx: &Connection,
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
    if !rev.graph["instances"].is_object() {
        return Err(HostError::Invalid("graph.instances must be an object".into()));
    }
    let flat = crate::components::flatten(tx, &rev.graph)?;
    for g in wanted.iter().filter(|g| !g.starts_with('@')) {
        let (instance, capability) = g.split_once(':').unwrap_or((g, ""));
        if flat.graph["instances"].get(instance).is_none() {
            return Err(HostError::Invalid(format!("grant {g} names no instance in this graph")));
        }
        crate::components::check_declared(tx, &flat, instance, capability)?;
    }
    for (local, target) in bindings(&rev.graph)? {
        if target.app == rev.app_id {
            return Err(HostError::Invalid(format!("binding {local} points at its own app; use the collection name directly")));
        }
        if !app_exists(tx, &target.app)? {
            return Err(HostError::Invalid(format!("binding {local} points at {}, which doesn't exist", target.app)));
        }
        if collection_schema(tx, &target.app, &target.collection)?.is_none() {
            return Err(HostError::Invalid(format!("binding {local}: {} has no collection {}", target.app, target.collection)));
        }
        // Binding over a collection this app already owns would hide those records, not merge them.
        if collection_schema(tx, &rev.app_id, &local)?.is_some() {
            return Err(HostError::Invalid(format!("this app already has its own {local}; bind under another name")));
        }
    }

    check_families(tx, &rev.app_id, &rev.graph)?;

    // The host, not the page, decides what a grant covers: each binding target and each block's
    // package version and collection is its own grant, so changing any of them asks again and
    // removing one revokes access.
    let wanted = grants_needed(&flat.graph, wanted)?;
    let wanted = &wanted[..];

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
    get_revision(tx, &rev.id)?.ok_or_else(|| HostError::Internal("revision vanished after commit".into()))
}

/// A new app and everything it starts with.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewApp {
    pub revision: NewRevision,
    pub grants: Vec<String>,
    pub name: Option<String>,
    #[serde(default)]
    pub schemas: Vec<Value>,
    #[serde(default)]
    pub collections: Vec<NewCollection>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NewCollection {
    pub id: String,
    pub name: String,
    pub schema: String,
}

/// Makes the whole app or none of it: a name that's refused or a list that can't be made leaves
/// no half-made app, and no data model nobody asked for.
pub fn create_app(conn: &mut Connection, new: &NewApp, approved: &BTreeSet<String>) -> Result<Revision> {
    let tx = conn.transaction()?;
    for doc in &new.schemas {
        crate::schemas::register(&tx, doc, "user")?;
    }
    let made = commit_in(&tx, &new.revision, None, &new.grants, approved)?;
    if let Some(name) = &new.name {
        rename_app(&tx, &made.app_id, name)?;
    }
    for c in &new.collections {
        create_collection(&tx, &made.app_id, &c.id, &c.name, &c.schema)?;
    }
    tx.commit()?;
    Ok(made)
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

pub fn binding_grant(local: &str, b: &Binding) -> String {
    format!("@bind:{local}={}/{}", b.app, b.collection)
}

pub fn binding_grants(graph: &Value) -> Result<Vec<String>> {
    Ok(bindings(graph)?.iter().map(|(local, b)| binding_grant(local, b)).collect())
}

/// `graph` is opened up (components::flatten), so blocks inside components have keys of their own.
/// What a commit of it needs: the page's instance grants, the host's scope for each of
/// them, and the host's binding grants. Anything `@` the page sends is ignored and re-derived.
pub fn grants_needed(graph: &Value, wanted: &[String]) -> Result<Vec<String>> {
    let mut all: Vec<String> = wanted.iter().filter(|g| !g.starts_with('@')).cloned().collect();
    let scopes = all.iter().map(|g| scope_grant(graph, g)).collect::<Result<Vec<_>>>()?;
    all.extend(scopes.into_iter().flatten());
    all.extend(binding_grants(graph)?);
    Ok(all)
}

/// Where a collection name used inside `graph` really lives, judged from the graph alone.
fn target_in(graph: &Value, collection: &str) -> Result<(String, String)> {
    let app = graph["appId"].as_str().unwrap_or("");
    Ok(match bindings(graph)?.into_iter().find(|(local, _)| local == collection) {
        Some((_, b)) => (b.app, b.collection),
        None => (app.to_owned(), collection.to_owned()),
    })
}

/// The host's scope for a block grant `instance:capability`: the exact package that instance
/// runs and, for collection access, the owner/collection its configured name reaches. The key
/// changes when either does, so a re-pointed or upgraded block can't keep an old yes.
pub fn scope_grant(graph: &Value, grant: &str) -> Result<Option<String>> {
    let Some((instance, capability)) = grant.split_once(':') else { return Ok(None) };
    let inst = &graph["instances"][instance];
    let package = inst["package"].as_str().unwrap_or("");
    let resource = match inst["config"]["collectionId"].as_str() {
        Some(local) if capability.starts_with("collection.") => {
            let (owner, name) = target_in(graph, local)?;
            format!("{owner}/{name}")
        }
        _ => crate::broker::resource(&inst["config"], capability),
    };
    Ok(Some(format!("@scope:{instance}:{capability}={package}>{resource}")))
}

/// Refuses a graph that points a block at an existing collection of a schema family its package
/// doesn't work with, or two blocks at one collection with different families. A missing
/// collection is fine on its own: the first write must match.
fn check_families(conn: &Connection, app: &str, graph: &Value) -> Result<()> {
    let mut seen: Vec<((String, String), String, String)> = vec![];
    for req in crate::packages::collection_requirements(conn, graph)? {
        let (owner, name) = target_in(graph, &req.collection)?;
        // Two blocks that disagree about one collection can't both be right, even before it exists.
        if let Some((_, family, who)) = seen.iter().find(|(t, f, _)| *t == (owner.clone(), name.clone()) && *f != req.family) {
            return Err(HostError::Invalid(format!("{who} needs {family} in {}, but {} ({}) needs {}", req.collection, req.instance, req.package, req.family)));
        }
        seen.push(((owner.clone(), name.clone()), req.family.clone(), req.instance.clone()));
        if let Some(pin) = collection_schema(conn, &owner, &name)? {
            if crate::schemas::family(&pin) != req.family {
                let whose = if owner == app { String::new() } else { format!(" (from {owner})") };
                return Err(HostError::Invalid(format!(
                    "{} ({}) works with {} data, but {}{whose} holds {pin}; pick a {} collection or let the block create a new one",
                    req.instance, req.package, req.family, req.collection, req.family
                )));
            }
        }
    }
    Ok(())
}

/// Families installed packages require behind `owner/collection`, across every app's current
/// layout: (app, instance, family). Used before anything moves that collection's schema.
pub fn families_required(conn: &Connection, owner: &str, collection: &str) -> Result<Vec<(String, String, String)>> {
    let mut out = vec![];
    for app in list_apps(conn)? {
        let Some(h) = head(conn, &app.id)? else { continue };
        for req in crate::packages::collection_requirements(conn, &h.graph)? {
            if target_in(&h.graph, &req.collection)? == (owner.to_owned(), collection.to_owned()) {
                out.push((app.id.clone(), req.instance, req.family));
            }
        }
    }
    Ok(out)
}

fn app_exists(conn: &Connection, app_id: &str) -> Result<bool> {
    Ok(conn.prepare("SELECT 1 FROM apps WHERE id = ?1 AND workspace_id = ?2")?.exists([app_id, WORKSPACE])?)
}

/// Where a collection name used by `app_id` actually lives: (owning app, collection).
/// Bindings are one hop: they name the target app's own collection, never its bindings.
pub fn resolve_collection(conn: &Connection, app_id: &str, collection: &str) -> Result<(String, String)> {
    let head = head(conn, app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {app_id}")))?;
    match bindings(&head.graph)?.into_iter().find(|(local, _)| local == collection) {
        Some((local, b)) if app_exists(conn, &b.app)? => {
            if !grants(conn, app_id)?.contains(&binding_grant(&local, &b)) {
                return Err(HostError::GrantMissing(format!("using {}'s {} has not been allowed", b.app, b.collection)));
            }
            Ok((b.app, b.collection))
        }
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
    tx.execute("DELETE FROM record_issues WHERE record_id IN (SELECT id FROM records WHERE workspace_id = ?1 AND app_id = ?2)", [WORKSPACE, app_id])?;
    tx.execute("DELETE FROM records WHERE workspace_id = ?1 AND app_id = ?2", [WORKSPACE, app_id])?;
    tx.execute("DELETE FROM collections WHERE workspace_id = ?1 AND app_id = ?2", [WORKSPACE, app_id])?;
    tx.execute("DELETE FROM component_state WHERE app_id = ?1", [app_id])?;
    tx.execute("DELETE FROM app_drafts WHERE app_id = ?1", [app_id])?;
    tx.execute("DELETE FROM grants WHERE app_id = ?1", [app_id])?;
    tx.execute("UPDATE evolutions SET undoes = NULL WHERE app_id = ?1", [app_id])?; // they point at each other
    tx.execute("DELETE FROM evolutions WHERE app_id = ?1", [app_id])?;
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
    let flat = crate::components::flatten(conn, &head.graph)?;
    let inst = flat
        .graph
        .get("instances")
        .and_then(|i| i.get(instance))
        .ok_or_else(|| HostError::GrantMissing(format!("{instance} is not part of {app_id}")))?;
    let key = format!("{instance}:{capability}");
    let held = grants(conn, app_id)?;
    if !held.contains(&key) {
        return Err(HostError::GrantMissing(format!("{key} has not been granted")));
    }
    if let Some(c) = collection {
        let bound = inst.get("config").and_then(|c| c.get("collectionId")).and_then(Value::as_str);
        if bound != Some(c) {
            return Err(HostError::GrantMissing(format!("{instance} is not bound to collection {c}")));
        }
    }
    // The config is only what the block asks for; the scope is what the person said yes to.
    let scope = scope_grant(&flat.graph, &key)?.unwrap_or_default();
    if !held.contains(&scope) {
        return Err(HostError::GrantMissing(format!("{instance}'s access changed since it was allowed ({scope}); save the layout again to be asked")));
    }
    crate::components::check_declared(conn, &flat, instance, capability)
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
    /// Set when a migration found this record no longer matches its schema.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problems: Option<String>,
}

/// Checks values against a registered schema. The host is the boundary; the page only previews this.
fn validate_values(doc: &Value, schema: &str, v: &Value) -> Result<()> {
    let problems = crate::schemas::validate(doc, v);
    if problems.is_empty() {
        Ok(())
    } else {
        Err(HostError::Invalid(format!("{schema}: {}", crate::schemas::describe(&problems))))
    }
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
            problems: r.get(6)?,
        },
        values_json,
    ))
}

fn parse_record((mut rec, json): (Record, String)) -> Result<Record> {
    rec.values = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored record is corrupt: {e}")))?;
    Ok(rec)
}

const RECORD_COLS: &str =
    "id, collection_id, values_json, version, created_at, updated_at, (SELECT problems FROM record_issues WHERE record_id = records.id)";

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

/// The exact schema a write to `collection` uses. An existing collection keeps its pin, and a
/// caller naming a schema must name that pin or its family. A missing collection is created only
/// when the caller names a schema: that is how built-in blocks start their collection.
fn schema_for_write(conn: &Connection, owner: &str, collection: &str, requested: Option<&str>) -> Result<(String, bool)> {
    match (collection_schema(conn, owner, collection)?, requested) {
        (Some(pinned), Some(r)) if r != pinned && r != crate::schemas::family(&pinned) => {
            Err(HostError::Invalid(format!("collection {collection} holds {pinned}, not {r}")))
        }
        (Some(pinned), _) => Ok((pinned, false)),
        (None, Some(r)) if crate::schemas::split_ref(r).is_some() => Ok((r.to_owned(), true)),
        (None, Some(r)) if crate::schemas::is_family(r) => {
            crate::schemas::newest(conn, r)?.map(|v| (v, true)).ok_or_else(|| HostError::Invalid(format!("no schema {r} is registered")))
        }
        (None, Some(r)) => Err(HostError::Invalid(format!("{r} isn't a schema reference"))),
        (None, None) => Err(HostError::NotFound(format!("no collection {collection}"))),
    }
}

/// The host's own write, for records it makes itself (a PDF import pointing at the file it just
/// stored). Defaults and validation as below; no file check, since the host vouches for the file.
pub fn create_record(conn: &mut Connection, owner: &str, collection: &str, schema: &str, values: &Value) -> Result<Record> {
    write_new(conn, None, owner, collection, Some(schema), values)
}

/// Creates a record as `actor` (the app whose block or Data tab is writing) in `owner`'s
/// collection. Missing fields get their schema defaults here, whoever the caller is; then the
/// whole record is validated and any file it points at must be one `actor` can already open.
pub fn insert_record(conn: &mut Connection, actor: &str, owner: &str, collection: &str, schema: Option<&str>, values: &Value) -> Result<Record> {
    write_new(conn, Some(actor), owner, collection, schema, values)
}

fn write_new(conn: &mut Connection, actor: Option<&str>, owner: &str, collection: &str, schema: Option<&str>, values: &Value) -> Result<Record> {
    let tx = conn.transaction()?;
    let (pinned, is_new) = schema_for_write(&tx, owner, collection, schema)?;
    let doc = crate::schemas::require(&tx, &pinned)?;
    let values = &crate::schemas::apply_defaults(&doc, values);
    validate_values(&doc, &pinned, values)?;
    if let Some(actor) = actor {
        check_asset_refs(&tx, actor, &pinned, values)?;
    }
    if is_new {
        insert_collection(&tx, owner, collection, collection, &pinned)?;
    }
    let id = uuid::Uuid::new_v4().to_string();
    tx.execute(
        &format!(
            "INSERT INTO records (id, workspace_id, app_id, collection_id, values_json, version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, {NOW}, {NOW})"
        ),
        params![id, WORKSPACE, owner, collection, values.to_string()],
    )?;
    touch_collection(&tx, owner, collection)?;
    tx.commit()?;
    get_record(conn, owner, collection, &id)?.ok_or_else(|| HostError::Internal("record vanished after insert".into()))
}

fn touch_collection(conn: &Connection, owner: &str, collection: &str) -> Result<()> {
    conn.execute(&format!("UPDATE collections SET updated_at = {NOW} WHERE workspace_id = ?1 AND app_id = ?2 AND id = ?3"), [WORKSPACE, owner, collection])?;
    Ok(())
}

/// Optimistic write: succeeds only if the caller saw the current `version`. Values replace the
/// record as sent: defaults are not filled again, so clearing an optional field stays cleared.
pub fn update_record(conn: &Connection, actor: &str, owner: &str, collection: &str, id: &str, values: &Value, version: i64) -> Result<Record> {
    let tx = conn.unchecked_transaction()?;
    let conn = &*tx;
    let schema = collection_schema(conn, owner, collection)?.ok_or_else(|| HostError::NotFound(format!("no collection {collection}")))?;
    validate_values(&crate::schemas::require(conn, &schema)?, &schema, values)?;
    check_asset_refs(conn, actor, &schema, values)?;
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
    conn.execute("DELETE FROM record_issues WHERE record_id = ?1", [id])?;
    touch_collection(conn, owner, collection)?;
    let rec = get_record(conn, owner, collection, id)?.ok_or_else(|| HostError::Internal("record vanished after update".into()))?;
    tx.commit()?;
    Ok(rec)
}

pub fn delete_record(conn: &Connection, owner: &str, collection: &str, id: &str, version: i64) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let conn = &*tx;
    let changed = conn.execute(
        "DELETE FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3 AND id = ?4 AND version = ?5",
        params![WORKSPACE, owner, collection, id, version],
    )?;
    if changed == 0 {
        return Err(stale_or_missing(conn, owner, collection, id, version)?);
    }
    conn.execute("DELETE FROM record_issues WHERE record_id = ?1", [id])?;
    touch_collection(conn, owner, collection)?;
    tx.commit()?;
    Ok(())
}

fn stale_or_missing(conn: &Connection, owner: &str, collection: &str, id: &str, version: i64) -> Result<HostError> {
    Ok(match get_record(conn, owner, collection, id)? {
        Some(r) => HostError::VersionConflict(format!("record {id} is at version {}, not {version}", r.version)),
        None => HostError::NotFound(format!("no record {id} in {collection}")),
    })
}

// ---------- collections ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundTo {
    pub app: String,
    pub collection: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub schema: String,
    pub records: i64,
    pub flagged: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Set when this name is a binding to another app's collection.
    pub bound_to: Option<BoundTo>,
}

fn collection_id_ok(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn display_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(HostError::Invalid("a name needs 1 to 80 characters".into()));
    }
    Ok(name)
}

fn insert_collection(conn: &Connection, app: &str, id: &str, name: &str, schema: &str) -> Result<()> {
    if !collection_id_ok(id) {
        return Err(HostError::Invalid("a collection id starts with a letter and uses letters, digits, _ and -".into()));
    }
    crate::schemas::require(conn, schema)?;
    conn.execute(
        &format!("INSERT INTO collections (workspace_id, app_id, id, schema_id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, {NOW}, {NOW})"),
        params![WORKSPACE, app, id, schema, display_name(name)?],
    )?;
    Ok(())
}

/// An explicit, empty collection in `app`, pinned to one exact registered schema version.
pub fn create_collection(conn: &Connection, app: &str, id: &str, name: &str, schema: &str) -> Result<Collection> {
    if crate::schemas::split_ref(schema).is_none() {
        return Err(HostError::Invalid(format!("pin an exact version like acme.task@1.0.0, not {schema}")));
    }
    if collection_schema(conn, app, id)?.is_some() {
        return Err(HostError::Invalid(format!("this app already has a collection {id}")));
    }
    if let Some(h) = head(conn, app)? {
        if bindings(&h.graph)?.iter().any(|(local, _)| local == id) {
            return Err(HostError::Invalid(format!("{id} is already the name of a shared collection in this app")));
        }
        // A block already waiting for this name decides which kind of data it may hold.
        if let Some(req) = crate::packages::collection_requirements(conn, &h.graph)?.into_iter().find(|r| r.collection == id) {
            if crate::schemas::family(schema) != req.family {
                return Err(HostError::Invalid(format!("{} in this app expects {id} to hold {} data, not {schema}", req.instance, req.family)));
            }
        }
    }
    insert_collection(conn, app, id, name, schema)?;
    get_collection(conn, app, id)
}

pub fn get_collection(conn: &Connection, app: &str, id: &str) -> Result<Collection> {
    let (owner, name) = resolve_collection(conn, app, id)?;
    let row = conn
        .query_row(
            "SELECT c.name, c.schema_id, c.created_at, c.updated_at,
               (SELECT count(*) FROM records r WHERE r.workspace_id = c.workspace_id AND r.app_id = c.app_id AND r.collection_id = c.id),
               (SELECT count(*) FROM records r JOIN record_issues i ON i.record_id = r.id
                  WHERE r.workspace_id = c.workspace_id AND r.app_id = c.app_id AND r.collection_id = c.id)
             FROM collections c WHERE c.workspace_id = ?1 AND c.app_id = ?2 AND c.id = ?3",
            [WORKSPACE, owner.as_str(), name.as_str()],
            |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?
        .ok_or_else(|| HostError::NotFound(format!("no collection {id}")))?;
    let bound_to = (owner != app).then(|| BoundTo { app: owner.clone(), collection: name.clone() });
    Ok(Collection { id: id.to_owned(), name: row.0, schema: row.1, created_at: row.2, updated_at: row.3, records: row.4, flagged: row.5, bound_to })
}

/// The app's own collections, then the ones it reaches through approved bindings.
pub fn list_collections(conn: &Connection, app: &str) -> Result<Vec<Collection>> {
    let mut stmt = conn.prepare("SELECT id FROM collections WHERE workspace_id = ?1 AND app_id = ?2 ORDER BY name COLLATE NOCASE, id")?;
    let mut ids: Vec<String> = stmt.query_map([WORKSPACE, app], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    if let Some(h) = head(conn, app)? {
        ids.extend(bindings(&h.graph)?.into_iter().map(|(local, _)| local));
    }
    // A binding whose target vanished or isn't approved yet is skipped, not fatal.
    Ok(ids.iter().filter_map(|id| get_collection(conn, app, id).ok()).collect())
}

pub fn rename_collection(conn: &Connection, app: &str, id: &str, name: &str) -> Result<()> {
    let n = conn.execute(
        &format!("UPDATE collections SET name = ?1, updated_at = {NOW} WHERE workspace_id = ?2 AND app_id = ?3 AND id = ?4"),
        params![display_name(name)?, WORKSPACE, app, id],
    )?;
    if n == 0 {
        return Err(HostError::NotFound(format!("this app has no collection {id} of its own")));
    }
    Ok(())
}

/// Deletes an owned collection and its records. Refused while a block of this app shows it or
/// another app binds to it, since either would silently lose its data.
pub fn delete_collection(conn: &mut Connection, app: &str, id: &str) -> Result<()> {
    if collection_schema(conn, app, id)?.is_none() {
        return Err(HostError::NotFound(format!("this app has no collection {id} of its own")));
    }
    if let Some(h) = head(conn, app)? {
        let shown = crate::components::flatten(conn, &h.graph)?.graph["instances"].as_object().is_some_and(|i| i.values().any(|inst| inst["config"]["collectionId"] == id));
        if shown {
            return Err(HostError::Invalid(format!("this list is on your app's screen; take it off in Change first")));
        }
    }
    for other in list_apps(conn)?.into_iter().filter(|a| a.id != app) {
        let Some(h) = head(conn, &other.id)? else { continue };
        if bindings(&h.graph)?.iter().any(|(_, b)| b.app == app && b.collection == id) {
            return Err(HostError::Invalid(format!("{} uses this list; open {} and stop using it there first", other.name, other.name)));
        }
    }
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM record_issues WHERE record_id IN (SELECT id FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3)",
        [WORKSPACE, app, id],
    )?;
    tx.execute("DELETE FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3", [WORKSPACE, app, id])?;
    tx.execute("DELETE FROM collections WHERE workspace_id = ?1 AND app_id = ?2 AND id = ?3", [WORKSPACE, app, id])?;
    tx.commit()?;
    Ok(())
}

pub fn pinned_schema(conn: &Connection, owner: &str, collection: &str) -> Result<String> {
    collection_schema(conn, owner, collection)?.ok_or_else(|| HostError::NotFound(format!("no collection {collection}")))
}

// ---------- queries ----------

const MAX_FILTERS: usize = 8;
const MAX_SORTS: usize = 3;
const MAX_SEARCH_FIELDS: usize = 8;
const MAX_TERM: usize = 200;
const MAX_SUMMARIES: usize = 8;
pub const MAX_PAGE: u32 = 500;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    #[serde(default)]
    pub filter: Vec<Filter>,
    #[serde(default)]
    pub sort: Vec<Sort>,
    pub search: Option<Search>,
    /// Number fields to total over every match, not just this page.
    #[serde(default)]
    pub summarize: Vec<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Filter {
    pub field: String,
    pub op: String,
    #[serde(default)]
    pub value: Value,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sort {
    pub field: String,
    #[serde(default)]
    pub desc: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Search {
    pub fields: Vec<String>,
    pub term: String,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Summary {
    pub count: i64,
    pub sum: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct Page {
    pub records: Vec<Record>,
    pub total: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<std::collections::BTreeMap<String, Summary>>,
}

fn sql_value(v: &Value) -> Option<rusqlite::types::Value> {
    use rusqlite::types::Value as S;
    match v {
        Value::Bool(b) => Some(S::Integer(*b as i64)), // json_extract reads true/false as 1/0
        Value::Number(n) => Some(n.as_i64().map(S::Integer).unwrap_or_else(|| S::Real(n.as_f64().unwrap_or(0.0)))),
        Value::String(s) => Some(S::Text(s.clone())),
        _ => None,
    }
}

// The JSON types a value may equal. Without this, json_extract's 1 for true would equal the number 1,
// and a list's JSON would equal the same text.
fn same_type(v: &Value) -> &'static str {
    match v {
        Value::Bool(true) => "('true')",
        Value::Bool(false) => "('false')",
        Value::Number(_) => "('integer', 'real')",
        _ => "('text')",
    }
}

// Empty is null, missing, blank text or an empty list, as in packages/runtime/src/query.ts.
fn empty_sql(path: &str) -> (&'static str, Vec<rusqlite::types::Value>) {
    let sql = "(json_extract(values_json, ?) IS NULL OR json_extract(values_json, ?) = '' OR (json_type(values_json, ?) = 'array' AND json_array_length(values_json, ?) = 0))";
    (sql, vec![rusqlite::types::Value::Text(path.into()); 4])
}

/// A bounded, declarative query over one collection. Field names must be fields of the pinned
/// schema and every value is a bound parameter: nothing a caller sends becomes SQL text. The
/// semantics are packages/runtime/src/query.ts's; both run packages/protocol/fixtures/query-cases.json.
pub fn query_records(conn: &Connection, owner: &str, collection: &str, q: &Query) -> Result<Page> {
    use rusqlite::types::Value as S;
    let bad = |m: String| HostError::Invalid(format!("query: {m}"));
    if q.filter.len() > MAX_FILTERS || q.sort.len() > MAX_SORTS {
        return Err(bad(format!("at most {MAX_FILTERS} filters and {MAX_SORTS} sorts")));
    }
    let limit = q.limit.unwrap_or(100);
    if limit == 0 || limit > MAX_PAGE {
        return Err(bad(format!("limit is 1 to {MAX_PAGE}")));
    }
    let doc = crate::schemas::require(conn, &pinned_schema(conn, owner, collection)?)?;
    let field = |name: &str| {
        if !crate::schemas::is_field_name(name) {
            return Err(bad(format!("{name} isn't a field of this collection")));
        }
        crate::schemas::field(&doc, name).map(crate::schemas::field_type).ok_or_else(|| bad(format!("{name} isn't a field of this collection")))
    };
    let mut sql = String::from("FROM records WHERE workspace_id = ? AND app_id = ? AND collection_id = ?");
    let mut args: Vec<S> = vec![S::Text(WORKSPACE.into()), S::Text(owner.into()), S::Text(collection.into())];
    for f in &q.filter {
        let kind = field(&f.field)?;
        let path = format!("$.{}", f.field);
        let x = "json_extract(values_json, ?)";
        match (f.op.as_str(), &f.value) {
            ("empty", Value::Bool(want)) => {
                let (e, a) = empty_sql(&path);
                sql.push_str(&format!(" AND ({e}) = {}", *want as i64));
                args.extend(a);
            }
            ("empty", _) => return Err(bad("empty takes true or false".into())),
            ("contains", v) if kind == "array" => {
                let types = same_type(v);
                let v = sql_value(v).ok_or_else(|| bad("contains needs a text, number or true/false value".into()))?;
                sql.push_str(&format!(" AND EXISTS (SELECT 1 FROM json_each(records.values_json, ?) WHERE type IN {types} AND value = ?)"));
                args.extend([S::Text(path), v]);
            }
            ("contains", Value::String(s)) if kind == "string" => {
                sql.push_str(&format!(" AND instr(lower({x}), lower(?)) > 0"));
                args.extend([S::Text(path), S::Text(s.clone())]);
            }
            ("eq" | "ne", Value::Null) => {
                sql.push_str(&format!(" AND {x} IS {}NULL", if f.op == "ne" { "NOT " } else { "" }));
                args.push(S::Text(path));
            }
            ("eq", v) => {
                let types = same_type(v);
                let v = sql_value(v).ok_or_else(|| bad("eq compares with one plain value".into()))?;
                sql.push_str(&format!(" AND json_type(values_json, ?) IN {types} AND {x} = ?"));
                args.extend([S::Text(path.clone()), S::Text(path), v]);
            }
            ("ne", v) => {
                let types = same_type(v);
                let v = sql_value(v).ok_or_else(|| bad("ne compares with one plain value".into()))?;
                sql.push_str(&format!(" AND ({x} IS NULL OR json_type(values_json, ?) NOT IN {types} OR {x} != ?)"));
                args.extend([S::Text(path.clone()), S::Text(path.clone()), S::Text(path), v]);
            }
            // Numbers compare with numbers and text with text; anything else would lean on SQLite's
            // cross-type order, which the other host doesn't share.
            (op @ ("lt" | "lte" | "gt" | "gte"), v) if (matches!(kind, "integer" | "number") && v.is_number()) || (kind == "string" && v.is_string()) => {
                let sym = match op { "lt" => "<", "lte" => "<=", "gt" => ">", _ => ">=" };
                sql.push_str(&format!(" AND {x} {sym} ?"));
                args.extend([S::Text(path), sql_value(v).unwrap_or(S::Null)]);
            }
            (op, _) => return Err(bad(format!("{op} can't be used on {} ({kind}) with that value", f.field))),
        }
    }
    if let Some(search) = q.search.as_ref() {
        if search.fields.len() > MAX_SEARCH_FIELDS || search.term.chars().count() > MAX_TERM {
            return Err(bad(format!("search looks in at most {MAX_SEARCH_FIELDS} fields for up to {MAX_TERM} characters")));
        }
        for f in &search.fields {
            if field(f)? != "string" {
                return Err(bad(format!("search only looks in text fields; {f} isn't one")));
            }
        }
        if !search.term.is_empty() && !search.fields.is_empty() {
            let any: Vec<&str> = search.fields.iter().map(|_| "instr(lower(json_extract(values_json, ?)), lower(?)) > 0").collect();
            sql.push_str(&format!(" AND ({})", any.join(" OR ")));
            for f in &search.fields {
                args.extend([S::Text(format!("$.{f}")), S::Text(search.term.clone())]);
            }
        }
    }
    if q.summarize.len() > MAX_SUMMARIES {
        return Err(bad(format!("at most {MAX_SUMMARIES} summaries")));
    }
    for f in &q.summarize {
        if !matches!(field(f)?, "integer" | "number") {
            return Err(bad(format!("only number fields can be summed; {f} isn't one")));
        }
    }
    let total: i64 = conn.query_row(&format!("SELECT count(*) {sql}"), rusqlite::params_from_iter(args.iter()), |r| r.get(0))?;
    let summary = if q.summarize.is_empty() {
        None
    } else {
        let mut out = std::collections::BTreeMap::new();
        for f in &q.summarize {
            let x = "json_extract(values_json, ?)";
            let num = format!("CASE WHEN typeof({x}) IN ('integer', 'real') THEN {x} END");
            let mut a = vec![S::Text(format!("$.{f}")); 8];
            a.extend(args.iter().cloned());
            let s = conn.query_row(
                &format!("SELECT count({num}), sum({num}), min({num}), max({num}) {sql}"),
                rusqlite::params_from_iter(a.iter()),
                |r| Ok(Summary { count: r.get(0)?, sum: r.get(1)?, min: r.get(2)?, max: r.get(3)? }),
            )?;
            out.insert(f.clone(), s);
        }
        Some(out)
    };
    // Empty values sort last in either direction and tie with one another; then creation order and
    // id, so every page boundary is stable.
    let mut order = vec![];
    let mut order_args = vec![];
    for s in &q.sort {
        let dir = if s.desc { "DESC" } else { "ASC" };
        match s.field.as_str() {
            "createdAt" => order.push(format!("created_at {dir}")),
            "updatedAt" => order.push(format!("updated_at {dir}")),
            name => {
                let kind = field(name)?;
                if matches!(kind, "array" | "object") {
                    return Err(bad(format!("can't sort by {name} ({kind})")));
                }
                let path = format!("$.{name}");
                let (e, a) = empty_sql(&path);
                order.push(format!("{e} ASC"));
                order_args.extend(a.clone());
                order.push(format!("CASE WHEN {e} THEN NULL ELSE json_extract(values_json, ?) END {dir}"));
                order_args.extend(a);
                order_args.push(S::Text(path));
            }
        }
    }
    order.extend(["created_at".into(), "id".into()]);
    args.extend(order_args);
    args.extend([S::Integer(limit as i64), S::Integer(q.offset.unwrap_or(0) as i64)]);
    let mut stmt = conn.prepare(&format!("SELECT {RECORD_COLS} {sql} ORDER BY {} LIMIT ? OFFSET ?", order.join(", ")))?;
    let rows = stmt.query_map(rusqlite::params_from_iter(args.iter()), row_to_record)?;
    let records = rows.map(|r| parse_record(r?)).collect::<Result<_>>()?;
    Ok(Page { records, total, summary })
}

// ---------- assets ----------

/// An app may open an asset only if a record it can reach holds that asset in a field its
/// schema declares `asset-ref`. Knowing an asset's id is not enough.
pub fn asset_reachable(conn: &Connection, app: &str, asset: &str) -> Result<bool> {
    for c in list_collections(conn, app)? {
        let (owner, name) = resolve_collection(conn, app, &c.id)?;
        let doc = crate::schemas::require(conn, &c.schema)?;
        let mut stmt = conn.prepare(
            "SELECT values_json FROM records r WHERE r.workspace_id = ?1 AND r.app_id = ?2 AND r.collection_id = ?3
               AND EXISTS (SELECT 1 FROM json_tree(r.values_json) t WHERE t.atom = ?4)",
        )?;
        let hits: Vec<String> = stmt.query_map([WORKSPACE, owner.as_str(), name.as_str(), asset], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        for json in hits {
            let values: Value = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored record is corrupt: {e}")))?;
            if crate::schemas::asset_refs(&doc, &values).iter().any(|a| a == asset) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// A write may only reference assets the writing app can already open (imports are the host's job).
pub fn check_asset_refs(conn: &Connection, app: &str, schema: &str, values: &Value) -> Result<()> {
    let doc = crate::schemas::require(conn, schema)?;
    for asset in crate::schemas::asset_refs(&doc, values) {
        if !asset_reachable(conn, app, &asset)? {
            return Err(HostError::GrantMissing(format!("this app can't use file {asset}")));
        }
    }
    Ok(())
}


// ---------- schema migrations ----------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Incompatible {
    pub id: String,
    pub problems: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPreview {
    pub from: String,
    pub to: String,
    /// What exactly was previewed: owner, collection, both pins and every record's id and version.
    /// An approval is good for this fingerprint and nothing else.
    pub fingerprint: String,
    pub compatible: usize,
    pub incompatible: Vec<Incompatible>,
    pub changes: Vec<String>,
    pub can_proceed: bool,
}

/// `actor` is the app whose Data tab asked; filled-in values must not hand it, or the owner,
/// a file neither could open before.
fn plan_migration(conn: &Connection, actor: &str, owner: &str, collection: &str, target: &str) -> Result<(MigrationPreview, Vec<(String, i64, Value)>)> {
    let from = pinned_schema(conn, owner, collection)?;
    let (from_id, _) = crate::schemas::split_ref(&from).ok_or_else(|| HostError::Internal(format!("bad pin {from}")))?;
    let (to_id, _) = crate::schemas::split_ref(target).ok_or_else(|| HostError::Invalid(format!("{target} isn't an exact id@x.y.z")))?;
    if from_id != to_id {
        return Err(HostError::Invalid(format!("a collection can only move between versions of {from_id}; {to_id} is a different schema")));
    }
    if from == target {
        return Err(HostError::Invalid(format!("{collection} already uses {target}")));
    }
    let doc = crate::schemas::require(conn, target)?;
    let to_family = crate::schemas::family(target);
    if let Some((app, instance, family)) = families_required(conn, owner, collection)?.into_iter().find(|(.., f)| *f != to_family) {
        return Err(HostError::Invalid(format!("{instance} in {app} works with {family} data; moving {collection} to {target} would break it")));
    }
    let (mut compatible, mut incompatible, mut rewrites) = (0, vec![], vec![]);
    let mut filled: std::collections::BTreeMap<String, usize> = Default::default();
    let mut snapshot: Vec<(String, i64)> = vec![];
    for rec in list_records(conn, owner, collection)? {
        snapshot.push((rec.id.clone(), rec.version));
        // The only transformation: fill fields the target declares a default for. Nothing is dropped or renamed.
        let next = crate::schemas::apply_defaults(&doc, &rec.values);
        let mut problems = crate::schemas::describe(&crate::schemas::validate(&doc, &next));
        if problems.is_empty() {
            for asset in crate::schemas::asset_refs(&doc, &next) {
                if !asset_reachable(conn, owner, &asset)? || !asset_reachable(conn, actor, &asset)? {
                    problems = format!("file {asset} isn't one this app can open");
                    break;
                }
            }
        }
        if !problems.is_empty() {
            incompatible.push(Incompatible { id: rec.id, problems });
            continue;
        }
        compatible += 1;
        if next != rec.values {
            for k in next.as_object().into_iter().flat_map(|o| o.keys()).filter(|k| rec.values.get(k.as_str()).is_none()) {
                *filled.entry(k.clone()).or_default() += 1;
            }
            rewrites.push((rec.id, rec.version, next));
        }
    }
    let changes = filled.into_iter().map(|(k, n)| format!("fills {k} with its default in {n} record{}", if n == 1 { "" } else { "s" })).collect();
    let can_proceed = incompatible.is_empty();
    let fingerprint = digest(&serde_json::json!({ "owner": owner, "collection": collection, "from": from, "to": target, "records": snapshot }));
    Ok((MigrationPreview { from, to: target.to_owned(), fingerprint, compatible, incompatible, changes, can_proceed }, rewrites))
}

pub fn preview_migration(conn: &Connection, actor: &str, owner: &str, collection: &str, target: &str) -> Result<MigrationPreview> {
    plan_migration(conn, actor, owner, collection, target).map(|(p, _)| p)
}

/// Moves a collection to another version of its schema, all or nothing. `seen` is the preview
/// the person approved: if the plan worked out now differs at all (another pin, a record added
/// or edited meanwhile), nothing happens and they're asked to preview again.
pub fn migrate_collection(conn: &mut Connection, actor: &str, owner: &str, collection: &str, target: &str, seen: &MigrationPreview) -> Result<MigrationPreview> {
    let tx = conn.transaction()?;
    let (preview, rewrites) = plan_migration(&tx, actor, owner, collection, target)?;
    if preview.from != seen.from {
        return Err(HostError::VersionConflict(format!("{collection} now uses {}, not {}; preview again", preview.from, seen.from)));
    }
    if preview != *seen {
        return Err(HostError::VersionConflict(format!("{collection} changed since the preview; preview again")));
    }
    if !preview.can_proceed {
        return Err(HostError::Invalid(format!("{} record(s) don't fit {target}; nothing was changed", preview.incompatible.len())));
    }
    for (id, version, values) in &rewrites {
        let n = tx.execute(
            &format!("UPDATE records SET values_json = ?1, version = version + 1, updated_at = {NOW} WHERE id = ?2 AND version = ?3"),
            params![values.to_string(), id, version],
        )?;
        if n != 1 {
            return Err(HostError::VersionConflict(format!("record {id} changed during the migration; nothing was changed")));
        }
    }
    tx.execute(
        "DELETE FROM record_issues WHERE record_id IN (SELECT id FROM records WHERE workspace_id = ?1 AND app_id = ?2 AND collection_id = ?3)",
        [WORKSPACE, owner, collection],
    )?;
    tx.execute(
        &format!("UPDATE collections SET schema_id = ?1, updated_at = {NOW} WHERE workspace_id = ?2 AND app_id = ?3 AND id = ?4"),
        params![target, WORKSPACE, owner, collection],
    )?;
    tx.commit()?;
    Ok(preview)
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
        grants_needed(&graph(1), g).unwrap().into_iter().collect()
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
        let r2 = update_record(&c, "research", "research", "tasks", &r.id, &json!({ "title": "Read ch. 3", "status": "done" }), 1).unwrap();
        assert_eq!(r2.version, 2);
        // a second tab still holding version 1 loses
        let stale = update_record(&c, "research", "research", "tasks", &r.id, &json!({ "title": "x", "status": "todo" }), 1).unwrap_err();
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
            ("matter.task@1", json!({ "title": "", "status": "todo" })),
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

    pub fn commit_app(c: &mut Connection, app: &str, graph: Value, grants: &[&str]) -> Revision {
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
        let approved = grants_needed(&rev.graph, &wanted).unwrap().into_iter().collect();
        commit_revision(c, &rev, parent.as_deref(), &wanted, &approved).unwrap()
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
        create_record(&mut c, "b", "notes", "matter.note@1", &json!({ "content": "b's" })).unwrap();
        let try_commit = |c: &mut Connection, bindings: Value| {
            let parent = head(c, "a").unwrap().unwrap();
            let n = parent.graph["revision"].as_i64().unwrap() + 1;
            let rev = NewRevision { id: format!("a{n}"), app_id: "a".into(), parent_id: Some(parent.id.clone()), graph: notes_app("a", n, bindings), author: "user".into(), reason: "t".into() };
            let wanted = vec!["n:collection.write".to_string()];
            let approved = grants_needed(&rev.graph, &wanted).unwrap_or_default().into_iter().collect();
            commit_revision(c, &rev, Some(&parent.id), &wanted, &approved).map(|_| ())
        };
        assert!(try_commit(&mut c, json!({ "x": { "app": "ghost", "collection": "notes" } })).unwrap_err().to_string().contains("doesn't exist"));
        assert!(try_commit(&mut c, json!({ "x": { "app": "a", "collection": "notes" } })).unwrap_err().to_string().contains("its own app"));
        assert!(try_commit(&mut c, json!({ "notes": { "app": "b", "collection": "notes" } })).unwrap_err().to_string().contains("already has its own"));
        assert!(try_commit(&mut c, json!({ "x": { "app": "b" } })).unwrap_err().to_string().contains("needs an app and a collection"));
        assert!(try_commit(&mut c, json!({ "x": { "app": "b", "collection": "later" } })).unwrap_err().to_string().contains("has no collection"));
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
        assert_eq!(v, 6);
        let fk_errors: i64 = c.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0)).unwrap();
        assert_eq!(fk_errors, 0);
        migrate(&c).unwrap(); // and running it again changes nothing
        assert_eq!(list_records(&c, "research", "notes").unwrap().len(), 1);
    }
}
