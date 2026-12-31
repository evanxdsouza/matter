//! Built-in export extra for the reading blocks (sources, notes, tasks): their records as one
//! readable Markdown file. This is the only place export knows those schema names.

use crate::db;
use crate::export::ByFamily;
use serde_json::Value;
use std::fmt::Write as _;

const SOURCES: &str = "matter.source@1";
const NOTES: &str = "matter.note@1";
const TASKS: &str = "matter.task@1";

/// `notes.md`, when the export holds any sources, notes or tasks.
pub fn notes_md(by_family: &ByFamily) -> Option<(&'static str, String)> {
    let get = |family: &str| by_family.get(family).map(Vec::as_slice).unwrap_or(&[]);
    if [SOURCES, NOTES, TASKS].iter().all(|f| get(f).is_empty()) {
        return None;
    }
    Some(("notes.md", notes_markdown(get(SOURCES), get(NOTES), get(TASKS))))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn notes_markdown(sources: &[db::Record], notes: &[db::Record], tasks: &[db::Record]) -> String {
    let mut md = String::from("# Notes\n");
    let write_note = |md: &mut String, n: &db::Record| {
        md.push('\n');
        if let Some(q) = n.values.get("quote").and_then(Value::as_str).filter(|q| !q.is_empty()) {
            let page = n.values.get("page").and_then(Value::as_u64).map(|p| format!(" (p. {p})")).unwrap_or_default();
            let _ = writeln!(md, "> {q}{page}\n");
        }
        let _ = writeln!(md, "{}", text(&n.values, "content"));
    };
    for s in sources {
        let authors: Vec<&str> = s.values.get("authors").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        let byline = [authors.join(", "), text(&s.values, "date").to_string()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ");
        let _ = write!(md, "\n## {}", text(&s.values, "title"));
        md.push_str(&if byline.is_empty() { "\n".to_string() } else { format!(" ({byline})\n") });
        for n in notes.iter().filter(|n| text(&n.values, "sourceId") == s.id) {
            write_note(&mut md, n);
        }
    }
    let known: Vec<&str> = sources.iter().map(|s| s.id.as_str()).collect();
    let loose: Vec<&db::Record> = notes.iter().filter(|n| !known.contains(&text(&n.values, "sourceId"))).collect();
    if !loose.is_empty() {
        md.push_str("\n## Other notes\n");
        for n in loose {
            write_note(&mut md, n);
        }
    }
    if !tasks.is_empty() {
        md.push_str("\n## Tasks\n\n");
        for t in tasks {
            let done = if text(&t.values, "status") == "done" { "x" } else { " " };
            let due = Some(text(&t.values, "dueAt")).filter(|d| !d.is_empty()).map(|d| format!(" (due {d})")).unwrap_or_default();
            let _ = writeln!(md, "- [{done}] {}{due}", text(&t.values, "title"));
        }
    }
    md
}

