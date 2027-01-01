// App graph contract + deterministic validator (blueprint section 12).
import { byteLength } from "./digest.js";
import { schemaCheck, type SchemaProblem } from "./schema.js";
import { manifestSchema, type Manifest, type PortKind } from "./manifest.js";
import { checkSchemaDefinition, familyOf } from "./data.js";
import { compatible, RECORD } from "./contracts.js";
import { componentProblems, configRef, enclosing, expandGraph } from "./component.js";

export type Endpoint = { instance: string; port: string };
export type Edge = { id: string; from: Endpoint; to: Endpoint };
export type Instance = { package: string; config?: Record<string, unknown> };
export type Region = "left" | "main" | "right" | "bottom";
// Phase 11: a panel may be titled, sized within its region, start collapsed, and show only while
// a yes/no output says so. `sizes` are the side columns' widths (px) and the bottom row's share (%).
export type PanelSize = "small" | "medium" | "large";
export type Panel = { instance: string; region: Region; title?: string; size?: PanelSize; collapsed?: boolean; when?: { instance: string; port: string } };
export type Layout = { panels: Panel[]; sizes?: { left?: number; right?: number; bottom?: number } };
// A collection name used inside this app that really lives in another app. Without a binding,
// collection names are private to their app: two apps' "notes" never meet.
export type Binding = { app: string; collection: string };
export type Graph = {
  schemaVersion: 1;
  appId: string;
  revision: number;
  instances: Record<string, Instance>;
  edges: Edge[];
  layout: Layout;
  bindings?: Record<string, Binding>;
};

export type Diagnostic = { code: string; severity: "error" | "warning"; message: string; path?: string };
export type PackageIndex = ReadonlyMap<string, Manifest>; // key: "id@x.y.z"
export type CapabilityNeed = { instance: string; capability: string };

export const LIMITS = { bytes: 1_000_000, instances: 200, edges: 1000 } as const;

const ID = "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$";
const endpoint = {
  type: "object",
  required: ["instance", "port"],
  additionalProperties: false,
  properties: { instance: { type: "string", pattern: ID }, port: { type: "string" } },
} as const;

const graphSchema = {
  type: "object",
  required: ["schemaVersion", "appId", "revision", "instances", "edges", "layout"],
  additionalProperties: false,
  properties: {
    bindings: {
      type: "object",
      propertyNames: { pattern: ID },
      additionalProperties: {
        type: "object",
        required: ["app", "collection"],
        additionalProperties: false,
        properties: { app: { type: "string", pattern: ID }, collection: { type: "string", minLength: 1, maxLength: 64 } },
      },
    },
    schemaVersion: { const: 1 },
    appId: { type: "string", pattern: ID },
    revision: { type: "integer", minimum: 1 },
    instances: {
      type: "object",
      maxProperties: LIMITS.instances,
      propertyNames: { pattern: ID },
      additionalProperties: {
        type: "object",
        required: ["package"],
        additionalProperties: false,
        properties: {
          package: { type: "string", pattern: "^[a-z][a-z0-9.-]*@\\d+\\.\\d+\\.\\d+$" },
          config: { type: "object" },
        },
      },
    },
    edges: {
      type: "array",
      maxItems: LIMITS.edges,
      items: {
        type: "object",
        required: ["id", "from", "to"],
        additionalProperties: false,
        properties: { id: { type: "string", minLength: 1, maxLength: 200 }, from: endpoint, to: endpoint },
      },
    },
    layout: {
      type: "object",
      required: ["panels"],
      additionalProperties: false,
      properties: {
        panels: {
          type: "array",
          items: {
            type: "object",
            required: ["instance", "region"],
            additionalProperties: false,
            properties: {
              instance: { type: "string" },
              region: { enum: ["left", "main", "right", "bottom"] },
              title: { type: "string", minLength: 1, maxLength: 80 },
              size: { enum: ["small", "medium", "large"] },
              collapsed: { type: "boolean" },
              when: endpoint,
            },
          },
        },
        sizes: {
          type: "object",
          additionalProperties: false,
          properties: {
            left: { type: "integer", minimum: 160, maximum: 640 },
            right: { type: "integer", minimum: 160, maximum: 640 },
            bottom: { type: "integer", minimum: 15, maximum: 70 },
          },
        },
      },
    },
  },
} as const;

