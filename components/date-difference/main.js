const DAY = 86400000;
const read = (v, name) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  const at = m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : NaN;
  // 31 February rolls into March, so check the day survived.
  if (Number.isNaN(at) || new Date(at).getUTCDate() !== +m[3]) throw new Error(`${name} isn't a date like 2026-03-09.`);
  return at / DAY;
};
// Working days from Monday 5 January 1970 up to and including day n.
const worked = (n) => {
  const since = n - 4;
  const week = Math.floor(since / 7);
  return week * 5 + Math.min(5, since - week * 7 + 1);
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function run({ inputs, state }) {
  const [a, b] = [inputs.start ?? state.start, inputs.end ?? state.end].map((v) => String(v ?? ""));
  const none = (problem) => ({ outputs: { days: null, weekdays: null, text: "", problem } });
  if (!a || !b) return none("");
  try {
    const [from, to] = [read(a, "From"), read(b, "To")];
    const days = to - from;
    const size = Math.abs(days);
    const weeks = size >= 7 ? ` (${plural(Math.floor(size / 7), "week")}${size % 7 ? ` and ${plural(size % 7, "day")}` : ""})` : "";
    return { outputs: { days, weekdays: worked(to) - worked(from), text: days === 0 ? "The same day" : `${plural(size, "day")}${weeks}${days < 0 ? " earlier" : ""}`, problem: "" } };
  } catch (e) {
    return none(e.message);
  }
}
