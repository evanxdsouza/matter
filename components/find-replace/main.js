function run({ inputs, config, state }) {
  const now = Object.fromEntries(["find", "replace", "pattern", "matchCase"].map((k) => [k, state[k] ?? config[k]]));
  const text = inputs.text ?? "";
  const same = (problem) => ({ state: now, outputs: { text, changed: 0, problem } });
  if (!now.find) return same("");
  let what;
  try {
    what = new RegExp(now.pattern ? now.find : now.find.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), now.matchCase ? "g" : "gi");
  } catch (e) {
    return same(`That pattern doesn't work: ${e.message}`);
  }
  let changed = 0;
  const after = text.replace(what, now.pattern ? (...m) => {
    changed++;
    return now.replace.replace(/\$(\d)/g, (_, n) => (typeof m[n] === "string" ? m[n] : ""));
  } : () => (changed++, now.replace));
  return { state: now, outputs: { text: after, changed, problem: "" } };
}
