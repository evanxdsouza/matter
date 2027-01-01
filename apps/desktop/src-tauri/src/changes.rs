//! Saving a whole change to an app: packages, data models, lists and the new graph, or none of it.
//! `run` does all of it inside one transaction and reports what it did. Checking is running it and
//! rolling back; applying is running it again and keeping it, so what a person approves and what
//! gets saved can't come from two different pieces of code.
//!
//! Nothing the page says about access is used. Grants are worked out here, from the contracts of the
//! blocks the new graph opens up into. The seal names the exact change, the version it was made for
//! and the access it was found to need; if any of them moves, the seal doesn't match and nothing is saved.
//!
//! What this doesn't vouch for: port types are matched in the page (`validateGraph`), and test results
//! are what the page reported. A wrong type can only make a block refuse its input; it can't add access.

use crate::db::{self, HostError, NewCollection, NewRevision, Result};
use crate::{components, packages, schemas};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

// The table keeps the name it was first saved under: people have data in it.
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS evolutions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  before_id TEXT NOT NULL REFERENCES revisions(id),
  after_id TEXT NOT NULL REFERENCES revisions(id),
  undoes TEXT REFERENCES evolutions(id),
  doc_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Staged {
    pub digest: String,
    pub manifest: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    pub app_id: String,
    pub base_id: String,
    pub request: String,
    pub summary: String,
    pub route: String,
    pub graph: Value,
    #[serde(default)]
    pub packages: Vec<Staged>,
    #[serde(default)]
    pub schemas: Vec<Value>,
    #[serde(default)]
    pub lists: Vec<NewCollection>,
    /// As the page saw them: kept for the history, not believed.
    #[serde(default)]
    pub tests: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undoes: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlsoUsed {
    pub package: String,
    pub app: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub seal: String,
    /// New access in words, as the native dialog will ask for it.
    pub access: Vec<String>,
    /// Access the app holds today and won't need any more.
    pub drops: Vec<String>,
    pub installs: Vec<String>,
    /// Other apps on an earlier version of something this brings. They stay on it.
    pub also_used: Vec<AlsoUsed>,
    #[serde(skip)]
    pub(crate) pending: Vec<String>,
}

fn bad<T>(why: impl std::fmt::Display) -> Result<T> {
    Err(HostError::Invalid(why.to_string()))
}

fn check_size(c: &Change) -> Result<()> {
    let chars = |s: &str, max: usize| !s.trim().is_empty() && s.chars().count() <= max;
    if !chars(&c.request, 4000) || !chars(&c.summary, 500) {
        return bad("a change needs a request of up to 4000 characters and a summary of up to 500");
    }
    // A route is the caller's own word for the kind of change. Only "undo" means anything here.
    let plain = !c.route.is_empty() && c.route.len() <= 32 && c.route.bytes().all(|b| b.is_ascii_lowercase());
    if !plain || (c.route == "undo") != c.undoes.is_some() {
        return bad("that isn't a kind of change Matter makes");
    }
    if c.packages.len() > 32 || c.schemas.len() > 4 || c.lists.len() > 4 {
        return bad("one change brings at most 32 packages, 4 kinds of record and 4 lists");
    }
    if c.graph.to_string().len() > 1_000_000 || c.tests.to_string().len() > 256_000 {
        return bad("that change is too large");
    }
    Ok(())
}

/// Everything in the graph points at something that's there. A block that was already broken in
/// `before` may stay as it is: a person can still change the rest of their app.
fn check_structure(tx: &Connection, graph: &Value, before: &Value) -> Result<()> {
    let empty = serde_json::Map::new();
    let instances = graph["instances"].as_object().unwrap_or(&empty);
    let mut contracts = BTreeMap::new();
    for (id, inst) in instances {
        let package = inst["package"].as_str().unwrap_or("");
        match packages::manifest(tx, package)? {
            Some(m) => drop(contracts.insert(id.as_str(), m)),
            None if before["instances"][id]["package"] == inst["package"] && !package.is_empty() => {}
            None => return bad(format!("{id} uses {package}, which isn't installed or part of this change")),
        }
    }
    let mut seen = BTreeSet::new();
    for e in graph["edges"].as_array().into_iter().flatten() {
        if !seen.insert(e["id"].as_str().unwrap_or("")) {
            return bad("two connections have the same id");
        }
        let end = |side: &str, dir: &str| -> Result<Option<Value>> {
            let (id, port) = (e[side]["instance"].as_str().unwrap_or(""), e[side]["port"].as_str().unwrap_or(""));
            if !instances.contains_key(id) {
                return bad(format!("a connection names {id}, which isn't in the app"));
            }
            let Some(m) = contracts.get(id) else { return Ok(None) };
            match m["ports"][dir].get(port) {
                Some(p) => Ok(Some(p["type"].clone())),
                None => bad(format!("{id} has no {port} to connect")),
            }
        };
        if let (Some(from), Some(to)) = (end("from", "outputs")?, end("to", "inputs")?) {
            if from != to {
                return bad(format!("a connection joins {from} to {to}"));
            }
        }
    }
    let mut shown = BTreeSet::new();
    for p in graph["layout"]["panels"].as_array().into_iter().flatten() {
        let id = p["instance"].as_str().unwrap_or("");
        if !instances.contains_key(id) || !shown.insert(id) {
            return bad(format!("the panel for {id} has no block, or there are two"));
        }
        if let Some(gate) = p["when"]["instance"].as_str().filter(|g| !instances.contains_key(*g)) {
            return bad(format!("the panel for {id} waits for {gate}, which isn't in the app"));
        }
    }
    Ok(())
}

/// Every capability every block in the opened-up graph declares: what the app needs, as read from
/// the contracts and not from the page.
fn capabilities(tx: &Connection, flat: &components::Flat) -> Result<Vec<String>> {
    let mut out = vec![];
    for (id, inst) in flat.graph["instances"].as_object().into_iter().flatten() {
        let Some(m) = packages::manifest(tx, inst["package"].as_str().unwrap_or(""))? else { continue };
        out.extend(m["capabilities"].as_array().into_iter().flatten().filter_map(Value::as_str).map(|c| format!("{id}:{c}")));
    }
    Ok(out)
}

fn also_used(tx: &Connection, c: &Change, installs: &[String]) -> Result<Vec<AlsoUsed>> {
    let mut out = vec![];
    for app in db::list_apps(tx)?.into_iter().filter(|a| a.id != c.app_id) {
        let Some(h) = db::head(tx, &app.id)? else { continue };
        let used: BTreeSet<&str> = h.graph["instances"].as_object().into_iter().flat_map(|i| i.values()).filter_map(|i| i["package"].as_str()).collect();
        for p in used {
            let id = p.split('@').next().unwrap_or("");
            if installs.iter().any(|n| n != p && n.split('@').next() == Some(id)) {
                out.push(AlsoUsed { package: p.to_owned(), app: app.name.clone() });
            }
        }
    }
    Ok(out)
}

/// Does the whole change in the caller's transaction. `approved` is what the person allowed; without
/// it this is a rehearsal, and the caller must roll back.
fn run(tx: &Connection, c: &Change, approved: Option<&BTreeSet<String>>, describe: impl Fn(&Connection, &str, &str) -> Option<String>) -> Result<(Report, db::Revision)> {
    check_size(c)?;
    let base = db::head(tx, &c.app_id)?.ok_or_else(|| HostError::NotFound(format!("no app {}", c.app_id)))?;
    if base.id != c.base_id {
        return Err(HostError::RevisionConflict("the app has changed since this was worked out".into()));
    }
    if let Some(u) = &c.undoes {
        let owner: Option<String> = tx.query_row("SELECT app_id FROM evolutions WHERE id = ?1", [u], |r| r.get(0)).optional()?;
        if owner.as_ref() != Some(&c.app_id) {
            return bad("there's no such change to undo in this app");
        }
        if tx.prepare("SELECT 1 FROM evolutions WHERE undoes = ?1")?.exists([u])? {
            return bad("that change has been undone already");
        }
    }
    for doc in &c.schemas {
        schemas::register(tx, doc, "user")?;
    }
    let before: BTreeSet<String> = packages::list(tx)?.into_iter().map(|p| p.key).collect();
    let brought = packages::install_all(tx, c.packages.iter().map(|p| (p.manifest.clone(), p.digest.clone())).collect(), "made here")?;
    for key in &brought {
        let mut used = false;
        for inst in c.graph["instances"].as_object().into_iter().flat_map(|i| i.values()) {
            used = used || components::contains(tx, inst["package"].as_str().unwrap_or(""), key)?;
        }
        if !used {
            return bad(format!("this change brings {key}, which the app wouldn't use"));
        }
    }
    let installs: Vec<String> = brought.into_iter().filter(|k| !before.contains(k)).collect();
    check_structure(tx, &c.graph, &base.graph)?;

    let flat = components::flatten(tx, &c.graph)?;
    let wanted = capabilities(tx, &flat)?;
    let needed = db::grants_needed(&flat.graph, &wanted)?;
    let pending = db::pending_grants(tx, &c.app_id, &needed)?;
    let words = |grants: &mut dyn Iterator<Item = &String>| -> Vec<String> {
        let lines: BTreeSet<String> = grants.filter_map(|g| describe(tx, &c.app_id, g)).collect();
        lines.into_iter().map(|l| l.trim_start_matches("• ").to_owned()).collect()
    };
    let held = db::grants(tx, &c.app_id)?;
    let report = Report {
        seal: db::digest(&json!({ "change": c, "needs": needed, "asks": pending, "installs": installs })),
        access: words(&mut pending.iter()),
        drops: words(&mut held.iter().filter(|g| !needed.contains(g))),
        also_used: also_used(tx, c, &installs)?,
        installs,
        pending,
    };

    let all = report.pending.iter().cloned().collect();
    let rev = NewRevision { id: uuid::Uuid::new_v4().to_string(), app_id: c.app_id.clone(), parent_id: Some(base.id.clone()), graph: c.graph.clone(), author: "user".into(), reason: c.summary.clone() };
    let made = db::commit_in(tx, &rev, Some(&base.id), &wanted, approved.unwrap_or(&all))?;
    for l in &c.lists {
        db::create_collection(tx, &c.app_id, &l.id, &l.name, &l.schema)?;
    }
    let doc = json!({
        "request": c.request, "summary": c.summary, "route": c.route, "installs": report.installs, "access": report.access, "drops": report.drops, "tests": c.tests,
        "lists": c.lists.iter().map(|l| &l.name).collect::<Vec<_>>(), "schemas": c.schemas.iter().map(|s| format!("{}@{}", s["id"].as_str().unwrap_or(""), s["version"].as_str().unwrap_or(""))).collect::<Vec<_>>(),
    });
    tx.execute(
        &format!("INSERT INTO evolutions (id, app_id, before_id, after_id, undoes, doc_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, {})", db::NOW),
        params![uuid::Uuid::new_v4().to_string(), c.app_id, base.id, made.id, c.undoes, doc.to_string()],
    )?;
    Ok((report, made))
}

/// A rehearsal: everything `apply` would do, then rolled back.
pub(crate) fn check(conn: &Connection, c: &Change, describe: impl Fn(&Connection, &str, &str) -> Option<String>) -> Result<Report> {
    let tx = conn.unchecked_transaction()?; // dropped without a commit, so it all goes
    Ok(run(&tx, c, None, describe)?.0)
}

/// `check`, refused unless it comes out exactly as it did when the person looked at it.
pub(crate) fn recheck(conn: &Connection, c: &Change, seal: &str, describe: impl Fn(&Connection, &str, &str) -> Option<String>) -> Result<Report> {
    let report = check(conn, c, describe)?;
    if report.seal != seal {
        return Err(HostError::VersionConflict("this isn't the change that was reviewed, or what it needs has changed".into()));
    }
    Ok(report)
}

/// All of it or none of it. `approved` is what the person said yes to in the native dialog.
pub(crate) fn apply(conn: &Connection, c: &Change, seal: &str, approved: &BTreeSet<String>, describe: impl Fn(&Connection, &str, &str) -> Option<String>) -> Result<db::Revision> {
    let tx = conn.unchecked_transaction()?;
    let (report, made) = run(&tx, c, Some(approved), describe)?;
    if report.seal != seal {
        return Err(HostError::VersionConflict("this isn't the change that was reviewed, or what it needs has changed".into()));
    }
    tx.commit()?;
    Ok(made)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Past {
    pub id: String,
    pub before_id: String,
    pub after_id: String,
    pub undoes: Option<String>,
    pub undone: bool,
    pub created_at: String,
    #[serde(flatten)]
    pub doc: Value,
}

/// The newest hundred changes of one app.
pub(crate) fn history(conn: &Connection, app: &str) -> Result<Vec<Past>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.before_id, e.after_id, e.undoes, e.created_at, e.doc_json, EXISTS (SELECT 1 FROM evolutions u WHERE u.undoes = e.id)
         FROM evolutions e JOIN revisions r ON r.id = e.after_id WHERE e.app_id = ?1 ORDER BY r.number DESC LIMIT 100",
    )?;
    let rows = stmt.query_map([app], |r| Ok((Past { id: r.get(0)?, before_id: r.get(1)?, after_id: r.get(2)?, undoes: r.get(3)?, created_at: r.get(4)?, undone: r.get(6)?, doc: Value::Null }, r.get::<_, String>(5)?)))?;
    rows.map(|row| {
        let (mut past, json) = row?;
        past.doc = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored change {} is corrupt: {e}", past.id)))?;
        Ok(past)
    })
    .collect()
}