const checkGraphShape = schemaCheck(graphSchema);
const checkManifestShape = schemaCheck(manifestSchema);
// Manifest config schemas are third-party input: checked, never trusted.
type Check = ReturnType<typeof schemaCheck>;
// By manifest, not by name: a draft keeps its name while its settings change.
const configValidators = new WeakMap<Manifest, Check | Error>();

const toDiagnostics = (code: string, problems: SchemaProblem[], prefix = ""): Diagnostic[] =>
  problems.map((p) => ({ code, severity: "error", message: `${prefix}${p.path || "/"} ${p.message}`, path: prefix + p.path }));

export const validateManifest = (manifest: unknown): Diagnostic[] => {
  if (typeof manifest === "object" && manifest !== null && "apiVersion" in manifest && manifest.apiVersion === "matter/v2") {
    const problems = componentProblems(manifest);
    if (problems.length) return problems;
    const settings = configValidator(manifest as Manifest); // componentProblems checked its shape
    return settings instanceof Error ? [{ code: "CONFIG_SCHEMA_INVALID", severity: "error", message: settings.message, path: "/configSchema" }] : [];
  }
  const shape = toDiagnostics("MANIFEST_INVALID", checkManifestShape(manifest));
  if (shape.length) return shape;
  const m = manifest as Manifest;
  // A package names data only inside its own namespace, as the host enforces at install.
  return (m.data?.provides ?? []).flatMap((doc, i) => {
    const at = `/data/provides/${i}`;
    const problems = toDiagnostics("MANIFEST_INVALID", checkSchemaDefinition(doc), at);
    if (!problems.length && doc.id !== m.id && !doc.id.startsWith(`${m.id}.`)) {
      problems.push({ code: "MANIFEST_INVALID", severity: "error", message: `${at} provides ${doc.id}, outside ${m.id}.*`, path: at });
    }
    return problems;
  });
};

const configValidator = (manifest: Manifest): Check | Error => {
  let fn = configValidators.get(manifest);
  if (!fn) {
    try {
      fn = schemaCheck(manifest.configSchema ?? { type: "object", additionalProperties: false });
    } catch (err) {
      fn = err instanceof Error ? err : new Error(String(err));
    }
    configValidators.set(manifest, fn);
  }
  return fn;
};

const REACTIVE: ReadonlySet<PortKind> = new Set(["value", "query"]);

// What the validator may know about this app's collections: local name (bindings included) →
// the exact schema it's pinned to. Without it, generic ports stay unproven, never wrong.
export type GraphContext = { pins?: ReadonlyMap<string, string> };

/** Where a collection name used inside `graph` lives: (owner app, collection). One hop, like the host. */
export const collectionTarget = (graph: Graph, local: string): [string, string] => {
  const b = graph.bindings?.[local];
  return b ? [b.app, b.collection] : [graph.appId, local];
};

/**
 * The contract each port really carries in this graph: its declared schema, or for a port with
 * `from`, the family of the configured collection (pinned, else the package's declared family)
 * or of whatever feeds the named input. Unknown stays RECORD. Key: "instance.port".
 */
