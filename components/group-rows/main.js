const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

const WORK = {
  "Count them": (ns, rows) => rows,
  "Add up": (ns) => ns.reduce((a, b) => a + b, 0),
  Average: (ns) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null),
  Smallest: (ns) => (ns.length ? ns.reduce((a, b) => Math.min(a, b)) : null),
  Largest: (ns) => (ns.length ? ns.reduce((a, b) => Math.max(a, b)) : null),
};
const tidy = (n) => (n === null ? null : Number(n.toPrecision(12)));

function run({ inputs, config, state }) {
  const rows = rowsOf(inputs.rows);
  const by = state.by ?? config.by;
  const work = state.work ?? config.work;
  const of = state.of ?? config.of;
  const groups = new Map();
  for (const r of by ? rows : []) {
    const v = r[by];
    const label = v === null || v === undefined || v === "" ? "(blank)" : typeof v === "object" ? JSON.stringify(v) : String(v);
    const g = groups.get(label) ?? { numbers: [], rows: 0 };
    g.rows++;
    const n = r[of];
    if (n !== "" && n !== null && typeof n !== "boolean" && Number.isFinite(Number(n))) g.numbers.push(Number(n));
    groups.set(label, g);
  }
  const out = [...groups].map(([label, g]) => ({ label, value: tidy(WORK[work](g.numbers, g.rows)), rows: g.rows }));
  out.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  const counting = work === "Count them";
  const hint = !rows.length ? "" : !by ? "Choose a column to group by." : !counting && !of ? "Choose the column to work on." : "";
  return { state: { by, work, of, counting, hint, columns: ["", ...columnsOf(rows)] }, outputs: { groups: out, count: out.length } };
}
