// App graph contract + deterministic validator (blueprint section 12).
import { schemaCheck, type SchemaProblem } from "./schema.js";
import { manifestSchema, type Manifest, type PortKind } from "./manifest.js";
import { checkSchemaDefinition } from "./data.js";

export type Endpoint = { instance: string; port: string };
export type Edge = { id: string; from: Endpoint; to: Endpoint };
export type Instance = { package: string; config?: Record<string, unknown> };
export type Region = "left" | "main" | "right" | "bottom";
// A collection name used inside this app that really lives in another app. Without a binding,
// collection names are private to their app: two apps' "notes" never meet.
export type Binding = { app: string; collection: string };
export type Graph = {
  schemaVersion: 1;
  appId: string;
  revision: number;
  instances: Record<string, Instance>;
  edges: Edge[];
  layout: { panels: { instance: string; region: Region }[] };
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
            properties: { instance: { type: "string" }, region: { enum: ["left", "main", "right", "bottom"] } },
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
const configValidators = new Map<string, Check | Error>();

const toDiagnostics = (code: string, problems: SchemaProblem[], prefix = ""): Diagnostic[] =>
  problems.map((p) => ({ code, severity: "error", message: `${prefix}${p.path || "/"} ${p.message}`, path: prefix + p.path }));

export const validateManifest = (manifest: unknown): Diagnostic[] => {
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

const configValidator = (ref: string, manifest: Manifest): Check | Error => {
  let fn = configValidators.get(ref);
  if (!fn) {
    try {
      fn = schemaCheck(manifest.configSchema ?? { type: "object", additionalProperties: false });
    } catch (err) {
      fn = err instanceof Error ? err : new Error(String(err));
    }
    configValidators.set(ref, fn);
  }
  return fn;
};

const schemaMajor = (ref: string) => {
  const at = ref.lastIndexOf("@");
  return { name: ref.slice(0, at), major: Number(ref.slice(at + 1)) };
};

const REACTIVE: ReadonlySet<PortKind> = new Set(["value", "query"]);

export type GraphValidation = {
  ok: boolean;
  diagnostics: Diagnostic[];
  required: CapabilityNeed[];
};

export const validateGraph = (input: unknown, packages: PackageIndex): GraphValidation => {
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
  if (JSON.stringify(input ?? null).length > LIMITS.bytes) {
    err("GRAPH_TOO_LARGE", `graph exceeds ${LIMITS.bytes} bytes`);
    return done();
  }
  const shapeProblems = checkGraphShape(input);
  if (shapeProblems.length) {
    diagnostics.push(...toDiagnostics("GRAPH_INVALID", shapeProblems));
    return done();
  }
  // The schema just checked this shape.
  const graph = input as Graph;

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
    const fn = configValidator(inst.package, manifest);
    if (fn instanceof Error) err("CONFIG_SCHEMA_INVALID", `${inst.package}: ${fn.message}`, `/instances/${id}`);
    else diagnostics.push(...toDiagnostics("CONFIG_INVALID", fn(inst.config ?? {}), `/instances/${id}/config`));
    for (const capability of manifest.capabilities ?? []) required.push({ instance: id, capability });
  }

  // 4. Ports: existence, direction, kind, schema major, cardinality.
  const edgeIds = new Set<string>();
  const producers = new Map<string, number>();
  const reactive = new Map<string, Set<string>>();
  graph.edges.forEach((edge, i) => {
    const path = `/edges/${i}`;
    if (edgeIds.has(edge.id)) err("EDGE_DUPLICATE_ID", `duplicate edge id ${edge.id}`, path);
    edgeIds.add(edge.id);

    for (const end of [edge.from, edge.to]) {
      if (!graph.instances[end.instance]) err("EDGE_UNKNOWN_INSTANCE", `${edge.id}: no instance ${end.instance}`, path);
    }
    const fromM = manifests.get(edge.from.instance);
    const toM = manifests.get(edge.to.instance);
    if (!fromM || !toM) return; // unknown or unresolved; reported above

    const out = fromM.ports.outputs?.[edge.from.port];
    const inp = toM.ports.inputs?.[edge.to.port];
    if (!out) return err("PORT_UNKNOWN", `${edge.id}: ${edge.from.instance} has no output ${edge.from.port}`, path);
    if (!inp) return err("PORT_UNKNOWN", `${edge.id}: ${edge.to.instance} has no input ${edge.to.port}`, path);
    if (out.type !== inp.type) {
      return err("PORT_KIND_MISMATCH", `${edge.id}: ${out.type} output cannot feed ${inp.type} input`, path);
    }
    const a = schemaMajor(out.schema);
    const b = schemaMajor(inp.schema);
    // No guessed coercion: name and major must match exactly; adapters come later.
    if (a.name !== b.name || a.major !== b.major) {
      return err("PORT_SCHEMA_MISMATCH", `${edge.id}: ${out.schema} is not compatible with ${inp.schema}`, path);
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
  graph.layout.panels.forEach((panel, i) => {
    if (!graph.instances[panel.instance]) err("LAYOUT_UNKNOWN_INSTANCE", `panel for missing ${panel.instance}`, `/layout/panels/${i}`);
    if (placed.has(panel.instance)) err("LAYOUT_DUPLICATE", `${panel.instance} placed twice`, `/layout/panels/${i}`);
    placed.add(panel.instance);
  });

  // 6. Grants are checked by the caller against `required`; the validator has no grant store.
  return done(required);
};