export const effectiveContracts = (graph: Graph, packages: PackageIndex, context: GraphContext = {}) => {
  const memo = new Map<string, string>();
  const incoming = new Map<string, Endpoint>(graph.edges.map((e) => [`${e.to.instance}.${e.to.port}`, e.from]));
  const resolve = (instance: string, port: string, dir: "inputs" | "outputs", seen: Set<string>): string | undefined => {
    const key = `${instance}.${port}`;
    if (dir === "outputs" && memo.has(key)) return memo.get(key);
    const inst = graph.instances[instance];
    const m = inst && packages.get(inst.package);
    const p = m?.ports[dir]?.[port];
    if (!m || !p) return undefined;
    let ref = p.schema;
    if (dir === "inputs") {
      const src = incoming.get(key);
      if (p.schema === RECORD && src && !seen.has(key)) ref = resolve(src.instance, src.port, "outputs", new Set<string>([...seen, key])) ?? RECORD;
      return ref;
    }
    const [source, name = ""] = (p.from ?? "").split(":");
    if (source === "config") {
      const local = inst.config?.[name];
      const pin = typeof local === "string" ? context.pins?.get(local) : undefined;
      ref = pin ? familyOf(pin) : (m.data?.collections?.[name] ?? p.schema);
    } else if (source === "input") {
      ref = resolve(instance, name, "inputs", seen) ?? p.schema;
    }
    memo.set(key, ref);
    return ref;
  };
  const out = new Map<string, string>();
  for (const [id, inst] of Object.entries(graph.instances)) {
    const ports = packages.get(inst.package)?.ports;
    for (const port of Object.keys(ports?.outputs ?? {})) out.set(`${id}.${port}`, resolve(id, port, "outputs", new Set())!);
    for (const port of Object.keys(ports?.inputs ?? {})) out.set(`${id}>${port}`, resolve(id, port, "inputs", new Set())!);
  }
  return { output: (i: string, p: string) => out.get(`${i}.${p}`), input: (i: string, p: string) => out.get(`${i}>${p}`) };
};

export type GraphValidation = {
  ok: boolean;
  diagnostics: Diagnostic[];
  required: CapabilityNeed[];
};

