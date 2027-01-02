const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};

const reach = (row, path) => {
  if (Object.hasOwn(row, path)) return row[path]; // a column may have a dot in its own name
  return path.split(".").reduce((v, k) => (typeof v === "object" && v !== null && Object.hasOwn(v, k) ? v[k] : null), row);
};

function run({ inputs, config }) {
  const rows = rowsOf(inputs.rows);
  const wanted = (config.columns ?? "").split("\n").filter((l) => l.trim()).map((l) => {
    const at = l.indexOf("=");
    const [name, path] = at < 0 ? [l, l] : [l.slice(0, at), l.slice(at + 1)];
    return [name.trim() || path.trim(), path.trim()];
  });
  const out = wanted.length ? rows.map((r) => Object.fromEntries(wanted.map(([name, path]) => [name, reach(r, path)]))) : rows;
  return { outputs: { rows: out, count: out.length } };
}
