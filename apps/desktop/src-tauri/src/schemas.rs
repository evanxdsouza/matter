//! Record schemas (matter/schema/v1) and the registry that holds them. The host is the
//! authority: this mirrors packages/protocol/src/data.ts line for line in what it accepts, and
//! both run packages/protocol/fixtures/data-cases.json. Nothing here knows any domain.
//! Every installed `id@version` is immutable; collections pin one exact version.

use crate::db::{self, HostError, Result, NOW, WORKSPACE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{Map, Value};

pub const API: &str = "matter/schema/v1";
const SCHEMA_BYTES: usize = 64 * 1024;
const DEPTH: usize = 8;
const NODES: usize = 256;
const ENUM_VALUES: usize = 100;
pub const RECORD_BYTES: usize = 256 * 1024;
const ARRAY_ITEMS: usize = 10_000;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS schemas (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  digest TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  owner TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id, version)
);";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Problem {
    pub path: String,
    pub message: String,
}

pub fn describe(problems: &[Problem]) -> String {
    problems.iter().map(|p| if p.path.is_empty() { p.message.clone() } else { format!("{} {}", p.path.trim_start_matches('/'), p.message) }).collect::<Vec<_>>().join("; ")
}

const TYPES: [&str; 6] = ["string", "integer", "number", "boolean", "array", "object"];
const FORMATS: [&str; 4] = ["date", "date-time", "record-ref", "asset-ref"];

fn allowed_keys(base: &str) -> &'static [&'static str] {
    match base {
        "string" => &["enum", "minLength", "maxLength", "format"],
        "integer" | "number" => &["enum", "minimum", "maximum"],
        "array" => &["items", "minItems", "maxItems"],
        "object" => &["properties", "required", "additionalProperties"],
        _ => &[],
    }
}

/// (base type, nullable) of a node that passed `check_node`.
fn type_of(node: &Value) -> (&str, bool) {
    match &node["type"] {
        Value::Array(t) => (t[0].as_str().unwrap_or(""), true),
        t => (t.as_str().unwrap_or(""), false),
    }
}

pub fn is_id(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    s.len() <= 128
        && parts.len() >= 2
        && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
}

pub fn is_field_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 64 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_')
}

fn semver(s: &str) -> Option<(u64, u64, u64)> {
    let mut it = s.split('.').map(|p| if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) { p.parse().ok() } else { None });
    let v = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(v)
}

/// "acme.task@1.4.0" → ("acme.task", "1.4.0").
pub fn split_ref(r: &str) -> Option<(&str, &str)> {
    let (id, v) = r.rsplit_once('@')?;
    (is_id(id) && semver(v).is_some()).then_some((id, v))
}

/// The family "acme.task@1" that an exact ref belongs to.
pub fn family(r: &str) -> String {
    match split_ref(r) {
        Some((id, v)) => format!("{id}@{}", v.split('.').next().unwrap_or("")),
        None => r.to_owned(),
    }
}

pub fn is_family(r: &str) -> bool {
    r.rsplit_once('@').is_some_and(|(id, m)| is_id(id) && !m.is_empty() && m.bytes().all(|b| b.is_ascii_digit()))
}

fn real_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let num = |r: std::ops::Range<usize>| s.get(r).filter(|p| p.bytes().all(|c| c.is_ascii_digit())).and_then(|p| p.parse::<u32>().ok());
    let (Some(y), Some(m), Some(d)) = (num(0..4), num(5..7), num(8..10)) else { return false };
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    (1..=12).contains(&m) && d >= 1 && d <= days[(m - 1) as usize]
}