export const validateGraph = (input: unknown, packages: PackageIndex, context: GraphContext = {}): GraphValidation => {
  const diagnostics: Diagnostic[] = [];
  const err = (code: string, message: string, path?: string) =>
    diagnostics.push({ code, severity: "error", message, path });
  const warn = (code: string, message: string, path?: string) =>
    diagnostics.push({ code, severity: "warning", message, path });
  const done = (required: CapabilityNeed[] = []): GraphValidation => ({
    ok: !diagnostics.some((d) => d.severity === "error"),
    diagnostics,
    required,
  });

  // 1. Document shape and size limits.
  if (byteLength(JSON.stringify(input ?? null)) > LIMITS.bytes) {
    err("GRAPH_TOO_LARGE", `graph exceeds ${LIMITS.bytes} bytes`);
    return done();
  }
  const shapeProblems = checkGraphShape(input);
  if (shapeProblems.length) {
    diagnostics.push(...toDiagnostics("GRAPH_INVALID", shapeProblems));
    return done();
  }
  // The schema just checked this shape.
  const outer = input as Graph;
  // Components are checked twice: as the blocks a person placed (`outer`), then opened up into the
  // graph that really runs (`graph`). Without components the two are the same.
  const opened = expandGraph(outer, packages);
  const graph = opened.graph;
  diagnostics.push(...opened.diagnostics);
  for (const [id, c] of opened.components) {
    const fn = configValidator(c.manifest);
    if (fn instanceof Error) err("CONFIG_SCHEMA_INVALID", `${id}: ${fn.message}`, `/instances/${id.split("/")[0]}`);
    else diagnostics.push(...toDiagnostics("CONFIG_INVALID", fn(c.config), `/instances/${id}/config`));
  }

  // 2-3. Resolve exact packages, validate config.
  const manifests = new Map<string, Manifest>();
  const required: CapabilityNeed[] = [];
  for (const [id, inst] of Object.entries(graph.instances)) {
    const manifest = packages.get(inst.package);
    if (!manifest) {
      // Unresolved packages become inert placeholders; their config and data stay put.
      warn("PACKAGE_UNRESOLVED", `${id}: package ${inst.package} is not installed`, `/instances/${id}`);
      continue;
    }
    manifests.set(id, manifest);
    const fn = configValidator(manifest);
    if (fn instanceof Error) err("CONFIG_SCHEMA_INVALID", `${inst.package}: ${fn.message}`, `/instances/${id}`);
    else diagnostics.push(...toDiagnostics("CONFIG_INVALID", fn(inst.config ?? {}), `/instances/${id}/config`));
    for (const capability of manifest.capabilities ?? []) {
      required.push({ instance: id, capability });
      // Nesting never widens access: every component around this block has to admit to it.
      const shy = enclosing(id).find((c) => !opened.components.get(c)?.manifest.capabilities?.includes(capability));
      if (shy) err("CAPABILITY_UNDECLARED", `${id} uses ${capability}, which ${shy} doesn't declare`, `/instances/${id.split("/")[0]}`);
    }
  }

  // 4. Ports: existence, direction, kind, effective contract, cardinality.
  const contracts = effectiveContracts(graph, packages, context);
  const edgeIds = new Set<string>();
  const producers = new Map<string, number>();
  const performers = new Map<string, number>();
  const reactive = new Map<string, Set<string>>();
  const faces = opened.components.size ? effectiveContracts(outer, packages, context) : contracts;
  outer.edges.forEach((edge, i) => {
    const path = `/edges/${i}`;
    if (edgeIds.has(edge.id)) err("EDGE_DUPLICATE_ID", `duplicate edge id ${edge.id}`, path);
    edgeIds.add(edge.id);

    for (const end of [edge.from, edge.to]) {
      if (!outer.instances[end.instance]) err("EDGE_UNKNOWN_INSTANCE", `${edge.id}: no instance ${end.instance}`, path);
    }
    // A component is held to the interface it published, not just to what happens to be inside.
    if (!opened.components.has(edge.from.instance) && !opened.components.has(edge.to.instance)) return;
    const out = packages.get(outer.instances[edge.from.instance]?.package ?? "")?.ports.outputs?.[edge.from.port];
    const inp = packages.get(outer.instances[edge.to.instance]?.package ?? "")?.ports.inputs?.[edge.to.port];
    if (opened.components.has(edge.from.instance) && !out) return err("PORT_UNKNOWN", `${edge.id}: ${edge.from.instance} has no output ${edge.from.port}`, path);
    if (opened.components.has(edge.to.instance) && !inp) return err("PORT_UNKNOWN", `${edge.id}: ${edge.to.instance} has no input ${edge.to.port}`, path);
    if (!out || !inp) return; // the other end is reported with the opened graph
    const fit = compatible(out, faces.output(edge.from.instance, edge.from.port)!, inp, inp.schema === RECORD ? RECORD : faces.input(edge.to.instance, edge.to.port)!);
    if (fit.ok === false) err(fit.code, `${edge.id}: ${fit.message}`, path);
  });
  graph.edges.forEach((edge, i) => {
    const path = opened.origin[i]!;
    const fromM = manifests.get(edge.from.instance);
    const toM = manifests.get(edge.to.instance);
    if (!fromM || !toM) return; // unknown or unresolved; reported above

    const out = fromM.ports.outputs?.[edge.from.port];
    const inp = toM.ports.inputs?.[edge.to.port];
    if (!out) return err("PORT_UNKNOWN", `${edge.id}: ${edge.from.instance} has no output ${edge.from.port}`, path);
    if (!inp) return err("PORT_UNKNOWN", `${edge.id}: ${edge.to.instance} has no input ${edge.to.port}`, path);
    const outRef = contracts.output(edge.from.instance, edge.from.port)!;
    const inRef = contracts.input(edge.to.instance, edge.to.port)!;
    // No guessed coercion: see `compatible` for the only widenings.
    const fit = compatible(out, outRef, inp, inp.schema === RECORD ? RECORD : inRef);
    if (fit.ok === false) return err(fit.code, `${edge.id}: ${fit.message}`, path);
    if (fit.ok === "unproven") warn("PORT_SCHEMA_UNPROVEN", `${edge.id}: ${fit.message}`, path);

    if (inp.type === "action") {
      // One request, one answer: an action output drives exactly one performer.
      const key = `${edge.from.instance}.${edge.from.port}`;
      performers.set(key, (performers.get(key) ?? 0) + 1);
      if (performers.get(key) === 2) err("ACTION_FAN_OUT", `${key} already drives another action`, path);
    }
    if (REACTIVE.has(inp.type)) {
      const key = `${edge.to.instance}.${edge.to.port}`;
      producers.set(key, (producers.get(key) ?? 0) + 1);
      if (producers.get(key) === 2) err("PORT_FAN_IN", `${key} has more than one producer`, path);
      const next = reactive.get(edge.from.instance) ?? new Set();
      next.add(edge.to.instance);
      reactive.set(edge.from.instance, next);
    }
  });

  // 4b. Blocks that need a schema family behind a collection must agree, whether or not the
  // collection exists yet, and must match its pin when it does.
  const families = new Map<string, { family: string; who: string }>();
  for (const [id, m] of manifests) {
    for (const [field, family] of Object.entries(m.data?.collections ?? {})) {
      const local = graph.instances[id]?.config?.[field];
      if (typeof local !== "string") continue;
      const target = collectionTarget(graph, local).join("/");
      const pin = context.pins?.get(local);
      if (pin && familyOf(pin) !== family) {
        err("COLLECTION_FAMILY_MISMATCH", `${id} works with ${family} data, but ${local} holds ${pin}`, `/instances/${id}/config/${field}`);
      }
      const first = families.get(target);
      if (!first) families.set(target, { family, who: id });
      else if (first.family !== family) {
        err("COLLECTION_FAMILY_CONFLICT", `${first.who} needs ${first.family} in ${local}, but ${id} needs ${family}`, `/instances/${id}/config/${field}`);
      }
    }
  }

  // 5. No reactive value/query cycles in v1.
  const state = new Map<string, "visiting" | "done">();
  const visit = (node: string, trail: string[]): boolean => {
    if (state.get(node) === "done") return false;
    if (state.get(node) === "visiting") {
      err("GRAPH_CYCLE", `reactive cycle: ${[...trail.slice(trail.indexOf(node)), node].join(" -> ")}`);
      return true;
    }
    state.set(node, "visiting");
    for (const next of reactive.get(node) ?? []) if (visit(next, [...trail, node])) return true;
    state.set(node, "done");
    return false;
  };
  for (const node of reactive.keys()) if (visit(node, [])) break;

  // 7. Layout references real instances, at most one panel each.
  const placed = new Set<string>();
  outer.layout.panels.forEach((panel, i) => {
    if (!outer.instances[panel.instance]) err("LAYOUT_UNKNOWN_INSTANCE", `panel for missing ${panel.instance}`, `/layout/panels/${i}`);
    if (placed.has(panel.instance)) err("LAYOUT_DUPLICATE", `${panel.instance} placed twice`, `/layout/panels/${i}`);
    if (panel.when) {
      const src = outer.instances[panel.when.instance];
      const port = src && packages.get(src.package)?.ports.outputs?.[panel.when.port];
      if (!port || port.type !== "value" || port.schema !== "matter.boolean@1") {
        err("LAYOUT_BAD_CONDITION", `${panel.instance} is shown when ${panel.when.instance}.${panel.when.port} says yes, but that isn't a yes/no output`, `/layout/panels/${i}/when`);
      }
    }
    placed.add(panel.instance);
  });

  // 6. Grants are checked by the caller against `required`; the validator has no grant store.
  return done(required);
};

