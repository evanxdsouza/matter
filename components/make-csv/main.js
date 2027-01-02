const SPECIAL = /[",;\t|\r\n]|^\s|\s$/; // every separator, so Read CSV can't mistake which one is in use
const MARKS = { Comma: ",", Semicolon: ";", Tab: "\t" };
const rowsOf = (v) => {
  if (v === null) return [];
  if (!Array.isArray(v)) throw new Error("rows has to be a list, such as what Read CSV gives");
  return v.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? r : { value: r }));
};
const columnsOf = (rows) => [...new Set(rows.flatMap((r) => Object.keys(r)))];

function run({ inputs, config }) {
  const rows = rowsOf(inputs.rows);
  const mark = MARKS[config.separator];
  const columns = columnsOf(rows);
  const cell = (v) => {
    let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (config.guard && typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    const looksLikeNumber = typeof v === "string" && s !== "" && !Number.isNaN(Number(s));
    const lone = s === "" && columns.length === 1; // or the line would be blank
    return SPECIAL.test(s) || looksLikeNumber || lone ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = rows.map((r) => columns.map((c) => cell(r[c])).join(mark));
  if (config.header && columns.length) lines.unshift(columns.map(cell).join(mark));
  return { outputs: { text: lines.join("\r\n"), count: rows.length } };
}
