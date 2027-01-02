function run({ inputs, config }) {
  const all = inputs.rows ?? [];
  if (!Array.isArray(all)) throw new Error("rows has to be a list, such as what Read CSV gives");
  const columns = (config.columns ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  const plain = (v) => (typeof v === "string" ? v.trim().toLowerCase() : v ?? null);
  const print = (r) => {
    if (typeof r !== "object" || r === null || Array.isArray(r)) return JSON.stringify(plain(r));
    return JSON.stringify((columns.length ? columns : Object.keys(r).sort()).map((c) => [c, plain(r[c])]));
  };
  const seen = new Set();
  const rows = all.filter((r) => {
    const p = print(r);
    return !seen.has(p) && seen.add(p);
  });
  return { outputs: { rows, removed: all.length - rows.length } };
}
