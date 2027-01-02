function run({ inputs, config }) {
  const text = inputs.text ?? "";
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  let characters = 0;
  for (const _ of text) characters++; // an emoji is one character, not two
  const sentences = text.split(/[.!?]+(?=\s|$)/).filter((s) => /[\p{L}\p{N}]/u.test(s)).length;
  return { outputs: { words, characters, lines: text ? text.split("\n").length : 0, sentences, minutes: Math.ceil(words / config.pace) } };
}
