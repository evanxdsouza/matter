const csv = (text) => {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const row = rows[rows.length - 1];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (row[row.length - 1] += '"'), i++;
      else if (c === '"') quoted = false;
      else row[row.length - 1] += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push("");
    else if (c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  const [head, ...rest] = rows.filter((r) => r.some((c) => c.trim()));
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h.trim() || `column ${i + 1}`, (r[i] ?? "").trim()])));
};
const asRow = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : { title: typeof v === "string" ? v : JSON.stringify(v), value: v });

function read(text) {
  const t = text.trim();
  if (!t) return { kind: "lines", rows: [] };
  if (t[0] === "{" || t[0] === "[") {
    try {
      return { kind: "json", rows: [].concat(JSON.parse(t)).map(asRow) };
    } catch {
      throw new Error("this starts like JSON, but it isn't valid JSON");
    }
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1 && lines[0].includes(",") && lines.slice(1).some((l) => l.includes(","))) return { kind: "csv", rows: csv(t) };
  const pairs = lines.map((l) => /^([^:]{1,80}):\s+(.*)$/.exec(l));
  if (pairs.every(Boolean)) return { kind: "pairs", rows: pairs.map(([, title, value]) => ({ title: title.trim(), value: value.trim() })) };
  return { kind: "lines", rows: lines.map((l) => ({ title: l.trim() })) };
}

function run({ inputs }) {
  const { kind, rows } = read(inputs.text ?? "");
  return { outputs: { kind, rows, count: rows.length } };
}