// YYYY-MM-DDTHH:MM[:SS[.f{1,9}]][Z|±HH:MM], the same shape as DATE_TIME in data.ts.
fn date_time(s: &str) -> bool {
    let Some((date, rest)) = s.split_once('T') else { return false };
    if !real_date(date) {
        return false;
    }
    let digits = |p: &str, n: usize| p.len() == n && p.bytes().all(|c| c.is_ascii_digit());
    let hm = |p: &str| p.len() == 5 && p.as_bytes()[2] == b':' && digits(&p[..2], 2) && digits(&p[3..], 2) && &p[..2] <= "23" && &p[3..] <= "59";
    let (time, zone) = match rest.find(['Z', '+', '-']) {
        Some(i) => rest.split_at(i),
        None => (rest, ""),
    };
    let zone_ok = zone.is_empty() || zone == "Z" || (zone.len() == 6 && hm(&zone[1..]));
    let time_ok = match time.len() {
        5 => hm(time),
        8 => hm(&time[..5]) && time.as_bytes()[5] == b':' && digits(&time[6..], 2) && &time[6..] <= "59",
        n if (10..=18).contains(&n) => {
            hm(&time[..5]) && time.as_bytes()[5] == b':' && digits(&time[6..8], 2) && &time[6..8] <= "59" && time.as_bytes()[8] == b'.' && digits(&time[9..], n - 9)
        }
        _ => false,
    };
    zone_ok && time_ok
}

fn format_ok(format: &str, s: &str) -> bool {
    match format {
        "date" => real_date(s),
        "date-time" => date_time(s),
        _ => !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-')),
    }
}

fn is_whole(v: &Value) -> bool {
    v.is_i64() || v.is_u64() || v.as_f64().is_some_and(|f| f.fract() == 0.0)
}

fn same_scalar(a: &Value, b: &Value) -> bool {
    match (a.as_f64(), b.as_f64()) {
        (Some(x), Some(y)) => x == y,
        _ => a == b,
    }
}

fn validate_node(node: &Value, value: &Value, path: &str, out: &mut Vec<Problem>) {
    let mut bad = |m: String| out.push(Problem { path: path.to_owned(), message: m });
    let (base, nullable) = type_of(node);
    if value.is_null() {
        if !nullable {
            bad("must not be empty".into());
        }
        return;
    }
    let num = |k: &str| node.get(k).and_then(Value::as_f64);
    match base {
        "string" => {
            let Some(s) = value.as_str() else { return bad("must be text".into()) };
            let len = s.chars().count() as f64;
            if let Some(min) = num("minLength").filter(|m| len < *m) {
                bad(if min == 1.0 { "is required".into() } else { format!("needs at least {min} characters") });
            }
            if let Some(max) = num("maxLength").filter(|m| len > *m) {
                bad(format!("must be at most {max} characters"));
            }
            if let Some(f) = node.get("format").and_then(Value::as_str).filter(|f| !format_ok(f, s)) {
                bad(format!("must be a valid {f}"));
            }
        }
        "integer" | "number" => {
            let Some(n) = value.as_f64() else { return bad("must be a number".into()) };
            if base == "integer" && !is_whole(value) {
                return bad("must be a whole number".into());
            }
            if let Some(min) = num("minimum").filter(|m| n < *m) {
                bad(format!("must be at least {min}"));
            }
            if let Some(max) = num("maximum").filter(|m| n > *m) {
                bad(format!("must be at most {max}"));
            }
        }
        "boolean" => {
            if !value.is_boolean() {
                return bad("must be true or false".into());
            }
        }
        "array" => {
            let Some(items) = value.as_array() else { return bad("must be a list".into()) };
            let max = num("maxItems").map_or(ARRAY_ITEMS, |m| (m as usize).min(ARRAY_ITEMS));
            if let Some(min) = num("minItems").filter(|m| (items.len() as f64) < *m) {
                bad(format!("needs at least {min} items"));
            }
            if items.len() > max {
                return bad(format!("must have at most {max} items"));
            }
            for (i, item) in items.iter().enumerate() {
                validate_node(&node["items"], item, &format!("{path}/{i}"), out);
            }
        }
        "object" => {
            let Some(obj) = value.as_object() else { return bad("must be an object".into()) };
            let props = node.get("properties").and_then(Value::as_object);
            for key in node.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                if !obj.contains_key(key) {
                    out.push(Problem { path: format!("{path}/{key}"), message: "is required".into() });
                }
            }
            for (key, v) in obj {
                match props.and_then(|p| p.get(key)) {
                    Some(child) => validate_node(child, v, &format!("{path}/{key}"), out),
                    None if node.get("additionalProperties") == Some(&Value::Bool(false)) => {
                        out.push(Problem { path: format!("{path}/{key}"), message: "is not a field of this schema".into() })
                    }
                    None => {}
                }
            }
        }
        _ => {}
    }
    if let Some(e) = node.get("enum").and_then(Value::as_array) {
        if !e.iter().any(|x| same_scalar(x, value)) {
            let list: Vec<String> = e.iter().map(Value::to_string).collect();
            out.push(Problem { path: path.to_owned(), message: format!("must be one of {}", list.join(", ")) });
        }
    }
}

