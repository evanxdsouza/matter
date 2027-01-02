function run({ inputs }) {
  const headings = [];
  let code = false;
  for (const line of (inputs.text ?? "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) code = !code;
    const m = code ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) headings.push({ title: m[2].trim(), level: m[1].length });
  }
  return { outputs: { headings } };
}
