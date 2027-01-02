// Components (matter/v2, docs/phase12/ARCHITECTURE.md): what one is, what's wrong with one, and
// how a graph that uses them becomes the flat graph a session runs. Pure; installs nothing.
import { byteLength } from "./digest.js";
import { schemaCheck, type SchemaProblem } from "./schema.js";
import { CAPABILITY, configDefaults, PACKAGE_ID, packageRef, portMap, SEMVER, type Manifest } from "./manifest.js";
import type { Diagnostic, Edge, Endpoint, Graph, Instance, PackageIndex } from "./graph.js";

/** The component runtime this build implements. A package made for another one is refused. */
export const COMPONENT_RUNTIME = 1;
export const COMPONENT_LIMITS = { depth: 4, instances: 200, edges: 1000, source: 256_000, manifestBytes: 1_000_000, uiNodes: 200 } as const;

/** The inside of a composite. `expose` ties each public port to the inner ports behind it. */
export type ComponentGraph = {
  instances: Record<string, Instance>;
  edges: Edge[];
  expose: { inputs?: Record<string, Endpoint[]>; outputs?: Record<string, Endpoint> };
};

/** An inner setting that takes one of the component's own settings. */
export type ConfigRef = { $config: string };
export const configRef = (v: unknown): string | undefined =>
  typeof v === "object" && v !== null && Object.keys(v).length === 1 && "$config" in v && typeof v.$config === "string" ? v.$config : undefined;

// `from` is "output:x", "input:x", "state:x", "config:x", or "block:inner.port" in a composite.
export type UiNode =
  | { type: "column" | "row"; children: UiNode[] }
  | { type: "tabs"; tabs: { title: string; child: UiNode }[] }
  | { type: "text"; text?: string; from?: string; style?: "title" | "muted"; empty?: string }
  | { type: "code"; from: string }
  | { type: "list"; from: string; title?: string; subtitle?: string; empty?: string; send?: string }
  | { type: "image"; asset: string; alt: string }
  | { type: "progress"; from: string; max?: number; label?: string }
  | { type: "when"; from: string; is?: string | number | boolean; child: UiNode } // `is` left out means true
  // `choices` is a `from`: a list worked out while it runs, such as the columns that arrived.
  | { type: "input"; state: string; label: string; as?: "text" | "area" | "number" | "checkbox" | "select" | "date"; options?: string[]; choices?: string; hint?: string }
  | { type: "button"; label: string; send: string }
  | { type: "block"; block: string }
  // Added in 0.2. An older Matter refuses a component that uses these, and says which one.
  | { type: "table"; from: string; columns?: string; empty?: string }
  | { type: "chart"; as: "bar" | "line" | "pie"; from: string; label?: string; value?: string; title?: string; empty?: string }
  | { type: "markdown"; from: string; empty?: string }
  | { type: "section"; title: string; child: UiNode; open?: boolean }
  | { type: "status"; from?: string; text?: string; tone?: "info" | "success" | "warning" | "error" } // shows nothing while it has nothing to say
  | { type: "metric"; from: string; label: string };

export type ComponentTest = {
  name: string;
  config?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  /** What the host would have answered. Anything not listed is refused, as an unapproved call would be. */
  host?: { operation: string; result?: unknown; error?: { code: string; message: string } }[];
  send?: { port: string; payload?: unknown }[];
  expect: { outputs?: Record<string, unknown>; events?: Record<string, number>; results?: ("ok" | string)[]; error?: string };
};

const NAME = "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$";
const PORT = "^[a-zA-Z][a-zA-Z0-9_]*$";
// A plain relative path: no leading slash, no "..", no backslash, no drive letter.
const ASSET = "^(?!.*\\.\\.)[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$";
const end = { type: "object", required: ["instance", "port"], additionalProperties: false, properties: { instance: { type: "string", pattern: NAME }, port: { type: "string", pattern: PORT } } } as const;
const from = { type: "string", pattern: "^((output|input|state|config):[a-zA-Z][a-zA-Z0-9_]*|block:[a-zA-Z][a-zA-Z0-9_-]*\\.[a-zA-Z][a-zA-Z0-9_]*)$" } as const;
const short = { type: "string", minLength: 1, maxLength: 200 } as const;
const port = { type: "string", pattern: PORT } as const;
const node = (type: unknown, required: string[], properties: Record<string, unknown>) => ({
  type: "object", required: ["type", ...required], additionalProperties: false, properties: { type, ...properties },
});
const child = { $ref: "#/$defs/node" } as const;

