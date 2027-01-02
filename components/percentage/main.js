function run({ inputs, config, state }) {
  const now = { first: state.first ?? config.first, second: state.second ?? config.second, way: state.way ?? config.way };
  const a = inputs.first ?? now.first;
  const b = inputs.second ?? now.second;
  const tidy = (n) => Number(n.toPrecision(12));
  const shown = (n) => Number(n.toFixed(2));
  const none = (problem) => ({ state: now, outputs: { result: null, text: "", problem } });
  if (now.way.startsWith("What")) {
    if (b === 0) return none("Nothing is a share of zero.");
    const result = tidy((a / b) * 100);
    return { state: now, outputs: { result, text: `${a} is ${shown(result)}% of ${b}`, problem: "" } };
  }
  if (now.way.startsWith("The change")) {
    if (a === 0) return none("A change from zero has no percentage.");
    const result = tidy(((b - a) / Math.abs(a)) * 100);
    return { state: now, outputs: { result, text: `${result < 0 ? "Down" : "Up"} ${Math.abs(shown(result))}% from ${a} to ${b}`, problem: "" } };
  }
  const result = tidy((a / 100) * b);
  return { state: now, outputs: { result, text: `${a}% of ${b} is ${shown(result)}`, problem: "" } };
}
