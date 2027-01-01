// RSS 2.0, RSS 1.0 and Atom, read with a small XML reader. Markup in an article becomes plain text.
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, e) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
    const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

const parse = (xml) => {
  const root = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    const top = stack[stack.length - 1];
    if (open < 0) break;
    if (open > at) top.text += decode(xml.slice(at, open));
    const skip = (start, end) => {
      if (!xml.startsWith(start, open)) return false;
      const stop = xml.indexOf(end, open + start.length);
      if (stop < 0) throw new Error("the feed stops in the middle");
      if (start === "<![CDATA[") top.text += xml.slice(open + start.length, stop);
      at = stop + end.length;
      return true;
    };
    if (skip("<!--", "-->") || skip("<![CDATA[", "]]>") || skip("<?", "?>") || skip("<!", ">")) continue;
    const close = tagEnd(xml, open);
    if (close < 0) throw new Error("the feed stops in the middle");
    const tag = xml.slice(open + 1, close);
    at = close + 1;
    if (tag[0] === "/") {
      if (stack.length > 1 && stack[stack.length - 1].name === tag.slice(1).trim().toLowerCase()) stack.pop();
      continue;
    }
    const name = /^[^\s/>]+/.exec(tag)?.[0].toLowerCase();
    if (!name) continue;
    const attrs = {};
    for (const [, key, dq, sq] of tag.slice(name.length).matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[key.toLowerCase()] = decode(dq ?? sq);
    const node = { name, attrs, children: [], text: "" };
    top.children.push(node);
    if (!tag.endsWith("/")) stack.push(node);
    if (stack.length > 200) throw new Error("the feed is nested too deeply");
  }
  return root;
};
// A ">" inside an attribute's quotes doesn't end the tag.
const tagEnd = (xml, from) => {
  let quote = "";
  for (let i = from + 1; i < xml.length; i++) {
    const c = xml[i];
    if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
};

const find = (node, name) => node.children.find((c) => c.name === name);
const all = (node, name) => node.children.filter((c) => c.name === name);
const textOf = (node, ...names) => {
  for (const name of names) {
    const t = find(node, name)?.text.trim();
    if (t) return t;
  }
  return "";
};
const plain = (html) => decode(html.replace(/<(br|\/p|\/li|\/h\d|\/div)\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, "")).replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*/g, "\n\n").trim();
const linkOf = (node) => {
  const links = all(node, "link");
  const best = links.find((l) => l.attrs.href && (!l.attrs.rel || l.attrs.rel === "alternate")) ?? links.find((l) => l.text.trim());
  const link = (best?.attrs.href || best?.text || "").trim();
  return /^https?:\/\//i.test(link) ? link : ""; // never pass on javascript: and friends
};
const dateOf = (s) => {
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : "";
};

function run({ inputs, config }) {
  if (!inputs.xml) return { outputs: { items: [], feed: { title: "" }, count: 0 } };
  const doc = parse(inputs.xml);
  const top = find(doc, "rss") ?? find(doc, "feed") ?? find(doc, "rdf:rdf");
  if (!top) throw new Error("this isn't an RSS or Atom feed");
  const head = find(top, "channel") ?? top;
  const entries = [...all(head, "item"), ...all(top, "item"), ...all(top, "entry")];
  const items = entries.slice(0, config.limit).map((e) => ({
    title: plain(textOf(e, "title")) || "(no title)",
    date: dateOf(textOf(e, "pubdate", "published", "updated", "dc:date")),
    link: linkOf(e),
    text: plain(textOf(e, "content:encoded", "content", "description", "summary")).slice(0, 20000),
  }));
  return { outputs: { items, feed: { title: plain(textOf(head, "title")), link: linkOf(head) }, count: items.length } };
}
