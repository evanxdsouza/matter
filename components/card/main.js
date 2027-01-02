function run({ inputs, config }) {
  const value = inputs.value === null ? "–" : String(inputs.value);
  const words = config.text || (inputs.value === null ? "" : "{value}");
  return { outputs: { text: words.replaceAll("{value}", () => value) } };
}
