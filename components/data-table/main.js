const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

function run({ inputs }) {
  const rows = rowsOf(inputs.rows);
  return { outputs: { count: rows.length, columns: columnsOf(rows).slice(0, 500) } };
}