fn is_count(v: &Value) -> bool {
    is_whole(v) && v.as_f64().is_some_and(|f| f >= 0.0)
}

fn check_node(node: &Value, path: &str, depth: usize, nodes: &mut usize, out: &mut Vec<Problem>) {
    let bad = |out: &mut Vec<Problem>, at: String, m: String| out.push(Problem { path: at, message: m });
    *nodes += 1;
    if *nodes > NODES {
        return bad(out, path.into(), format!("schema has more than {NODES} fields"));
    }
    if depth > DEPTH {
        return bad(out, path.into(), format!("schema nests deeper than {DEPTH} levels"));
    }
    let Some(obj) = node.as_object() else { return bad(out, path.into(), "must be an object".into()) };
    let (base, type_ok) = match obj.get("type") {
        Some(Value::String(t)) => (t.as_str(), TYPES.contains(&t.as_str())),
        Some(Value::Array(t)) => {
            let b = t.first().and_then(Value::as_str).unwrap_or("");
            (b, t.len() == 2 && t[1] == "null" && TYPES.contains(&b))
        }
        _ => ("", false),
    };
    if !type_ok {
        return bad(out, path.into(), "type must be one of string, integer, number, boolean, object, array, optionally with \"null\"".into());
    }
    for k in obj.keys() {
        if !["type", "title", "description", "default"].contains(&k.as_str()) && !allowed_keys(base).contains(&k.as_str()) {
            bad(out, format!("{path}/{k}"), format!("\"{k}\" isn't supported for {base} fields"));
        }
    }
    if obj.get("title").is_some_and(|t| t.as_str().map_or(true, |s| s.encode_utf16().count() > 80)) {
        bad(out, path.into(), "title must be text up to 80 characters".into());
    }
    if obj.get("description").is_some_and(|t| t.as_str().map_or(true, |s| s.encode_utf16().count() > 2000)) {
        bad(out, path.into(), "description must be text up to 2000 characters".into());
    }
    for k in ["minLength", "maxLength", "minItems", "maxItems"] {
        if obj.get(k).is_some_and(|v| !is_count(v)) {
            bad(out, format!("{path}/{k}"), format!("{k} must be a whole number of 0 or more"));
        }
    }
    for k in ["minimum", "maximum"] {
        if obj.get(k).is_some_and(|v| !v.is_number()) {
            bad(out, format!("{path}/{k}"), format!("{k} must be a number"));
        }
    }
    for (lo, hi) in [("minLength", "maxLength"), ("minimum", "maximum"), ("minItems", "maxItems")] {
        if let (Some(a), Some(b)) = (obj.get(lo).and_then(Value::as_f64), obj.get(hi).and_then(Value::as_f64)) {
            if a > b {
                bad(out, path.into(), format!("{lo} is larger than {hi}"));
            }
        }
    }
    if obj.get("format").is_some_and(|f| !f.as_str().is_some_and(|f| FORMATS.contains(&f))) {
        bad(out, format!("{path}/format"), format!("format must be one of {}", FORMATS.join(", ")));
    }
    if let Some(e) = obj.get("enum") {
        let at = format!("{path}/enum");
        match e.as_array() {
            Some(e) if !e.is_empty() && e.len() <= ENUM_VALUES => {
                let typed = e.iter().all(|v| if base == "string" { v.is_string() } else { v.is_number() && (base != "integer" || is_whole(v)) });
                if !typed {
                    bad(out, at, format!("enum values must be {base} values"));
                } else if e.iter().enumerate().any(|(i, a)| e[..i].iter().any(|b| same_scalar(a, b))) {
                    bad(out, at, "enum values must be unique".into());
                }
            }
            _ => bad(out, at, format!("enum must list 1 to {ENUM_VALUES} values")),
        }
    }
    if base == "array" {
        match obj.get("items") {
            Some(items) => check_node(items, &format!("{path}/items"), depth + 1, nodes, out),
            None => bad(out, path.into(), "a list needs items".into()),
        }
    }
    if base == "object" {
        match obj.get("properties").and_then(Value::as_object) {
            None => bad(out, format!("{path}/properties"), "an object needs properties".into()),
            Some(props) => {
                for (k, child) in props {
                    let at = format!("{path}/properties/{k}");
                    if !is_field_name(k) {
                        bad(out, at.clone(), "field names start with a letter and use letters, digits and _".into());
                    }
                    check_node(child, &at, depth + 1, nodes, out);
                }
                if let Some(req) = obj.get("required") {
                    let ok = req.as_array().is_some_and(|r| {
                        r.iter().enumerate().all(|(i, x)| x.as_str().is_some_and(|s| props.contains_key(s)) && !r[..i].contains(x))
                    });
                    if !ok {
                        bad(out, format!("{path}/required"), "required must list distinct fields of this object".into());
                    }
                }
            }
        }
        if obj.get("additionalProperties").is_some_and(|v| !v.is_boolean()) {
            bad(out, format!("{path}/additionalProperties"), "additionalProperties must be true or false".into());
        }
    }
    if let Some(d) = obj.get("default") {
        if out.is_empty() {
            let mut inner = vec![];
            validate_node(node, d, path, &mut inner);
            if let Some(p) = inner.first() {
                bad(out, format!("{path}/default"), format!("default {}", p.message));
            }
        }
    }
}

