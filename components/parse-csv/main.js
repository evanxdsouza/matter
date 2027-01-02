const MARKS = { Comma: ",", Semicolon: ";", Tab: "\t", Pipe: "|" };
const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d{1,15})?$/;
const ROOM = 850000; // what fits through a port, with some to spare

// What's in quotes is data, even when it looks like a separator or a new line.
const QUOTED = /(^|[,;\t|\n])"[^"]*(?:""[^"]*)*(?:"|$)/g;
const firstLine = (text) => text.slice(0, 5000).replace(QUOTED, "$1x").split("\n").find((l) => l.trim()) ?? "";
const busiest = (line) => Object.values(MARKS).reduce((best, m) => (line.split(m).length > line.split(best).length ? m : best), ",");

function read(text, mark, { numbers, trim }) {
  const lines = [];
  let cells = [];
  let open = false;
  let at = 0;
  let end = text.indexOf("\n");
  if (end < 0) end = text.length;
  while (at <= text.length) {
    let cell;
    const quoted = text[at] === '"';
    if (quoted) {
      let from = at + 1;
      cell = "";
      for (;;) {
        const quote = text.indexOf('"', from);
        if (quote < 0) {
          cell += text.slice(from);
          open = true;
          at = text.length;
          break;
        }
        cell += text.slice(from, quote);
        if (text[quote + 1] !== '"') {
          at = quote + 1;
          break;
        }
        cell += '"';
        from = quote + 2;
      }
      if (end < at) end = text.indexOf("\n", at);
      if (end < 0) end = text.length;
    } else cell = "";
    let next = text.indexOf(mark, at);
    if (next < 0 || next > end) next = end;
    let tail = text.slice(at, next);
    if (next === end && tail.endsWith("\r")) tail = tail.slice(0, -1);
    cell += trim ? tail.trim() : tail;
    // Only a number that would be written back the same way: 1.10, 007 and -0 stay as they were typed.
    cells.push(numbers && !quoted && NUMBER.test(cell) && String(Number(cell)) === cell ? Number(cell) : cell);
    at = next + 1;
    if (next < end) continue;
    lines.push(cells.length === 1 && cell === "" && !quoted ? [] : cells); // nothing on the line at all
    cells = [];
    end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
  }
  if (!lines.at(-1).length) lines.pop(); // the end of the last line, not another one
  const first = lines.findIndex((l) => l.length);
  const wide = lines.reduce((w, l) => Math.max(w, l.length), 0);
  // With one column a blank line is an empty cell. With more it's only a gap.
  return { lines: first < 0 ? [] : wide > 1 ? lines.filter((l) => l.length) : lines.slice(first), wide, open };
}

const named = (head) => {
  const seen = new Set();
  return head.map((h, i) => {
    const base = h || `column ${i + 1}`;
    let name = base;
    for (let n = 2; seen.has(name); n++) name = `${base} ${n}`;
    seen.add(name);
    return name;
  });
};

function run({ inputs, config }) {
  const text = (inputs.text ?? "").replace(/^\uFEFF/, "");
  const mark = MARKS[config.separator] ?? busiest(firstLine(text));
  const { lines, wide, open } = read(text, mark, config);
  const names = named(Array.from({ length: wide }, (_, i) => config.header ? String(lines[0][i] ?? "") : ""));
  const body = config.header ? lines.slice(1) : lines;
  const each = names.reduce((n, c) => n + c.length * 3 + 6, 4);
  const rows = [];
  let size = 0;
  for (const l of body) {
    // Three bytes a letter is the most UTF-8 needs for anything but emoji, which count as two letters.
    size += each + l.reduce((n, c) => n + (typeof c === "number" ? 20 : /^[\x20-\x7e]*$/.test(c) ? c.length : c.length * 3) + 3, 0);
    if (size > ROOM) break;
    rows.push(Object.fromEntries(names.map((n, i) => [n, l[i] ?? ""])));
  }
  const problem = open ? "A quote was opened and never closed, so the last row may have swallowed others."
    : rows.length < body.length ? `That's too much to pass on at once. These are the first ${rows.length} of ${body.length} rows.` : "";
  return { outputs: { rows, columns: names.slice(0, 500), count: rows.length, problem } };
}
