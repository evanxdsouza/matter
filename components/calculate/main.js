const WORK = { round: Math.round, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sqrt: Math.sqrt, min: Math.min, max: Math.max };
const TOKEN = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([a-z]+)|([-+*/^(),×÷−]))/giy;
const SAME = { "×": "*", "÷": "/", "−": "-" };

const tokens = (text) => {
  const out = [];
  TOKEN.lastIndex = 0;
  const end = text.trimEnd().length;
  while (TOKEN.lastIndex < end) {
    const from = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`"${text.slice(from).trim()[0]}" can't be used in a formula`);
    out.push(m[1] !== undefined ? { number: Number(m[1]) } : m[2] ? { name: m[2].toLowerCase() } : { mark: SAME[m[3]] ?? m[3] });
  }
  return out;
};

const work = (text, values) => {
  const all = tokens(text);
  let at = 0;
  const is = (...marks) => marks.includes(all[at]?.mark);
  const expect = (mark) => {
    if (!is(mark)) throw new Error(`a "${mark}" is missing`);
    at++;
  };
  const sum = () => {
    let v = product();
    while (is("+", "-")) v = all[at++].mark === "+" ? v + product() : v - product();
    return v;
  };
  const product = () => {
    let v = signed();
    while (is("*", "/")) {
      const times = all[at++].mark === "*";
      const next = signed();
      if (!times && next === 0) throw new Error("that divides by zero");
      v = times ? v * next : v / next;
    }
    return v;
  };
  const signed = () => (is("-") ? (at++, -signed()) : is("+") ? (at++, signed()) : power());
  const power = () => {
    const v = atom();
    return is("^") ? (at++, v ** signed()) : v;
  };
  const atom = () => {
    const t = all[at++];
    if (!t) throw new Error("the formula stops too soon");
    if (t.number !== undefined) return t.number;
    if (t.mark === "(") {
      const v = sum();
      expect(")");
      return v;
    }
    if (Object.hasOwn(WORK, t.name ?? "")) {
      expect("(");
      const given = [sum()];
      while (is(",")) at++, given.push(sum());
      expect(")");
      return WORK[t.name](...given);
    }
    if (t.name === undefined) throw new Error(`"${t.mark}" is in the wrong place`);
    if (!Object.hasOwn(values, t.name)) throw new Error(`${t.name} isn't a number or a function here`);
    if (values[t.name] === null) throw new Error(`${t.name} has no number yet`);
    return values[t.name];
  };
  const v = sum();
  if (at < all.length) throw new Error(`"${all[at].mark ?? all[at].name ?? all[at].number}" is in the wrong place`);
  if (!Number.isFinite(v)) throw new Error("the answer isn't a number Matter can hold");
  return Number(v.toPrecision(15));
};

function run({ inputs, config, state }) {
  const formula = state.formula ?? config.formula;
  if (!formula.trim()) return { state: { formula }, outputs: { result: null, problem: "" } };
  try {
    return { state: { formula }, outputs: { result: work(formula.slice(0, 300), inputs), problem: "" } };
  } catch (e) {
    return { state: { formula }, outputs: { result: null, problem: `No result: ${e.message}.` } };
  }
}
