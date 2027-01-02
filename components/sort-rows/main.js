const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

const blank = (v) => v === null || v === undefined || v === "";
// Read CSV keeps 12.50 as text, and it still belongs between 9 and 13.
const numberIn = (v) => (typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN);
const compare = (a, b) => {
  const [n, m] = [numberIn(a), numberIn(b)];
  if (!Number.isNaN(n) && !Number.isNaN(m)) return n < m ? -1 : n > m ? 1 : 0;
  if (Number.isNaN(n) !== Number.isNaN(m)) return Number.isNaN(n) ? 1 : -1;
  const [x, y] = [String(a).toLowerCase(), String(b).toLowerCase()];
  return x < y ? -1 : x > y ? 1 : 0;
};

function run({ inputs, config, state }) {
  const rows = rowsOf(inputs.rows);
  const column = state.column ?? config.column;
  const order = state.order ?? config.order;
  const way = order === "Largest first" ? -1 : 1;
  const sorted = column ? [...rows].sort((a, b) => blank(a[column]) - blank(b[column]) || (blank(a[column]) ? 0 : way * compare(a[column], b[column]))) : rows;
  return { state: { column, order, columns: ["", ...columnsOf(rows)] }, outputs: { rows: sorted } };
}
