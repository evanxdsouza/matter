const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

const numberIn = (v) => (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "object" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function run({ inputs, config, state }) {
  const rows = rowsOf(inputs.rows);
  const columns = columnsOf(rows);
  const now = { kind: state.kind ?? config.kind, label: state.label ?? config.label, value: state.value ?? config.value };
  const counts = (c) => rows.some((r) => numberIn(r[c]) !== null);
  const value = now.value || columns.find((c) => rows.some((r) => typeof r[c] === "number")) || columns.find(counts) || "";
  const label = now.label || columns.find((c) => c !== value && rows.some((r) => typeof r[c] === "string" && numberIn(r[c]) === null)) || columns.find((c) => c !== value) || "";
  const points = value ? rows.map((r, i) => ({ label: label ? String(r[label] ?? "") : String(i + 1), value: numberIn(r[value]) })) : [];
  return { state: { ...now, columns: ["", ...columns] }, outputs: { points } };
}
