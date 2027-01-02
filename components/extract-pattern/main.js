const WHAT = {
  "Email addresses": /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g,
  "Web links": /https?:\/\/[^\s<>"')\]]+/g,
  Numbers: /-?\d[\d,]*(?:\.\d+)?/g,
  Dates: /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b/g,
  Hashtags: /#[\p{L}\p{N}_]+/gu,
};
const MOST = 5000;

function run({ inputs, config, state }) {
  const now = { what: state.what ?? config.what, pattern: state.pattern ?? config.pattern };
  const none = (problem) => ({ state: now, outputs: { items: [], text: "", count: 0, problem } });
  let find = WHAT[now.what];
  if (!find) {
    if (!now.pattern) return none("");
    try {
      find = new RegExp(now.pattern, "g");
    } catch (e) {
      return none(`That pattern doesn't work: ${e.message}`);
    }
  }
  const found = [];
  let more = false;
  for (const m of (inputs.text ?? "").matchAll(find)) {
    if (found.length === MOST) {
      more = true;
      break;
    }
    const hit = m[1] ?? m[0];
    if (hit) found.push(hit);
  }
  const items = config.once ? [...new Set(found)] : found;
  return { state: now, outputs: { items, text: items.join("\n"), count: items.length, problem: more ? `There are more than ${MOST}. These are the first.` : "" } };
}
