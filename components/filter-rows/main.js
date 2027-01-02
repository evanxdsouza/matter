const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

const text = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).toLowerCase();
const size = (v) => (typeof v === "string" && v.trim() === "" ? NaN : Number(v));
const after = (a, b) => {
  const [x, y] = [size(a), size(b)];
  if (!Number.isNaN(x) && !Number.isNaN(y)) return x - y;
  const day = /^\d{4}-\d{2}-\d{2}/;
  return day.test(a) && day.test(b) ? (a < b ? -1 : a > b ? 1 : 0) : NaN;
};
const TESTS = {
  contains: (v, want) => text(v).includes(want),
  "doesn't contain": (v, want) => !text(v).includes(want),
  is: (v, want) => text(v).trim() === want,
  "isn't": (v, want) => text(v).trim() !== want,
  "is more than": (v, want) => after(text(v), want) > 0,
  "is less than": (v, want) => after(text(v), want) < 0,
  "is empty": (v) => text(v).trim() === "",
  "isn't empty": (v) => text(v).trim() !== "",
};
const NOT = ["doesn't contain", "isn't", "is empty"]; // these have to hold in every column, not in one

function run({ inputs, config, state }) {
  const rows = rowsOf(inputs.rows);
  const columns = columnsOf(rows);
  const column = state.column ?? config.column;
  const test = state.test ?? config.test;
  const value = state.value ?? config.value;
  const want = text(inputs.search ?? value).trim();
  const idle = !want && !test.includes("empty");
  const looked = column ? [column] : columns;
  const fits = (r) => (NOT.includes(test) ? looked.every((c) => TESTS[test](r[c], want)) : looked.some((c) => TESTS[test](r[c], want)));
  const kept = idle ? rows : rows.filter(fits);
  return { state: { column, test, value, columns: ["", ...columns] }, outputs: { rows: kept, count: kept.length } };
}