/// Problems with a whole schema document. Empty means it can be registered.
pub fn check_definition(doc: &Value) -> Vec<Problem> {
    let one = |p: &str, m: String| vec![Problem { path: p.into(), message: m }];
    let Some(obj) = doc.as_object() else { return one("", "a schema must be an object".into()) };
    if doc.to_string().len() > SCHEMA_BYTES {
        return one("", format!("a schema is at most {} KB", SCHEMA_BYTES / 1024));
    }
    let mut out = vec![];
    let mut bad = |p: &str, m: &str| out.push(Problem { path: p.into(), message: m.into() });
    for k in obj.keys() {
        if !["apiVersion", "id", "version", "title", "description", "definition"].contains(&k.as_str()) {
            bad(&format!("/{k}"), &format!("\"{k}\" isn't part of a schema document"));
        }
    }
    if doc["apiVersion"] != API {
        bad("/apiVersion", "must be matter/schema/v1");
    }
    if !doc["id"].as_str().is_some_and(is_id) {
        bad("/id", "must be a dotted lowercase name like acme.task");
    }
    if !doc["version"].as_str().is_some_and(|v| semver(v).is_some()) {
        bad("/version", "must be x.y.z");
    }
    if !doc["title"].as_str().is_some_and(|t| (1..=80).contains(&t.encode_utf16().count())) {
        bad("/title", "must be 1 to 80 characters");
    }
    if obj.get("description").is_some_and(|d| d.as_str().map_or(true, |s| s.encode_utf16().count() > 2000)) {
        bad("/description", "must be text up to 2000 characters");
    }
    match obj.get("definition") {
        Some(d) if d.get("type") == Some(&Value::from("object")) => check_node(d, "/definition", 1, &mut 0, &mut out),
        _ => out.push(Problem { path: "/definition".into(), message: "must be an object schema".into() }),
    }
    out
}

