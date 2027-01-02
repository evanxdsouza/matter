const keysOf = (v) => (Array.isArray(v) ? (v.length ? ["*", ...v.slice(0, 50).keys()].map(String) : []) : typeof v === "object" && v !== null ? Object.keys(v).slice(0, 200) : []);

const walk = (v, steps) => {
  for (let i = 0; i < steps.length; i++) {
    if (steps[i] === "*" && Array.isArray(v)) return v.map((x) => walk(x, steps.slice(i + 1))).filter((x) => x !== undefined);
    if (typeof v !== "object" || v === null || !Object.hasOwn(v, steps[i])) return undefined;
    v = v[steps[i]];
  }
  return v;
};

function run({ inputs, config, state }) {
  const typed = state.path ?? config.path;
  const path = state.step ? [typed, state.step].filter(Boolean).join(".") : typed;
  const steps = path.split(".").map((s) => s.trim()).filter(Boolean);
  const value = inputs.data === null ? null : walk(inputs.data, steps);
  const found = inputs.data === null ? null : value !== undefined;
  const inside = Array.isArray(value) && steps.includes("*") ? value[0] : value;
  const text = value === undefined || value === null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return {
    state: { path, step: "", next: ["", ...keysOf(inside)] },
    outputs: { value: value ?? null, rows: value === undefined || value === null ? [] : Array.isArray(value) ? value : [value], text, found },
  };
}
