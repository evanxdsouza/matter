const BY = { Lines: /\r?\n/, Paragraphs: /\r?\n\s*\r?\n/, Sentences: /(?<=[.!?])\s+/, Words: /\s+/, Commas: "," };

function run({ inputs, config, state }) {
  const now = { by: state.by ?? config.by, mark: state.mark ?? config.mark };
  const text = inputs.text ?? "";
  const at = BY[now.by] ?? now.mark;
  const items = (at === "" ? [text] : text.split(at)).map((s) => s.trim()).filter(Boolean);
  return { state: now, outputs: { items, count: items.length } };
}
