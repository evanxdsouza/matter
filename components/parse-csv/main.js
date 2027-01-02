const MARKS = { Comma: ",", Semicolon: ";", Tab: "\t", Pipe: "|" };
const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d{1,15})?$/;
const ROOM = 850000; // what fits through a port, with some to spare

const busiest = (line) => Object.values(MARKS).reduce((best, m) => (line.split(m).length > line.split(best).length ? m : best), ",");

function read(text, mark) {
  const lines = [];
  let cells = [];
  let open = false;
  let at = 0;
  let end = text.indexOf("\n");
  if (end < 0) end = text.length;
  while (at <= text.length) {
    let cell;
    if (text[at] === '"') {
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
    cell += text.slice(at, next).replace("\r", "");
    cells.push(cell.trim());
    at = next + 1;
    if (next < end) continue;
    if (cells.some(Boolean)) lines.push(cells);
    cells = [];
    end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
  }
  return { lines, open };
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
  const mark = MARKS[config.separator] ?? busiest(text.slice(0, 5000).split("\n", 1)[0]);
  const { lines, open } = read(text, mark);
  const wide = lines.reduce((w, l) => Math.max(w, l.length), 0);
  const names = named(Array.from({ length: wide }, (_, i) => (config.header && lines[0][i]) || ""));
  const body = config.header ? lines.slice(1) : lines;
  const each = names.reduce((n, c) => n + c.length * 3 + 6, 4);
  const rows = [];
  let size = 0;
  for (const l of body) {
    // Three bytes a letter is the most UTF-8 needs for anything but emoji, which count as two letters.
    size += each + l.reduce((n, c) => n + (/^[\x20-\x7e]*$/.test(c) ? c.length : c.length * 3) + 3, 0);
    if (size > ROOM) break;
    rows.push(Object.fromEntries(names.map((n, i) => [n, config.numbers && NUMBER.test(l[i] ?? "") ? Number(l[i]) : l[i] ?? ""])));
  }
  const problem = open ? "A quote was opened and never closed, so the last row may have swallowed others."
    : rows.length < body.length ? `That's too much to pass on at once. These are the first ${rows.length} of ${body.length} rows.` : "";
  return { outputs: { rows, columns: names.slice(0, 500), count: rows.length, problem } };
}
