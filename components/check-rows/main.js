const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};

const list = (s) => (s ?? "").split(",").map((c) => c.trim()).filter(Boolean);
const blank = (v) => v === null || v === undefined || String(v).trim() === "";

function run({ inputs, config }) {
  const rows = rowsOf(inputs.rows);
  const seen = new Map(list(config.unique).map((c) => [c, new Set()]));
  const good = [];
  const bad = [];
  for (const r of rows) {
    const why = list(config.required).filter((c) => blank(r[c])).map((c) => `${c} is empty`);
    why.push(...list(config.numbers).filter((c) => !blank(r[c]) && !Number.isFinite(Number(r[c]))).map((c) => `${c} isn't a number`));
    for (const [c, had] of seen) {
      const v = JSON.stringify(r[c]);
      if (!blank(r[c]) && had.has(v)) why.push(`${c} repeats an earlier row`);
      had.add(v);
    }
    if (why.length) bad.push({ ...r, problem: why.join("; ") });
    else good.push(r);
  }
  return { outputs: { good, bad, valid: rows.length ? bad.length === 0 : null, problems: bad.length } };
}
