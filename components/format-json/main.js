const inOrder = (v) =>
  Array.isArray(v) ? v.map(inOrder)
  : typeof v === "object" && v !== null ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, inOrder(v[k])]))
  : v;

function run({ inputs, config }) {
  if (inputs.data === null) return { outputs: { text: "" } };
  return { outputs: { text: JSON.stringify(config.sorted ? inOrder(inputs.data) : inputs.data, null, config.style === "Small" ? 0 : 2) } };
}
