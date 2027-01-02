function run({ inputs }) {
  const used = inputs.first ? 1 : inputs.second ? 2 : null;
  return { outputs: { text: inputs.first || inputs.second || "", used } };
}
