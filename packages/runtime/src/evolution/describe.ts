// What the model is told about an app: how it's built, never what's in it. Settings that look like
// secrets, and long ones that may be someone's writing, are swapped for a marker; the marker turns
// back into the real value if the model hands the setting back.
import { effectiveContracts, validateGraph, withDependencies, type Graph, type Manifest, type PackageIndex } from "@matter/protocol";

const SECRET = /key|token|secret|passw|credential|auth|cookie/i;
const LONG = 300;

/** A list's name, kind and field names. Never its records. */
export type ListShape = { id: string; schema: string; fields: string[] };
/** What's wrong inside a block, as codes only: messages can quote what was in it. */
export type Trouble = { block: string; codes: string[] };

/** Every kind of access a block can have. Anything else can't be done, whoever writes the code. */
export const ABILITIES: Record<string, string> = {
  "collection.read": "read one list in this app",
  "collection.write": "add, change and delete entries in one list",
  "asset.import": "import PDFs a person picks",
  "asset.read": "open a file the person picked",
  "file.pick": "ask the person to choose a PDF or text file",
  "file.export": "save text to a file, where the person chooses",
  "net.fetch": "load a page from an https address written in the block's settings (GET only, no sign-in)",
  "state.persist": "remember a small value between visits",
  "ai.generate": "send text to the person's own model provider when they press a button",
};

const bareUrl = (s: string) => {
  if (!/^https?:\/\//i.test(s) || !URL.canParse(s)) return s;
  const u = new URL(s);
  return u.username || u.password || u.search || u.hash ? `${u.origin}${u.pathname}` : s;
};

export const curtain = () => {
  const real = new Map<string, unknown>();
  const swap = (v: unknown, why: string) => {
    const mark = `«hidden ${real.size + 1}: ${why}»`;
    real.set(mark, v);
    return mark;
  };
  const hide = (v: unknown, key = ""): unknown => {
    if (v !== null && v !== "" && typeof v !== "boolean" && SECRET.test(key)) return swap(v, "looks private");
    if (typeof v === "string") {
      if (bareUrl(v) !== v) return swap(v, `an address at ${bareUrl(v)}, with private parts left out`);
      return v.length > LONG ? swap(v, `${v.length} characters of text`) : v;
    }
    if (Array.isArray(v)) return v.map((x) => hide(x, key));
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hide(x, k)]));
    return v;
  };
  const show = (v: unknown): unknown => {
    if (typeof v === "string") return real.has(v) ? structuredClone(real.get(v)) : v;
    if (Array.isArray(v)) return v.map(show);
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, show(x)]));
    return v;
  };
  return { hide, show };
};
export type Curtain = ReturnType<typeof curtain>;

/** The short entry a component gets wherever it's listed. */
export const card = (key: string, m: Manifest) => ({
  package: key, title: m.title, does: m.description, inputs: m.ports.inputs ?? {}, outputs: m.ports.outputs ?? {},
  ...(m.configSchema?.properties ? { settings: m.configSchema.properties } : {}),
  ...(m.state ? { state: Object.keys(m.state) } : {}),
  ...(m.capabilities?.length ? { needs: m.capabilities } : {}),
  made: m.entry.type === "composite" ? "from other blocks" : m.entry.type === "sandboxed" ? "sandboxed code" : "part of Matter",
});

export const describeApp = (name: string, graph: Graph, packages: PackageIndex, veil: Curtain, extra: { lists?: ListShape[]; trouble?: Trouble[] } = {}) => {
  const used = [...new Set(Object.values(graph.instances).map((i) => i.package))];
  const inside = new Set(used.flatMap((ref) => { const d = withDependencies(ref, packages); return d.ok ? d.refs : [ref]; }));
  const c = effectiveContracts(graph, packages);
  const v = validateGraph(graph, packages);
  return {
    name,
    revision: graph.revision,
    blocks: Object.fromEntries(Object.entries(graph.instances).map(([id, i]) => [id, { package: i.package, config: veil.hide(i.config ?? {}) }])),
    connections: graph.edges.map((e) => ({ id: e.id, from: `${e.from.instance}.${e.from.port}`, to: `${e.to.instance}.${e.to.port}`, carries: c.output(e.from.instance, e.from.port) })),
    layout: graph.layout,
    sharedLists: Object.keys(graph.bindings ?? {}),
    uses: used.map((ref) => { const m = packages.get(ref); return m ? card(ref, m) : { package: ref, missing: true }; }),
    madeWith: [...inside].filter((r) => !used.includes(r)),
    access: v.required.map((r) => `${r.instance}: ${r.capability}`),
    problems: v.diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
    lists: extra.lists ?? "not shared: the person hasn't allowed it. Ask if you need them.",
    ...(extra.trouble?.length ? { trouble: extra.trouble } : {}),
    abilities: ABILITIES,
  };
};
