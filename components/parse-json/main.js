function run({ inputs }) {
  const text = (inputs.text ?? "").trim();
  if (!text) return { outputs: { data: null, valid: null, problem: "" } };
  try {
    return { outputs: { data: JSON.parse(text), valid: true, problem: "" } };
  } catch (e) {
    return { outputs: { data: null, valid: false, problem: `That isn't valid JSON: ${e.message}` } };
  }
}