// One shape per node type, looked up by `type`, so a mistake is reported against the node it's in.
const NODES: Record<UiNode["type"], object> = {
  column: node({ const: "column" }, ["children"], { children: { type: "array", maxItems: 50 } }),
  row: node({ const: "row" }, ["children"], { children: { type: "array", maxItems: 50 } }),
  tabs: node({ const: "tabs" }, ["tabs"], { tabs: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", required: ["title", "child"], additionalProperties: false, properties: { title: short, child: { type: "object" } } } } }),
  text: node({ const: "text" }, [], { text: { type: "string", maxLength: 2000 }, from, style: { enum: ["title", "muted"] }, empty: short }),
  code: node({ const: "code" }, ["from"], { from }),
  list: node({ const: "list" }, ["from"], { from, title: port, subtitle: port, empty: short, send: port }),
  image: node({ const: "image" }, ["asset", "alt"], { asset: { type: "string", pattern: ASSET }, alt: { type: "string", maxLength: 200 } }),
  progress: node({ const: "progress" }, ["from"], { from, max: { type: "number", exclusiveMinimum: 0 }, label: short }),
  when: node({ const: "when" }, ["from", "child"], { from, is: { type: ["string", "number", "boolean"] }, child: { type: "object" } }),
  input: node({ const: "input" }, ["state", "label"], { state: port, label: short, as: { enum: ["text", "area", "number", "checkbox", "select", "date"] }, options: { type: "array", maxItems: 100, items: short }, choices: from, hint: short }),
  button: node({ const: "button" }, ["label", "send"], { label: short, send: port }),
  block: node({ const: "block" }, ["block"], { block: { type: "string", pattern: NAME } }),
  table: node({ const: "table" }, ["from"], { from, columns: from, empty: short }),
  chart: node({ const: "chart" }, ["as", "from"], { as: { enum: ["bar", "line", "pie"] }, from, label: port, value: port, title: short, empty: short }),
  markdown: node({ const: "markdown" }, ["from"], { from, empty: short }),
  section: node({ const: "section" }, ["title", "child"], { title: short, child: { type: "object" }, open: { type: "boolean" } }),
  status: node({ const: "status" }, [], { from, text: short, tone: { enum: ["info", "success", "warning", "error"] } }),
  metric: node({ const: "metric" }, ["from", "label"], { from, label: short }),
};
const nodeChecks = new Map(Object.entries(NODES).map(([type, s]) => [type, schemaCheck(s)] as const));

export const componentSchema = {
  type: "object",
  required: ["apiVersion", "id", "version", "kind", "title", "runtime", "ports", "entry"],
  additionalProperties: false,
  properties: {
    apiVersion: { const: "matter/v2" },
    id: { type: "string", pattern: PACKAGE_ID, maxLength: 128 },
    version: { type: "string", pattern: SEMVER },
    kind: { const: "component" },
    title: { type: "string", minLength: 1, maxLength: 80 },
    description: { type: "string", maxLength: 2000 },
    documentation: { type: "string", maxLength: 20_000 },
    runtime: { type: "integer", minimum: 1 },
    ports: { type: "object", additionalProperties: false, properties: { inputs: portMap, outputs: portMap } },
    configSchema: { type: "object" },
    capabilities: { type: "array", uniqueItems: true, maxItems: 16, items: { type: "string", pattern: CAPABILITY } },
    dependencies: { type: "object", maxProperties: 64, propertyNames: { pattern: PACKAGE_ID }, additionalProperties: { type: "string", pattern: SEMVER } },
    entry: { type: "object", required: ["type"] },
    state: { type: "object", maxProperties: 64, propertyNames: { pattern: PORT } },
    ui: { type: "object" },
    assets: {
      type: "object", maxProperties: 32, propertyNames: { pattern: ASSET, maxLength: 200 },
      additionalProperties: { type: "object", required: ["mime", "data"], additionalProperties: false, properties: { mime: { enum: ["image/png", "image/jpeg", "image/webp"] }, data: { type: "string", pattern: "^[A-Za-z0-9+/]*={0,2}$" } } },
    },
    tests: {
      type: "array", maxItems: 50,
      items: {
        type: "object", required: ["name", "expect"], additionalProperties: false,
        properties: {
          name: short, config: { type: "object" }, inputs: { type: "object" },
          host: { type: "array", maxItems: 50, items: { type: "object", required: ["operation"], additionalProperties: false, properties: { operation: { type: "string", pattern: CAPABILITY }, result: {}, error: { type: "object", required: ["code", "message"], additionalProperties: false, properties: { code: short, message: short } } } } },
          send: { type: "array", maxItems: 50, items: { type: "object", required: ["port"], additionalProperties: false, properties: { port, payload: {} } } },
          expect: { type: "object", additionalProperties: false, properties: { outputs: { type: "object" }, events: { type: "object", additionalProperties: { type: "integer", minimum: 0 } }, results: { type: "array", items: { type: "string" } }, error: short } },
        },
      },
    },
  },
} as const;

const compositeEntry = {
  type: "object", required: ["type", "graph"], additionalProperties: false,
  properties: {
    type: { const: "composite" },
    graph: {
      type: "object", required: ["instances", "edges", "expose"], additionalProperties: false,
      properties: {
        instances: {
          type: "object", minProperties: 1, maxProperties: COMPONENT_LIMITS.instances, propertyNames: { pattern: NAME },
          additionalProperties: { type: "object", required: ["package"], additionalProperties: false, properties: { package: { type: "string", pattern: "^[a-z][a-z0-9.-]*@\\d+\\.\\d+\\.\\d+$" }, config: { type: "object" } } },
        },
        edges: { type: "array", maxItems: COMPONENT_LIMITS.edges, items: { type: "object", required: ["id", "from", "to"], additionalProperties: false, properties: { id: short, from: end, to: end } } },
        expose: {
          type: "object", additionalProperties: false,
          properties: {
            inputs: { type: "object", propertyNames: { pattern: PORT }, additionalProperties: { type: "array", minItems: 1, maxItems: 32, items: end } },
            outputs: { type: "object", propertyNames: { pattern: PORT }, additionalProperties: end },
          },
        },
      },
    },
  },
} as const;
const sandboxedEntry = {
  type: "object", required: ["type", "language", "source"], additionalProperties: false,
  properties: { type: { const: "sandboxed" }, language: { const: "javascript" }, source: { type: "string", minLength: 1, maxLength: COMPONENT_LIMITS.source } },
} as const;

const checkShape = schemaCheck(componentSchema);
const checkComposite = schemaCheck(compositeEntry);
const checkSandboxed = schemaCheck(sandboxedEntry);

const error = (code: string, message: string, path?: string): Diagnostic => ({ code, severity: "error", message, path });

const uiProblems = (m: Manifest): Diagnostic[] => {
  const out: Diagnostic[] = [];
  const bad = (path: string, message: string) => void out.push(error("MANIFEST_INVALID", `${path} ${message}`, path));
  const inner = m.entry.type === "composite" ? m.entry.graph.instances : undefined;
  const readable = (path: string, ref: string) => {
    const [kind, name = ""] = ref.split(/:(.*)/s);
    const known =
      kind === "output" ? m.ports.outputs?.[name]
      : kind === "input" ? m.ports.inputs?.[name]
      : kind === "config" ? (m.configSchema?.properties as Record<string, unknown> | undefined)?.[name]
      : kind === "state" ? (name in (m.state ?? {}) ? {} : undefined)
      : inner?.[name.split(".")[0]!];
    if (!known) bad(path, `reads ${ref}, which this component doesn't have`);
  };
  const sendable = (path: string, name: string) => {
    const type = m.ports.inputs?.[name]?.type;
    if (type !== "event" && type !== "action") bad(path, `sends ${name}, which isn't an event or action input`);
  };
  let count = 0;
  const visit = (n: unknown, path: string, depth: number): void => {
    if (++count > COMPONENT_LIMITS.uiNodes || depth > 12) return void (count === COMPONENT_LIMITS.uiNodes + 1 || depth === 13 ? bad(path, "makes this view too large") : undefined);
    const type = typeof n === "object" && n !== null && "type" in n ? String(n.type) : "";
    const check = nodeChecks.get(type);
    if (!check) return bad(path, `isn't a view node Matter knows${type ? ` (${type})` : ""}`);
    const problems = check(n);
    if (problems.length) return bad(`${path}${problems[0]!.path}`, problems[0]!.message);
    const ui = n as UiNode; // its own schema just passed
    if ("from" in ui && ui.from) readable(path, ui.from);
    if (ui.type === "table" && ui.columns) readable(path, ui.columns);
    if (ui.type === "input" && ui.choices) readable(path, ui.choices);
    if ("send" in ui && ui.send) sendable(path, ui.send);
    if (ui.type === "column" || ui.type === "row") ui.children.forEach((c, i) => visit(c, `${path}/children/${i}`, depth + 1));
    if (ui.type === "tabs") ui.tabs.forEach((t, i) => visit(t.child, `${path}/tabs/${i}/child`, depth + 1));
    if (ui.type === "when" || ui.type === "section") visit(ui.child, `${path}/child`, depth + 1);
    if (ui.type === "image" && !m.assets?.[ui.asset]) bad(path, `shows ${ui.asset}, which isn't in the package`);
    if (ui.type === "block" && !inner?.[ui.block]) bad(path, `shows ${ui.block}, which isn't a block inside`);
    if (ui.type === "input" && !(ui.state in (m.state ?? {}))) bad(path, `writes ${ui.state}, which isn't in state`);
  };
  if (m.ui) visit(m.ui, "/ui", 0);
  return out;
};

/** What's wrong with a component on its own, before looking at what it depends on. */
export const componentProblems = (input: unknown): Diagnostic[] => {
  const shape = (problems: SchemaProblem[], at = "") => problems.map((p) => error("MANIFEST_INVALID", `${at}${p.path || "/"} ${p.message}`, at + p.path));
  const top = shape(checkShape(input));
  if (top.length) return top;
  const m = input as Manifest; // entry is the only part not checked yet, and it's next
  const entry = m.entry.type === "composite" ? checkComposite(m.entry) : m.entry.type === "sandboxed" ? checkSandboxed(m.entry) : [{ path: "/type", message: "is composite or sandboxed" }];
  if (entry.length) return shape(entry, "/entry");
  const out: Diagnostic[] = [];
  if (byteLength(JSON.stringify(m)) > COMPONENT_LIMITS.manifestBytes) out.push(error("MANIFEST_TOO_LARGE", `a component is at most ${COMPONENT_LIMITS.manifestBytes} bytes`));
  if (m.runtime !== COMPONENT_RUNTIME) out.push(error("RUNTIME_UNSUPPORTED", `${m.id} is made for component runtime ${m.runtime}; this Matter has ${COMPONENT_RUNTIME}`, "/runtime"));
  if (m.entry.type === "sandboxed") {
    // The host counts bytes too; the schema above can only count characters.
    if (byteLength(m.entry.source) > COMPONENT_LIMITS.source) out.push(error("MANIFEST_INVALID", `/entry/source is at most ${COMPONENT_LIMITS.source} bytes`, "/entry/source"));
    // Code computes, blocks act. Anything else would need a door out of the sandbox.
    if (m.capabilities?.length) out.push(error("SANDBOX_CAPABILITY", "sandboxed code can't be given access; put it in a component next to the block that has it", "/capabilities"));
    if (Object.keys(m.dependencies ?? {}).length) out.push(error("MANIFEST_INVALID", "sandboxed code has no dependencies", "/dependencies"));
  } else if (m.entry.type === "composite") {
    if (m.state) out.push(error("MANIFEST_INVALID", "only sandboxed components declare state; a composite's blocks keep their own", "/state"));
    const g = m.entry.graph;
    const used = new Set(Object.values(g.instances).map((i) => i.package));
    const pinned = new Set(Object.entries(m.dependencies ?? {}).map(([id, v]) => `${id}@${v}`));
    for (const ref of used) if (!pinned.has(ref)) out.push(error("DEPENDENCY_UNDECLARED", `uses ${ref} without listing that exact version in dependencies`, "/dependencies"));
    for (const ref of pinned) if (!used.has(ref)) out.push(error("DEPENDENCY_UNUSED", `lists ${ref}, which nothing inside uses`, "/dependencies"));
    if (used.has(packageRef(m))) out.push(error("COMPONENT_CYCLE", `${packageRef(m)} contains itself`));
    for (const dir of ["inputs", "outputs"] as const) {
      const ports = Object.keys(m.ports[dir] ?? {});
      const exposed = Object.keys(g.expose[dir] ?? {});
      for (const p of ports) if (!exposed.includes(p)) out.push(error("INTERFACE_UNMAPPED", `${dir.slice(0, -1)} ${p} leads to nothing inside`, `/entry/graph/expose/${dir}`));
      for (const p of exposed) if (!ports.includes(p)) out.push(error("INTERFACE_UNDECLARED", `${p} is exposed but isn't one of its ${dir}`, `/ports/${dir}`));
    }
    const settings = (m.configSchema?.properties ?? {}) as Record<string, unknown>;
    for (const [id, inst] of Object.entries(g.instances)) {
      for (const [key, v] of Object.entries(inst.config ?? {})) {
        const ref = configRef(v);
        if (ref !== undefined && !(ref in settings)) out.push(error("MANIFEST_INVALID", `${id}.${key} takes the setting ${ref}, which this component doesn't have`, `/entry/graph/instances/${id}`));
      }
    }
  }
  return [...out, ...uiProblems(m)];
};

// ---------- expansion ----------

/** A component's public port that a connection passes through. `id` is the component's flat id. */
export type Crossing = { id: string; dir: "inputs" | "outputs"; port: string };
/** A port inside, and the public ports on the way to it, outermost first. */
export type Reached = Endpoint & { through: Crossing[] };

/** What a component instance stands for once its graph is opened up. Endpoints are in the flat graph. */
export type Expanded = {
  manifest: Manifest;
  config: Record<string, unknown>;
  inputs: Record<string, Reached[]>;
  outputs: Record<string, Reached>;
  inside: string[]; // direct children, as flat ids
};

export type Expansion = {
  graph: Graph;
  components: Map<string, Expanded>; // every composite, nested ones included, by flat id
  /** For each flat edge, where the person can find it in the graph they edit. */
  origin: string[];
  /** For each flat edge, the public ports it passes. Each one's contract still applies. */
  through: Crossing[][];
  diagnostics: Diagnostic[];
};

/** The component instances a flat id sits inside, outermost first: "a/b/c" → ["a", "a/b"]. */
export const enclosing = (id: string) => id.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));

