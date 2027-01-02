const MOST = 400000; // comparisons that fit in the time a component gets

function run({ inputs }) {
  if (inputs.before === null && inputs.after === null) return { outputs: { text: "", same: null, added: 0, removed: 0 } };
  const split = (t) => (t ? t.split(/\r?\n/) : []);
  const a = split(inputs.before);
  const b = split(inputs.after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out = a.slice(0, head).map((l) => "  " + l);
  let [added, removed] = [0, 0];
  const add = (l) => (added++, out.push("+ " + l));
  const cut = (l) => (removed++, out.push("− " + l));
  let [i, j] = [0, 0];
  if (x.length * y.length <= MOST) {
    // best[i][j]: the most lines the rest of both texts can share.
    const best = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let m = x.length - 1; m >= 0; m--) for (let n = y.length - 1; n >= 0; n--) best[m][n] = x[m] === y[n] ? best[m + 1][n + 1] + 1 : Math.max(best[m + 1][n], best[m][n + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) out.push("  " + x[i]), i++, j++;
      else if (best[i + 1][j] >= best[i][j + 1]) cut(x[i++]);
      else add(y[j++]);
    }
  }
  while (i < x.length) cut(x[i++]);
  while (j < y.length) add(y[j++]);
  out.push(...a.slice(a.length - tail).map((l) => "  " + l));
  return { outputs: { text: out.join("\n"), same: added + removed === 0, added, removed } };
}