/**
 * Everything checkable about a package given what's installed: its own shape, then, for a composite,
 * its dependencies, inner wiring, public interface, declared access and size.
 */
export const validatePackage = (input: unknown, packages: PackageIndex): Diagnostic[] => {
  const problems = validateManifest(input);
  if (problems.length) return problems;
  const m = input as Manifest;
  if (m.entry.type !== "composite") return [];
  const missing = Object.entries(m.dependencies ?? {}).filter(([id, v]) => !packages.has(`${id}@${v}`));
  if (missing.length) return missing.map(([id, v]) => ({ code: "DEPENDENCY_MISSING", severity: "error" as const, message: `${m.id} needs ${id}@${v}, which isn't installed`, path: "/dependencies" }));
  const ref = `${m.id}@${m.version}`;
  const index = new Map([...packages, [ref, m] as const]);
  const probe: Graph = { schemaVersion: 1, appId: "probe", revision: 1, instances: { it: { package: ref } }, edges: [], layout: { panels: [] } };
  const open = expandGraph(probe, index);
  const late = new Set<string>(); // blocks whose settings come from the person, so they can't be judged yet
  for (const [id, c] of [...open.components].reverse()) {
    if (c.manifest.entry.type !== "composite") continue;
    for (const [name, inst] of Object.entries(c.manifest.entry.graph.instances)) {
      const unset = Object.values(inst.config ?? {}).some((v) => { const k = configRef(v); return k !== undefined && c.config[k] === undefined; });
      if (unset || late.has(id)) late.add(`${id}/${name}`);
    }
  }
  const asked = ((m.configSchema?.required as string[] | undefined) ?? []).some((k) => open.components.get("it")?.config[k] === undefined);
  const out = validateGraph(probe, index).diagnostics.filter((d) => {
    if (d.severity !== "error") return false;
    const at = d.path?.match(/^\/instances\/(.+)\/config/)?.[1];
    return !(d.code === "CONFIG_INVALID" && at && (late.has(at) || (at === "it" && asked)));
  });
  // The public interface against the ports really behind it, in the direction data flows.
  const c = open.components.get("it");
  const inner = effectiveContracts(open.graph, index);
  const face = (dir: "inputs" | "outputs", name: string, e: Endpoint) => {
    const own = m.ports[dir]![name]!;
    const real = index.get(open.graph.instances[e.instance]?.package ?? "")?.ports[dir]?.[e.port];
    const at = `/entry/graph/expose/${dir}/${name}`;
    if (!real) return void out.push({ code: "PORT_UNKNOWN", severity: "error", message: `${name} leads to ${e.instance.replace(/^it\//, "")}.${e.port}, which doesn't exist`, path: at });
    const realRef = (dir === "inputs" ? inner.input : inner.output)(e.instance, e.port)!;
    const fit = dir === "inputs" ? compatible(own, own.schema, real, realRef) : compatible(real, realRef, own, own.schema);
    if (fit.ok === false) out.push({ code: fit.code, severity: "error", message: `${name}: ${fit.message}`, path: at });
  };
  for (const name of Object.keys(m.ports.inputs ?? {})) {
    const ends = c?.inputs[name] ?? [];
    ends.forEach((e) => face("inputs", name, e));
    if (!ends.length) out.push({ code: "INTERFACE_UNMAPPED", severity: "error", message: `${name} leads to nothing inside`, path: "/entry/graph/expose/inputs" });
    if (m.ports.inputs![name]!.type === "action" && ends.length > 1) out.push({ code: "ACTION_FAN_OUT", severity: "error", message: `${name} is an action, so one block inside performs it`, path: "/entry/graph/expose/inputs" });
  }
  for (const name of Object.keys(m.ports.outputs ?? {})) {
    const e = c?.outputs[name];
    if (e) face("outputs", name, e);
    else out.push({ code: "INTERFACE_UNMAPPED", severity: "error", message: `${name} leads to nothing inside`, path: "/entry/graph/expose/outputs" });
  }
  // An inner input can be fed from inside or from outside, not both.
  const fed = new Set(open.graph.edges.map((e) => `${e.to.instance}.${e.to.port}`));
  for (const [name, ends] of Object.entries(c?.inputs ?? {})) {
    if (!REACTIVE.has(m.ports.inputs![name]!.type)) continue;
    for (const e of ends) {
      const key = `${e.instance}.${e.port}`;
      if (fed.has(key)) out.push({ code: "PORT_FAN_IN", severity: "error", message: `${name} leads to ${key.replace(/^it\//, "")}, which is already fed`, path: "/entry/graph/expose/inputs" });
      fed.add(key);
    }
  }
  return out;
};