/// Problems with a record's values against a registered (already checked) schema document.
pub fn validate(doc: &Value, values: &Value) -> Vec<Problem> {
    if values.to_string().len() > RECORD_BYTES {
        return vec![Problem { path: String::new(), message: "record is too large".into() }];
    }
    let mut out = vec![];
    validate_node(&doc["definition"], values, "", &mut out);
    out
}

/// Fills missing fields that declare a default, at every level of present objects.
pub fn apply_defaults(doc: &Value, values: &Value) -> Value {
    fn fill(node: &Value, v: &Value) -> Value {
        let (Some(props), Some(obj)) = (node.get("properties").and_then(Value::as_object), v.as_object()) else { return v.clone() };
        let mut out: Map<String, Value> = obj.clone();
        for (k, child) in props {
            match (out.get(k).cloned(), child.get("default")) {
                (None, Some(d)) => {
                    out.insert(k.clone(), d.clone());
                }
                (Some(present), _) => {
                    out.insert(k.clone(), fill(child, &present));
                }
                _ => {}
            }
        }
        Value::Object(out)
    }
    fill(&doc["definition"], values)
}

/// Every string a record holds in a field declared `format: asset-ref`.
pub fn asset_refs(doc: &Value, values: &Value) -> Vec<String> {
    fn walk(node: &Value, v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) if node.get("format") == Some(&Value::from("asset-ref")) => out.push(s.clone()),
            Value::Array(items) => items.iter().for_each(|i| walk(&node["items"], i, out)),
            Value::Object(obj) => {
                for (k, child) in obj {
                    if let Some(n) = node.get("properties").and_then(|p| p.get(k)) {
                        walk(n, child, out);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = vec![];
    walk(&doc["definition"], values, &mut out);
    out
}

/// A top-level field's schema node, for queries.
pub fn field<'a>(doc: &'a Value, name: &str) -> Option<&'a Value> {
    doc["definition"]["properties"].get(name)
}

pub fn field_type(node: &Value) -> &str {
    type_of(node).0
}

// ---------- registry ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Registered {
    #[serde(rename = "ref")]
    pub reference: String,
    pub owner: String,
    pub digest: String,
    pub doc: Value,
    pub used_by: Vec<String>,
}

/// Who may hold an id: `matter.*` is reserved for Matter itself, a package owns its own id's
/// namespace, a person may name anything else. All versions of one id share one owner.
fn may_own(owner: &str, id: &str) -> bool {
    if id.starts_with("matter.") {
        return owner == "matter";
    }
    match owner.strip_prefix("package:") {
        Some(pkg) => id == pkg || id.starts_with(&format!("{pkg}.")),
        None => owner == "user",
    }
}

