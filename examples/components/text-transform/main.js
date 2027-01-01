const lines = (t) => t.split(/\r?\n/);
const WAYS = {
  "Leave it alone": (t) => t,
  "UPPER CASE": (t) => t.toUpperCase(),
  "lower case": (t) => t.toLowerCase(),
  "Tidy spaces": (t) => lines(t).map((l) => l.replace(/\s+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim(),
  "Sort lines": (t) => lines(t).sort().join("\n"),
  "Remove repeated lines": (t) => [...new Set(lines(t))].join("\n"),
  "Number the lines": (t) => lines(t).map((l, i) => `${i + 1}. ${l}`).join("\n"),
  "Only lines with a number": (t) => lines(t).filter((l) => /\d/.test(l)).join("\n"),
};

function run({ inputs, state, config }) {
  const way = state.way || config.way;
  const before = inputs.text ?? "";
  const after = WAYS[way](before);
  return { state: { way }, outputs: { text: after, words: after.split(/\s+/).filter(Boolean).length } };
}
