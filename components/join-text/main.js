const WITH = { "A new line": "\n", "A blank line": "\n\n", "A comma": ", ", "A space": " " };

function run({ inputs, config }) {
  const items = inputs.items ?? [];
  if (!Array.isArray(items)) throw new Error("items has to be a list, such as what Split Text gives");
  const part = (v) => {
    const x = config.column && typeof v === "object" && v !== null ? v[config.column] : v;
    return x === null || x === undefined ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
  };
  return { outputs: { text: items.map(part).filter(Boolean).join(WITH[config.with] ?? config.mark) } };
}