/**
 * Replaces every composite with what's inside it, as `outer/inner`. Deterministic: the same graph
 * and packages always give the same ids in the same order. Stops at the first limit it meets, so a
 * small package can't expand into a huge graph.
 */
export const expandGraph = (graph: Graph, packages: PackageIndex): Expansion => {
  const instances: Record<string, Instance> = {};
  const edges: Edge[] = [];
  const origin: string[] = [];
  const through: Crossing[][] = [];
  const components = new Map<string, Expanded>();
  const diagnostics: Diagnostic[] = [];
  let full = false;

  const open = (scope: string, inner: Pick<Graph, "instances" | "edges">, settings: Record<string, unknown> | null, trail: string[]) => {
    for (const [name, inst] of Object.entries(inner.instances)) {
      if (full) return;
      const id = scope + name;
      const root = `/instances/${id.split("/")[0]}`;
      const config: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(inst.config ?? {})) {
        const ref = settings ? configRef(v) : undefined;
        if (ref === undefined) config[key] = v;
        else if (settings![ref] !== undefined) config[key] = settings![ref];
      }
      const m = packages.get(inst.package);
      if (m?.entry.type !== "composite") {
        if (Object.keys(instances).length >= COMPONENT_LIMITS.instances) {
          full = true;
          diagnostics.push(error("COMPONENT_TOO_LARGE", `more than ${COMPONENT_LIMITS.instances} blocks once components are opened up`, root));
          return;
        }
        instances[id] = inst.config || m?.apiVersion === "matter/v2" ? { package: inst.package, config: m?.apiVersion === "matter/v2" ? { ...configDefaults(m), ...config } : config } : { package: inst.package };
        continue;
      }
      if (trail.includes(inst.package)) {
        diagnostics.push(error("COMPONENT_CYCLE", `${id}: ${[...trail, inst.package].join(" contains ")}`, root));
        continue;
      }
      if (trail.length >= COMPONENT_LIMITS.depth) {
        diagnostics.push(error("COMPONENT_TOO_DEEP", `${id}: components go at most ${COMPONENT_LIMITS.depth} levels deep`, root));
        continue;
      }
      const g = m.entry.graph;
      const own = { ...configDefaults(m), ...config };
      open(`${id}/`, g, own, [...trail, inst.package]);
      const lowered: Expanded = { manifest: m, config: own, inputs: {}, outputs: {}, inside: Object.keys(g.instances).map((i) => `${id}/${i}`) };
      for (const [p, ends] of Object.entries(g.expose.inputs ?? {})) lowered.inputs[p] = ends.flatMap((e) => lower(`${id}/`, e, "inputs")).map((r) => ({ ...r, through: [{ id, dir: "inputs" as const, port: p }, ...r.through] }));
      for (const [p, e] of Object.entries(g.expose.outputs ?? {})) {
        const [hit] = lower(`${id}/`, e, "outputs");
        if (hit) lowered.outputs[p] = { ...hit, through: [{ id, dir: "outputs", port: p }, ...hit.through] };
      }
      components.set(id, lowered);
    }
    inner.edges.forEach((e, i) => {
      const [src] = lower(scope, e.from, "outputs");
      if (!src) return;
      lower(scope, e.to, "inputs").forEach((to, n) => {
        if (edges.length >= COMPONENT_LIMITS.edges) {
          if (!full) diagnostics.push(error("COMPONENT_TOO_LARGE", `more than ${COMPONENT_LIMITS.edges} connections once components are opened up`));
          full = true;
          return;
        }
        edges.push({ id: `${scope}${e.id}${n ? `#${n}` : ""}`, from: { instance: src.instance, port: src.port }, to: { instance: to.instance, port: to.port } });
        through.push([...src.through, ...to.through]);
        origin.push(scope ? `/instances/${scope.split("/")[0]}` : `/edges/${i}`);
      });
    });
  };
  const lower = (scope: string, e: Endpoint, dir: "inputs" | "outputs"): Reached[] => {
    const id = scope + e.instance;
    const c = components.get(id);
    if (!c) return [{ instance: id, port: e.port, through: [] }];
    if (dir === "inputs") return Object.hasOwn(c.inputs, e.port) ? c.inputs[e.port]! : [];
    return Object.hasOwn(c.outputs, e.port) ? [c.outputs[e.port]!] : [];
  };

  open("", graph, null, []);
  return { graph: { ...graph, instances, edges }, components, origin, through, diagnostics };
};

/** The packages `ref` needs, itself included, each after what it depends on. Undefined if one is missing. */
export const withDependencies = (ref: string, packages: PackageIndex): { ok: true; refs: string[] } | { ok: false; missing: string } => {
  const refs: string[] = [];
  const seen = new Set<string>();
  const visit = (r: string): string | undefined => {
    if (seen.has(r)) return undefined;
    seen.add(r);
    const m = packages.get(r);
    if (!m) return r;
    for (const [id, v] of Object.entries(m.dependencies ?? {})) {
      const missing = visit(`${id}@${v}`);
      if (missing) return missing;
    }
    refs.push(r);
    return undefined;
  };
  const missing = visit(ref);
  return missing ? { ok: false, missing } : { ok: true, refs };
};