pub fn register(conn: &Connection, doc: &Value, owner: &str) -> Result<String> {
    let problems = check_definition(doc);
    if !problems.is_empty() {
        return Err(HostError::Invalid(format!("not a valid schema: {}", describe(&problems))));
    }
    let (id, version) = (doc["id"].as_str().unwrap_or(""), doc["version"].as_str().unwrap_or(""));
    let reference = format!("{id}@{version}");
    if !may_own(owner, id) {
        return Err(HostError::GrantDenied(format!("{owner} can't define {id}; that name belongs to someone else")));
    }
    let holder: Option<String> =
        conn.query_row("SELECT owner FROM schemas WHERE workspace_id = ?1 AND id = ?2 LIMIT 1", [WORKSPACE, id], |r| r.get(0)).optional()?;
    if holder.as_deref().is_some_and(|h| h != owner) {
        return Err(HostError::GrantDenied(format!("{id} belongs to {}", holder.unwrap_or_default())));
    }
    let digest = db::digest(doc);
    let existing: Option<String> =
        conn.query_row("SELECT digest FROM schemas WHERE workspace_id = ?1 AND id = ?2 AND version = ?3", [WORKSPACE, id, version], |r| r.get(0)).optional()?;
    match existing {
        Some(d) if d == digest => {}
        Some(_) => return Err(HostError::VersionConflict(format!("{reference} already exists with different fields; give the change a new version"))),
        None => {
            conn.execute(
                &format!("INSERT INTO schemas (workspace_id, id, version, digest, doc_json, owner, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, {NOW})"),
                params![WORKSPACE, id, version, digest, doc.to_string(), owner],
            )?;
        }
    }
    Ok(reference)
}

pub fn get(conn: &Connection, reference: &str) -> Result<Option<Value>> {
    let Some((id, version)) = split_ref(reference) else { return Ok(None) };
    let json: Option<String> =
        conn.query_row("SELECT doc_json FROM schemas WHERE workspace_id = ?1 AND id = ?2 AND version = ?3", [WORKSPACE, id, version], |r| r.get(0)).optional()?;
    json.map(|j| serde_json::from_str(&j).map_err(|e| HostError::Internal(format!("stored schema {reference} is corrupt: {e}")))).transpose()
}

pub fn require(conn: &Connection, reference: &str) -> Result<Value> {
    get(conn, reference)?.ok_or_else(|| HostError::NotFound(format!("no schema {reference}")))
}

