const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

const numberIn = (v) => (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "object" ? NaN : Number(v));
const tidy = (n) => Number(n.toPrecision(12));
const short = (n) => (Math.abs(n) < 1 ? Number(n.toPrecision(3)) : Number(n.toFixed(2))); // for reading; the outputs keep every digit

function run({ inputs, config, state }) {
  const rows = rowsOf(inputs.rows);
  const columns = columnsOf(rows);
  const asked = state.column ?? config.column;
  const column = asked || columns.find((c) => rows.some((r) => Number.isFinite(numberIn(r[c])))) || "";
  const ns = rows.map((r) => numberIn(r[column])).filter(Number.isFinite).sort((a, b) => a - b);
  const keep = { column: asked, columns: ["", ...columns] };
  if (!ns.length) return { state: keep, outputs: { count: 0, total: 0, average: null, middle: null, smallest: null, largest: null, spread: null, summary: [] } };
  const total = ns.reduce((a, b) => a + b, 0);
  const average = total / ns.length;
  const half = ns.length >> 1;
  const out = {
    count: ns.length, total: tidy(total), average: tidy(average), middle: tidy(ns.length % 2 ? ns[half] : (ns[half - 1] + ns[half]) / 2),
    smallest: ns[0], largest: ns[ns.length - 1], spread: tidy(Math.sqrt(ns.reduce((a, n) => a + (n - average) ** 2, 0) / ns.length)),
  };
  const summary = Object.entries(out).map(([k, value]) => ({ Figure: k[0].toUpperCase() + k.slice(1), Value: short(value) }));
  return { state: keep, outputs: { ...out, summary } };
}
