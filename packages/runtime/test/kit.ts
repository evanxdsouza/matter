// Shared pieces for the headless tests: schemas, a graph builder, and a session over the fake host.
import { expandGraph, validateGraph, type Graph, type Manifest, type SchemaDefinition } from "@matter/protocol";
import { hostGrants } from "../src/access.js";
import { libraryImplementations, libraryManifests } from "../src/library.js";
import { createInterpreter, type Sandbox } from "../src/sandbox.js";
import { createSession, type BlockImplementation, type HostCall, type SessionOptions } from "../src/session.js";
import { createWorld } from "./fake-host.js";

export const schema = (id: string, version: string, properties: SchemaDefinition["definition"]["properties"], required: string[] = []): SchemaDefinition => ({
  apiVersion: "matter/schema/v1", id, version, title: id, definition: { type: "object", required, properties },
});

export const assignment = schema("student.assignment", "1.0.0", {
  title: { type: "string", minLength: 1 },
  subject: { type: "string" },
  deadline: { type: ["string", "null"], format: "date" },
  completed: { type: "boolean", default: false },
}, ["title", "completed"]);

export const contact = schema("crm.contact", "1.0.0", {
  name: { type: "string", minLength: 1 },
  company: { type: "string" },
  stage: { type: "string", enum: ["lead", "active", "lost"] },
  lastContacted: { type: ["string", "null"], format: "date" },
}, ["name", "stage"]);

export const library = new Map<string, Manifest>(libraryManifests.map((m) => [`${m.id}@${m.version}`, m]));
export const lib = (name: string) => `matter.${name}@1.0.0`;
export const lib11 = (name: string) => `matter.${name}@1.1.0`;

export const graph = (appId: string, instances: Graph["instances"], edges: string[] = [], bindings?: Graph["bindings"], revision = 1): Graph => ({
  schemaVersion: 1, appId, revision, instances, layout: { panels: [] }, ...(bindings ? { bindings } : {}),
  edges: edges.map((e) => {
    const [from, to] = e.split(" -> ") as [string, string];
    const [fi, fp] = from.split(".") as [string, string];
    const [ti, tp] = to.split(".") as [string, string];
    return { id: e, from: { instance: fi, port: fp }, to: { instance: ti, port: tp } };
  }),
});

/** What the person approved for `g`: every block grant it needs, with the host's scope and binding keys. */
export const approved = (g: Graph, packages: ReadonlyMap<string, Manifest> = library) =>
  new Set(hostGrants(expandGraph(g, packages).graph, validateGraph(g, packages).required.map((r) => `${r.instance}:${r.capability}`)));

export const testBlock = (id: string, ports: Manifest["ports"], extra: Partial<Manifest> = {}): Manifest => ({
  apiVersion: "matter/v1", id, version: "1.0.0", kind: "transform", title: id, ports, entry: { type: "builtin", handler: id },
  configSchema: { type: "object" }, ...extra,
});

export const sandbox = createInterpreter();

export const start = (
  world: ReturnType<typeof createWorld>,
  g: Graph,
  opts: { packages?: Map<string, Manifest>; impls?: [string, BlockImplementation][]; grants?: Set<string>; mode?: SessionOptions["mode"]; context?: SessionOptions["context"]; delay?: (op: string) => Promise<void>; outside?: (call: HostCall, signal: AbortSignal) => unknown; sandbox?: Sandbox } = {},
) => {
  const packages = opts.packages ?? library;
  let current = g;
  const host = world.hostFor(() => current, opts.grants ?? approved(g, packages), { delay: opts.delay, packages, sandbox: opts.sandbox ?? sandbox, outside: opts.outside });
  const session = createSession({ graph: g, packages, implementations: new Map([...libraryImplementations, ...(opts.impls ?? [])]), host, mode: opts.mode, context: opts.context });
  const unwatch = world.watch((c) => session.invalidate(c));
  return { session, host, stop: () => (unwatch(), session.dispose()), swap: (next: Graph) => (current = next) };
};

export const value = (s: { status: string; value?: unknown }) => (s.status === "ready" ? s.value : s.status);
export const titles = (s: { status: string; value?: unknown }, field = "title") =>
  s.status === "ready" ? (s.value as { records: { values: Record<string, unknown> }[] }).records.map((r) => r.values[field]) : s.status;

/** A promise you resolve by hand, for ordering async replies. */
export const deferred = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
};