/// The newest registered version in a family ("acme.task@1"), if any.
pub fn newest(conn: &Connection, family_ref: &str) -> Result<Option<String>> {
    let Some((id, major)) = family_ref.rsplit_once('@') else { return Ok(None) };
    let mut stmt = conn.prepare("SELECT version FROM schemas WHERE workspace_id = ?1 AND id = ?2")?;
    let versions: Vec<String> = stmt.query_map([WORKSPACE, id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(versions.into_iter().filter(|v| v.split('.').next() == Some(major)).max_by_key(|v| semver(v)).map(|v| format!("{id}@{v}")))
}

fn used_by(conn: &Connection, reference: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT app_id || '/' || id FROM collections WHERE workspace_id = ?1 AND schema_id = ?2 ORDER BY 1")?;
    let rows = stmt.query_map([WORKSPACE, reference], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// Installed packages that need `reference` because it's the last registered version of a
/// family they require. Another version of the same family would do just as well.
fn needed_by(conn: &Connection, reference: &str) -> Result<Vec<String>> {
    let fam = family(reference);
    let (id, _) = split_ref(reference).unwrap_or((reference, ""));
    let mut stmt = conn.prepare("SELECT id || '@' || version FROM schemas WHERE workspace_id = ?1 AND id = ?2")?;
    let siblings: Vec<String> = stmt.query_map([WORKSPACE, id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    if siblings.iter().any(|s| s != reference && family(s) == fam) {
        return Ok(vec![]);
    }
    Ok(crate::packages::list(conn)?
        .into_iter()
        .filter(|p| crate::packages::required_families(&p.manifest).contains(&fam))
        .map(|p| format!("{} (needs {fam})", p.key))
        .collect())
}

pub fn list(conn: &Connection) -> Result<Vec<Registered>> {
    let mut stmt = conn.prepare("SELECT id, version, owner, digest, doc_json FROM schemas WHERE workspace_id = ?1 ORDER BY id, created_at")?;
    let rows: Vec<(String, String, String, String, String)> =
        stmt.query_map([WORKSPACE], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<rusqlite::Result<_>>()?;
    rows.into_iter()
        .map(|(id, version, owner, digest, json)| {
            let reference = format!("{id}@{version}");
            let doc = serde_json::from_str(&json).map_err(|e| HostError::Internal(format!("stored schema {reference} is corrupt: {e}")))?;
            let mut users = used_by(conn, &reference)?;
            users.extend(needed_by(conn, &reference)?);
            Ok(Registered { used_by: users, reference, owner, digest, doc })
        })
        .collect()
}

/// Packages still installed that ship this exact version.
fn provided_by(conn: &Connection, reference: &str) -> Result<Vec<String>> {
    Ok(crate::packages::list(conn)?
        .into_iter()
        .filter(|p| {
            p.manifest["data"]["provides"].as_array().is_some_and(|docs| docs.iter().any(|d| format!("{}@{}", d["id"].as_str().unwrap_or(""), d["version"].as_str().unwrap_or("")) == reference))
        })
        .map(|p| p.key)
        .collect())
}

/// Removes one unused version. Matter's own, and any a collection or installed package needs, stay.
pub fn delete(conn: &Connection, reference: &str) -> Result<()> {
    let (id, version) = split_ref(reference).ok_or_else(|| HostError::Invalid(format!("{reference} isn't an exact id@x.y.z")))?;
    if id.starts_with("matter.") {
        return Err(HostError::Invalid(format!("{reference} ships with Matter and can't be removed")));
    }
    let users = used_by(conn, reference)?;
    if !users.is_empty() {
        return Err(HostError::Invalid(format!("{reference} is used by {}; migrate or delete those collections first", users.join(", "))));
    }
    let pkgs = provided_by(conn, reference)?;
    if !pkgs.is_empty() {
        return Err(HostError::Invalid(format!("{reference} comes with {}; uninstall that first", pkgs.join(", "))));
    }
    let needing = needed_by(conn, reference)?;
    if !needing.is_empty() {
        return Err(HostError::Invalid(format!("{reference} is the last version {} can use: {}; uninstall it or add another version first", if needing.len() == 1 { "an installed package" } else { "installed packages" }, needing.join(", "))));
    }
    if conn.execute("DELETE FROM schemas WHERE workspace_id = ?1 AND id = ?2 AND version = ?3", [WORKSPACE, id, version])? == 0 {
        return Err(HostError::NotFound(format!("no schema {reference}")));
    }
    Ok(())
}

/// The built-in blocks' data models, bundled as plain schema documents next to those blocks.
pub const BUILTIN: [&str; 3] =
    [include_str!("../../src/schemas/matter.source.json"), include_str!("../../src/schemas/matter.note.json"), include_str!("../../src/schemas/matter.task.json")];

pub fn seed_builtins(conn: &Connection) -> Result<()> {
    for text in BUILTIN {
        let doc: Value = serde_json::from_str(text).map_err(|e| HostError::Internal(format!("bundled schema is corrupt: {e}")))?;
        register(conn, &doc, "matter")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixtures() -> Value {
        serde_json::from_str(include_str!("../../../../packages/protocol/fixtures/data-cases.json")).unwrap()
    }

    // The renderer runs these same cases (packages/protocol/test/data.test.ts).
    #[test]
    fn shared_fixtures_agree() {
        let f = fixtures();
        for c in f["schemas"].as_array().unwrap() {
            let problems = check_definition(&c["doc"]);
            assert_eq!(problems.is_empty(), c["valid"].as_bool().unwrap(), "{}: {problems:?}", c["name"]);
        }
        for group in f["records"].as_array().unwrap() {
            assert!(check_definition(&group["schema"]).is_empty());
            for (i, c) in group["cases"].as_array().unwrap().iter().enumerate() {
                let problems = validate(&group["schema"], &c["values"]);
                assert_eq!(problems.is_empty(), c["valid"].as_bool().unwrap(), "case {i} {}: {problems:?}", c["values"]);
            }
        }
        assert_eq!(db::digest(&f["digest"]["doc"]), f["digest"]["expected"].as_str().unwrap());
    }

    #[test]
    fn the_bundled_schemas_are_valid() {
        for text in BUILTIN {
            let doc: Value = serde_json::from_str(text).unwrap();
            assert!(check_definition(&doc).is_empty(), "{doc}");
        }
    }

    #[test]
    fn versions_are_immutable_and_names_are_owned() {
        let c = db::tests::mem();
        let doc = fixtures()["records"][0]["schema"].clone();
        assert_eq!(register(&c, &doc, "user").unwrap(), "student.assignment@1.0.0");
        register(&c, &doc, "user").unwrap(); // same bytes: fine
        let mut changed = doc.clone();
        changed["title"] = json!("Homework");
        assert_eq!(register(&c, &changed, "user").unwrap_err().code(), "VERSION_CONFLICT");
        // Nobody else may add versions to an id they don't own, and nobody but Matter touches matter.*.
        changed["version"] = json!("1.1.0");
        assert_eq!(register(&c, &changed, "package:student").unwrap_err().code(), "GRANT_DENIED");
        let mut hijack = doc.clone();
        hijack["id"] = json!("matter.note");
        hijack["version"] = json!("9.0.0");
        assert_eq!(register(&c, &hijack, "user").unwrap_err().code(), "GRANT_DENIED");
        let mut squat = doc.clone();
        squat["id"] = json!("other.thing");
        assert_eq!(register(&c, &squat, "package:acme.planner").unwrap_err().code(), "GRANT_DENIED");
        register(&c, &changed, "user").unwrap();
        assert_eq!(newest(&c, "student.assignment@1").unwrap().as_deref(), Some("student.assignment@1.1.0"));
    }

    #[test]
    fn a_used_version_cannot_be_deleted() {
        let mut c = db::tests::mem();
        let doc = fixtures()["records"][0]["schema"].clone();
        register(&c, &doc, "user").unwrap();
        db::tests::commit_app(&mut c, "planner", json!({ "schemaVersion": 1, "appId": "planner", "revision": 1, "instances": {}, "edges": [], "layout": { "panels": [] } }), &[]);
        db::create_collection(&mut c, "planner", "assignments", "Assignments", "student.assignment@1.0.0").unwrap();
        assert!(delete(&c, "student.assignment@1.0.0").unwrap_err().to_string().contains("planner/assignments"));
        assert_eq!(delete(&c, "matter.note@1.0.0").unwrap_err().code(), "INVALID");
        db::delete_collection(&mut c, "planner", "assignments").unwrap();
        delete(&c, "student.assignment@1.0.0").unwrap();
        assert!(get(&c, "student.assignment@1.0.0").unwrap().is_none());
    }

    #[test]
    fn date_times_follow_the_documented_shape() {
        for ok in ["2027-01-31T00:00", "2027-01-31T23:59:59", "2027-01-31T23:59:59.5Z", "2027-01-31T08:00-04:30"] {
            assert!(date_time(ok), "{ok}");
        }
        for bad in ["2027-01-31", "2027-01-31T7:00", "2027-02-30T10:00", "2027-01-31T10:00+5", "2027-01-31T10:00:60"] {
            assert!(!date_time(bad), "{bad}");
        }
    }

    #[test]
    fn defaults_and_asset_refs_follow_the_schema() {
        let doc = fixtures()["records"][0]["schema"].clone();
        let filled = apply_defaults(&doc, &json!({ "title": "x", "subject": "y", "file": "a1" }));
        assert_eq!(filled["completed"], json!(false));
        assert_eq!(asset_refs(&doc, &filled), vec!["a1"]);
        // A look-alike value in a plain text field is not a reference.
        assert!(asset_refs(&doc, &json!({ "subject": "a1" })).is_empty());
    }
}
