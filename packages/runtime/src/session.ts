// The functional runtime (ADR 013): one execution session per active app revision. It runs every
// block of the graph whether or not a view shows it, carries data along edges with the semantics
// of each port kind, checks every payload, and bounds everything that could run away. Nothing here
// knows React, Tauri, or what any app is for.
import {
  collectionTarget,
  effectiveContracts,
  expandGraph,
  validateGraph,
  validatePayload,
  type Crossing,
  type ActionResult,
  type Dataset,
  type Diagnostic,
  type Reached,
  type Graph,
  type GraphContext,
  type Manifest,
  type PackageIndex,
  type PortKind,
  type RecordEnvelope,
  type SchemaLookup,
} from "@matter/protocol";
import type { Query } from "./query.js";
import type { Sandbox } from "./sandbox.js";

export const RUNTIME_LIMITS = {
  eventQueue: 256, // pending events per session; more is a runaway, not a backlog
  eventChain: 16, // events caused by events
  actionChain: 4, // actions requested while handling an action's consequences
  stepsPerFlush: 10_000,
  concurrentTasks: 16, // async operations in flight, superseded ones included until they return
  queuedTasks: 256, // waiting for a slot; one per block and key, so more means a block is misbehaving
  actionsPerSecond: 20,
  diagnostics: 20, // kept per block
} as const;

export type PortState =
  | { status: "unset" }
  | { status: "loading" }
  | { status: "ready"; value: unknown }
  | { status: "failed"; error: string };

export type Lifecycle = "initialising" | "idle" | "running" | "loading" | "ready" | "failed" | "disposed";
export type Meta = { correlationId: string; chain: number; source: string }; // source: an instance id, or "user"
export type HostError = { code: string; message: string };

/** One request for something outside the app's graph. The host checks every part of it against its own copy of the graph. */
export type HostCall = { instance: string; package: string; operation: string; args: Record<string, unknown> };
/** Which capability an operation falls under, where the two aren't the same word. */
export const capabilityFor = (operation: string) =>
  operation.startsWith("state.") ? "state.persist" : operation === "document.extract" ? "asset.read" : operation;

/** What the runtime needs from a host. Every call names the acting instance; the host checks it. */
export type HostAdapter = {
  /** Everything that isn't a collection: files, network, kept state, a model. Absent: none of it is available. */
  call?(request: HostCall, signal: AbortSignal): Promise<unknown>;
  /** Where packaged code runs. Absent: sandboxed components can't. */
  sandbox?: Sandbox;
  query(instance: string, collection: string, query?: Query): Promise<Dataset>;
  create(instance: string, collection: string, values: Record<string, unknown>): Promise<RecordEnvelope>;
  update(instance: string, collection: string, id: string, values: Record<string, unknown>, version: number): Promise<RecordEnvelope>;
  remove(instance: string, collection: string, id: string, version: number): Promise<void>;
  schema: SchemaLookup;
};

/** A block's own collection, and only the operations its manifest declares. */
export type ScopedData = {
  collection: string;
  target: [owner: string, collection: string];
  query(query?: Query): Promise<Dataset>;
  create(values: Record<string, unknown>): Promise<RecordEnvelope>;
  update(id: string, values: Record<string, unknown>, version: number): Promise<RecordEnvelope>;
  remove(id: string, version: number): Promise<void>;
};

export type Settled<T> = { ok: true; value: T } | { ok: false; error: HostError };

export type BlockContext = {
  readonly instance: string;
  readonly config: Record<string, unknown>;
  readonly manifest: Manifest;
  readonly revision: number;
  readonly data: ScopedData | undefined;
  readonly sandbox: Sandbox | undefined;
  /** Asks the host for `operation`. Refused here if this block's package doesn't declare the capability; the host decides the rest. */
  host(operation: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  readonly schema: SchemaLookup;
  /** The exact schema the collection named by `config.collectionId` is pinned to, if the host said. */
  pinnedSchema(): string | undefined;
  input(port: string): PortState;
  publish(port: string, state: PortState): boolean;
  emit(port: string, payload: unknown, cause?: Meta): void;
  request(port: string, payload: unknown, cause?: Meta): Promise<ActionResult>;
  /** Async work keyed by `key`: a newer task with the same key supersedes this one, whose `done` never runs. */
  task<T>(key: string, work: (signal: AbortSignal) => Promise<T>, done: (r: Settled<T>) => void): void;
  /** Drops the task under `key`, running or waiting: what it was for is gone. */
  cancel(key: string): void;
  /** State a view shows that isn't a port, such as the records a list displays. */
  show(state: PortState): void;
  log(level: "info" | "error" | "denied", code: string, message: string): void;
};

export type BlockImplementation = {
  /** Outputs a view sets on a person's input. Anything else is computed here. */
  viewOutputs?: readonly string[];
  /** Inputs that may stay unset without holding up `compute`. */
  optional?: readonly string[];
  start?(ctx: BlockContext): void;
  /** Pure transform: ready input values in, output values out. The session handles unset, loading and failed. */
  compute?(inputs: Record<string, unknown>, ctx: BlockContext): Record<string, unknown>;
  update?(ctx: BlockContext, changed: string[]): void;
  event?(ctx: BlockContext, port: string, payload: unknown, meta: Meta): void;
  /**
   * A view's input on one of `viewOutputs`; without it the payload is published as is. For an
   * action output the handler makes the request itself (checking first) and returns its result.
   */
  view?(ctx: BlockContext, port: string, payload: unknown): void | Promise<ActionResult>;
  perform?(ctx: BlockContext, port: string, payload: unknown, meta: Meta, signal: AbortSignal): Promise<ActionResult>;
  /** A person changing one key of a component's interaction state in its view. */
  change?(ctx: BlockContext, key: string, value: unknown): void;
  invalidate?(ctx: BlockContext): void;
  dispose?(ctx: BlockContext): void;
};

export type ImplementationIndex = ReadonlyMap<string, BlockImplementation>; // key: "builtin:<handler>", "declarative:<view>" or "sandboxed"
export type Entry = { level: "info" | "error" | "denied"; code: string; message: string; at: number };

export type BlockDiagnostics = {
  instance: string;
  package: string;
  lifecycle: Lifecycle;
  inputs: Record<string, string>;
  outputs: Record<string, string>;
  lastRun: number | null;
  lastResult: ActionResult | null;
  log: Entry[];
};

/** A trusted implementation for a manifest's entry, or why there isn't one. */
export const resolveBlock = (packages: PackageIndex, implementations: ImplementationIndex, key: string) => {
  const manifest = packages.get(key);
  if (!manifest) return { ok: false as const, code: "PACKAGE_UNRESOLVED", message: `${key} isn't installed` };
  const e = manifest.entry;
  // A composite has no code of its own: it runs as the blocks inside it.
  if (e.type === "composite") return { ok: true as const, manifest, impl: {} };
  const entry = e.type === "builtin" ? `builtin:${e.handler}` : e.type === "declarative" ? `declarative:${e.view.split(":")[0]}` : "sandboxed";
  const impl = implementations.get(entry);
  if (!impl) return { ok: false as const, code: "ENTRY_UNSUPPORTED", message: `${key} asks for ${entry}, which this version of Matter doesn't ship` };
  return { ok: true as const, manifest, impl };
};

/** A port state in words, for diagnostics: never a record's contents. */
export const summarize = (s: PortState | undefined): string => {
  if (!s || s.status === "unset") return "no data yet";
  if (s.status === "loading") return "loading";
  if (s.status === "failed") return `failed: ${s.error}`;
  const v = s.value as Partial<Dataset & RecordEnvelope> | null;
  if (v === null) return "empty (null)";
  if (typeof v !== "object") return `a ${typeof v}`;
  if (Array.isArray(v.records)) return `${v.records.length} of ${v.total} records of ${v.collection?.schema}${v.incomplete ? " (only part of the collection was looked at)" : ""}`;
  if (typeof v.id === "string" && v.collection) return `record ${v.id} v${v.version} of ${v.collection.schema}`;
  return "ready";
};

const STALE = Symbol("stale");
const unset: PortState = { status: "unset" };
const sameState = (a: PortState | undefined, b: PortState) => {
  if (!a || a.status !== b.status) return false;
  if (b.status === "ready") return JSON.stringify((a as { value: unknown }).value) === JSON.stringify(b.value);
  if (b.status === "failed") return (a as { error: string }).error === b.error;
  return true;
};
const asHostError = (e: unknown): HostError =>
  typeof e === "object" && e !== null && "code" in e && "message" in e ? { code: String(e.code), message: String(e.message) } : { code: "FAILED", message: e instanceof Error ? e.message : String(e) };
const fail = (code: string, message: string): ActionResult => ({ ok: false, code, message });
const deeper = (a: Meta | undefined, b: Meta | undefined) => (!a || (b && b.chain > a.chain) ? b : a);
/** A public port a connection passes, with the contract its component promised there. */
type Gate = { name: string; kind: PortKind; ref: string };
type Wire = { instance: string; port: string; gates: Gate[] };

type Node = {
  id: string;
  manifest: Manifest;
  impl: BlockImplementation;
  config: Record<string, unknown>;
  ctx: BlockContext;
  inputs: Map<string, PortState>;
  outputs: Map<string, PortState>;
  shown: PortState;
  dirty: Set<string>;
  tasks: Map<string, AbortController>;
  busy: AbortController | null;
  acting: Meta | undefined; // the action behind `busy`, for what it does after an await
  cause: Meta | undefined; // what made this block dirty, if an event or action did
  error: string | null;
  starting: boolean;
  lastRun: number | null;
  lastResult: ActionResult | null;
  log: Entry[];
};

export type SessionOptions = {
  graph: Graph;
  packages: PackageIndex;
  implementations: ImplementationIndex;
  host: HostAdapter;
  /**
   * "preview" sessions read collections but never write, never run actions and never reach outside.
   * "test" sessions run everything against a host made of recorded answers, and take inputs from `feed`.
   */
  mode?: "live" | "preview" | "test";
  context?: GraphContext;
};

export type Session = ReturnType<typeof createSession>;

export const createSession = ({ graph: placed, packages, implementations, host, mode = "live", context = {} }: SessionOptions) => {
  const validation = validateGraph(placed, packages, context);
  // From here on `graph` is the opened-up one. Component ids still work in the public functions below.
  const { graph, components, through } = validation.ok ? expandGraph(placed, packages) : { graph: placed, components: new Map<string, never>(), through: [] };
  const problems: Diagnostic[] = validation.diagnostics.filter((d) => d.severity === "error");
  const contracts = effectiveContracts(graph, packages, context);
  const nodes = new Map<string, Node>();
  const wires = new Map<string, Wire[]>();
  const watchers = new Map<string, Set<() => void>>();
  const listeners = new Map<string, Set<(s: PortState | unknown) => void>>();
  const queue: (Wire & { payload: unknown; meta: Meta })[] = [];
  // Who last wrote each collection from here, so the reload it causes counts as a consequence.
  const writers = new Map<string, Meta>();
  const pending = new Set<Promise<void>>();
  // Async work beyond capacity waits here, at most one entry per (block, key): the newest request.
  type Job = { node: Node; key: string; ctl: AbortController; seq: number; run: () => Promise<void> };
  const waiting: Job[] = [];
  let inFlight = 0;
  let starts = 0;
  let jobs = 0;
  let relevant: ReadonlySet<string> | null = null; // null: every block counts as relevant
  const changed = new Set<string>();
  const actionTimes: number[] = [];
  let disposed = false;
  let flushing = false;
  let scheduled = false;
  const order: string[] = [];
  let ids = 0;
  // The event or action being handled right now, so whatever a handler sets off counts as its consequence.
  let current: Meta | undefined;
  const during = <T>(meta: Meta | undefined, fn: () => T): T => {
    const before = current;
    current = meta;
    try {
      return fn();
    } finally {
      current = before;
    }
  };

  // Opening a component up must not loosen it: its public ports keep checking what passes.
  const gatesOf = (crossed: readonly Crossing[]): Gate[] =>
    crossed.flatMap(({ id, dir, port }) => {
      const p = components.get(id)?.manifest.ports[dir]?.[port];
      return p ? [{ name: `${id}.${port}`, kind: p.type, ref: p.schema }] : [];
    });
  const refusedAt = (gates: readonly Gate[], payload: unknown): string | undefined => {
    for (const g of gates) {
      const [wrong] = validatePayload(g.kind, g.ref, payload, host.schema);
      if (wrong) return `${g.name} doesn't carry this: ${wrong.path || "/"} ${wrong.message}`;
    }
    return undefined;
  };

  const kindOf = (n: Node, dir: "inputs" | "outputs", port: string): PortKind | undefined => n.manifest.ports[dir]?.[port]?.type;
  const touch = (n: Node) => changed.add(n.id);
  const record = (n: Node, level: Entry["level"], code: string, message: string) => {
    n.log.push({ level, code, message, at: Date.now() });
    if (n.log.length > RUNTIME_LIMITS.diagnostics) n.log.shift();
    if (level === "error") n.error = `${code}: ${message}`;
    touch(n);
  };
  const newMeta = (source: string, cause?: Meta): Meta => ({ correlationId: cause?.correlationId ?? `c${++ids}`, chain: cause ? cause.chain + 1 : 0, source });

  const schedule = () => {
    if (scheduled || flushing || disposed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      flush();
    });
  };

  // Values cross an edge only after they pass the producer's contract; a family-specific input
  // also refuses records of another family, so a connection can't be talked into the wrong data.
  const deliver = (from: Node, port: string, state: PortState) => {
    for (const to of wires.get(`${from.id}.${port}`) ?? []) {
      const target = nodes.get(to.instance);
      if (!target) continue;
      let next = state;
      const ref = contracts.input(to.instance, to.port);
      if (state.status === "ready" && ref && ref !== contracts.output(from.id, port)) {
        const kind = kindOf(target, "inputs", to.port)!;
        const problems = validatePayload(kind, ref, state.value, host.schema);
        if (problems.length) {
          const why = `${from.id}.${port} sent data ${to.port} can't take: ${problems[0]!.path || "/"} ${problems[0]!.message}`;
          record(target, "error", "CONNECTION_REJECTED", why);
          next = { status: "failed", error: why };
        }
      }
      const wall = next.status === "ready" ? refusedAt(to.gates, next.value) : undefined;
      if (wall) {
        record(target, "error", "CONNECTION_REJECTED", wall);
        next = { status: "failed", error: wall };
      }
      if (sameState(target.inputs.get(to.port), next)) continue;
      target.inputs.set(to.port, next);
      target.cause = deeper(target.cause, current ?? from.acting);
      target.dirty.add(to.port);
      touch(target);
    }
  };

  const publish = (n: Node, port: string, state: PortState): boolean => {
    if (disposed) return false;
    const kind = kindOf(n, "outputs", port);
    if (kind !== "value" && kind !== "query") {
      record(n, "error", "PORT_UNKNOWN", `${port} isn't a value or query output of ${n.manifest.id}`);
      return false;
    }
    if (state.status === "ready") {
      const ref = contracts.output(n.id, port) ?? n.manifest.ports.outputs![port]!.schema;
      const problems = validatePayload(kind, ref, state.value, host.schema);
      if (problems.length) {
        record(n, "error", "INVALID_PAYLOAD", `${port}: ${problems[0]!.path || "/"} ${problems[0]!.message}`);
        return false;
      }
    }
    if (state.status === "ready") n.error = null;
    if (sameState(n.outputs.get(port), state)) return true;
    n.outputs.set(port, state);
    if (state.status === "ready") n.lastRun = Date.now();
    touch(n);
    for (const fn of listeners.get(`${n.id}.${port}`) ?? []) fn(state);
    deliver(n, port, state);
    schedule();
    return true;
  };

  const emit = (n: Node, port: string, payload: unknown, meta: Meta) => {
    if (disposed) return;
    if (kindOf(n, "outputs", port) !== "event") return record(n, "error", "PORT_UNKNOWN", `${port} isn't an event output of ${n.manifest.id}`);
    const problems = validatePayload("event", contracts.output(n.id, port)!, payload, host.schema);
    if (problems.length) return record(n, "error", "INVALID_PAYLOAD", `${port}: ${problems[0]!.path || "/"} ${problems[0]!.message}`);
    if (meta.chain >= RUNTIME_LIMITS.eventChain) return record(n, "error", "EVENT_CHAIN_LIMIT", `${port}: more than ${RUNTIME_LIMITS.eventChain} events in one chain; stopped`);
    for (const fn of listeners.get(`${n.id}.${port}`) ?? []) fn(payload);
    for (const to of wires.get(`${n.id}.${port}`) ?? []) {
      if (queue.length >= RUNTIME_LIMITS.eventQueue) {
        record(n, "error", "EVENT_QUEUE_FULL", `more than ${RUNTIME_LIMITS.eventQueue} events waiting; ${port} was dropped`);
        break;
      }
      queue.push({ ...to, payload, meta });
    }
    schedule();
  };

  // A connected `enabled` input switches a block off unless it says yes; unconnected means on.
  const switchedOff = (n: Node) =>
    graph.edges.some((e) => e.to.instance === n.id && e.to.port === "enabled") &&
    !(n.inputs.get("enabled")?.status === "ready" && (n.inputs.get("enabled") as { value: unknown }).value === true);

  const perform = async (n: Node, port: string, payload: unknown, meta: Meta): Promise<ActionResult> => {
    const result = await (async (): Promise<ActionResult> => {
      if (disposed) return fail("CANCELLED", "the app was closed or changed");
      if (mode === "preview") return fail("PREVIEW", "previews never run actions");
      if (kindOf(n, "inputs", port) !== "action" || !n.impl.perform) return fail("PORT_UNKNOWN", `${port} isn't an action of ${n.manifest.id}`);
      if (switchedOff(n)) return fail("DISABLED", `${n.id} is switched off by its enabled input`);
      if (meta.chain > RUNTIME_LIMITS.actionChain) return fail("ACTION_CHAIN_LIMIT", `more than ${RUNTIME_LIMITS.actionChain} actions set off one another; stopped`);
      const now = Date.now();
      while (actionTimes.length && now - actionTimes[0]! > 1000) actionTimes.shift();
      if (actionTimes.length >= RUNTIME_LIMITS.actionsPerSecond) return fail("ACTION_RATE_LIMIT", "too many actions in one second; stopped");
      const problems = validatePayload("action", contracts.input(n.id, port)!, payload, host.schema);
      if (problems.length) return fail("INVALID_PAYLOAD", `${port}: ${problems[0]!.path || "/"} ${problems[0]!.message}`);
      // One at a time and never retried: a second request while one runs is refused, not queued.
      if (n.busy) return fail("BUSY", `${n.id} is still working on the last request`);
      actionTimes.push(now);
      const ctl = new AbortController();
      n.busy = ctl;
      n.acting = meta;
      touch(n);
      try {
        const r = await during(meta, () => n.impl.perform!(n.ctx, port, payload, meta, ctl.signal));
        if (disposed || ctl.signal.aborted) return fail("CANCELLED", "the app was closed or changed while this ran");
        return validatePayload("event", "matter.result@1", r, host.schema).length ? fail("INVALID_RESULT", `${n.id} returned something that isn't a result`) : r;
      } catch (e) {
        const err = asHostError(e);
        return fail(err.code, err.message);
      } finally {
        n.busy = null;
        n.acting = undefined;
        touch(n);
        schedule();
      }
    })();
    n.lastResult = result;
    n.lastRun = Date.now();
    if (result.ok) record(n, "info", "ACTION_OK", `${port} done${result.recordId ? ` (record ${result.recordId})` : ""}`);
    else record(n, /GRANT|DENIED|SCOPE|WRONG_COLLECTION/.test(result.code) ? "denied" : result.code === "CONFIRMATION_REQUIRED" ? "info" : "error", result.code, result.message);
    if (!result.ok) n.error = result.code === "CONFIRMATION_REQUIRED" ? n.error : `${result.code}: ${result.message}`;
    else n.error = null;
    flushNow();
    return result;
  };

  const request = (n: Node, port: string, payload: unknown, meta: Meta): Promise<ActionResult> => {
    if (kindOf(n, "outputs", port) !== "action") return Promise.resolve(fail("PORT_UNKNOWN", `${port} isn't an action output of ${n.manifest.id}`));
    if (switchedOff(n)) return Promise.resolve(fail("DISABLED", `${n.id} is switched off by its enabled input`));
    const problems = validatePayload("action", contracts.output(n.id, port)!, payload, host.schema);
    if (problems.length) return Promise.resolve(fail("INVALID_PAYLOAD", `${port}: ${problems[0]!.path || "/"} ${problems[0]!.message}`));
    const to = wires.get(`${n.id}.${port}`)?.[0];
    const target = to && nodes.get(to.instance);
    if (!to || !target) return Promise.resolve(fail("NOT_CONNECTED", `${n.id}.${port} isn't connected to an action`));
    const wall = refusedAt(to.gates, payload);
    if (wall) return Promise.resolve(fail("INVALID_PAYLOAD", wall));
    return perform(target, to.port, payload, meta);
  };

  const scoped = (n: Node): ScopedData | undefined => {
    const local = n.config.collectionId;
    const caps = new Set(n.manifest.capabilities ?? []);
    if (typeof local !== "string" || ![...caps].some((c) => c.startsWith("collection."))) return undefined;
    const need = (cap: string) => {
      if (disposed) throw { code: "CANCELLED", message: "the app was closed or changed" };
      if (!caps.has(cap)) throw { code: "GRANT_MISSING", message: `${n.manifest.id} doesn't declare ${cap}` };
      if (cap !== "collection.read" && mode === "preview") throw { code: "PREVIEW", message: "previews never write" };
    };
    const target = collectionTarget(graph, local);
    const writing = () => {
      need("collection.write");
      const meta = current ?? n.acting;
      if (meta) writers.set(target.join("/"), meta);
    };
    // The collection is fixed by this block's own config: data arriving on a port can't redirect it.
    return {
      collection: local,
      target,
      query: async (q) => (need("collection.read"), host.query(n.id, local, q)),
      create: async (values) => (writing(), host.create(n.id, local, values)),
      update: async (id, values, version) => (writing(), host.update(n.id, local, id, values, version)),
      remove: async (id, version) => (writing(), host.remove(n.id, local, id, version)),
    };
  };

  const contextFor = (n: Omit<Node, "ctx">): BlockContext => {
    const self = () => nodes.get(n.id)!;
    return {
      instance: n.id,
      config: n.config,
      manifest: n.manifest,
      revision: graph.revision,
      get data() {
        return scoped(self());
      },
      sandbox: host.sandbox,
      host: async (operation, args, signal) => {
        const capability = capabilityFor(operation);
        if (disposed || signal.aborted) throw { code: "CANCELLED", message: "the app was closed or changed" };
        if (!n.manifest.capabilities?.includes(capability)) throw { code: "GRANT_MISSING", message: `${n.manifest.id} doesn't declare ${capability}` };
        if (mode === "preview") throw { code: "PREVIEW", message: "previews never reach outside the app" };
        if (!host.call) throw { code: "UNSUPPORTED", message: `${operation} isn't available here` };
        return host.call({ instance: n.id, package: graph.instances[n.id]!.package, operation, args }, signal);
      },
      schema: host.schema,
      pinnedSchema: () => (typeof n.config.collectionId === "string" ? context.pins?.get(n.config.collectionId) : undefined),
      input: (port) => self().inputs.get(port) ?? unset,
      publish: (port, state) => publish(self(), port, state),
      emit: (port, payload, cause) => emit(self(), port, payload, newMeta(n.id, cause ?? current ?? self().acting)),
      request: (port, payload, cause) => request(self(), port, payload, newMeta(n.id, cause ?? current ?? self().acting)),
      task: (key, work, done) => {
        const node = self();
        if (disposed) return;
        // Superseded, never lost: the older request (running or waiting) is dropped, this one is kept.
        node.tasks.get(key)?.abort();
        const queued = waiting.findIndex((j) => j.node === node && j.key === key);
        if (queued >= 0) waiting.splice(queued, 1);
        else if (inFlight >= RUNTIME_LIMITS.concurrentTasks && waiting.length >= RUNTIME_LIMITS.queuedTasks) {
          record(node, "error", "TOO_MUCH_WORK", `more than ${RUNTIME_LIMITS.queuedTasks} operations waiting; ${key} was not started`);
          return;
        }
        const ctl = new AbortController();
        const cause = current ?? node.acting;
        node.tasks.set(key, ctl);
        touch(node);
        const run = () => {
          inFlight++;
          let started: ReturnType<typeof work>;
          try {
            started = during(cause, () => work(ctl.signal));
          } catch (e) {
            started = Promise.reject(e);
          }
          const p: Promise<void> = started
            .then((value) => ({ ok: true as const, value }), (e: unknown) => ({ ok: false as const, error: asHostError(e) }))
            .then((r) => (disposed || ctl.signal.aborted ? STALE : r))
            .then((r) => {
              if (node.tasks.get(key) === ctl) node.tasks.delete(key);
              if (r === STALE) return;
              touch(node);
              during(cause, () => done(r));
              flushNow();
            })
            .finally(() => {
              inFlight--;
              pending.delete(p);
              pump();
            });
          pending.add(p);
          return p;
        };
        const job: Job = { node, key, ctl, seq: ++jobs, run };
        if (inFlight < RUNTIME_LIMITS.concurrentTasks) return void run();
        if (!waiting.some((j) => j.node === node)) record(node, "info", "TASK_QUEUED", `waiting for one of ${RUNTIME_LIMITS.concurrentTasks} slots`);
        waiting.push(job);
      },
      cancel: (key) => {
        const node = self();
        node.tasks.get(key)?.abort();
        node.tasks.delete(key);
        const queued = waiting.findIndex((j) => j.node === node && j.key === key);
        if (queued >= 0) waiting.splice(queued, 1);
        touch(node);
      },
      show: (state) => {
        const node = self();
        node.shown = state;
        if (state.status === "ready") node.error = null;
        touch(node);
        schedule();
      },
      log: (level, code, message) => record(self(), level, code, message),
    };
  };

  const runCompute = (n: Node) => {
    const values: Record<string, unknown> = {};
    const outs = Object.entries(n.manifest.ports.outputs ?? {}).filter(([, p]) => p.type === "value" || p.type === "query");
    const all = (s: PortState) => outs.forEach(([port]) => publish(n, port, s));
    for (const [port, p] of Object.entries(n.manifest.ports.inputs ?? {})) {
      if (p.type !== "value" && p.type !== "query") continue;
      const s = n.inputs.get(port) ?? unset;
      if (s.status === "ready") values[port] = s.value;
      else if (s.status === "failed") return all({ status: "failed", error: `${port}: ${s.error}` });
      else if (s.status === "loading") return all({ status: "loading" });
      else if (!n.impl.optional?.includes(port)) return all(unset);
    }
    try {
      const out = n.impl.compute!(values, n.ctx);
      n.error = null;
      for (const [port] of outs) if (port in out) publish(n, port, { status: "ready", value: out[port] });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const code = typeof (e as { code?: unknown })?.code === "string" ? (e as { code: string }).code : "COMPUTE_FAILED";
      record(n, "error", code, message);
      all({ status: "failed", error: message });
    }
  };

  const guarded = (n: Node, what: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      record(n, "error", "BLOCK_FAILED", `${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // Topological order over reactive edges, ties by id, so a flush recomputes each block once and
  // always in the same order.
  const flush = () => {
    if (flushing || disposed) return;
    flushing = true;
    let steps = 0;
    try {
      for (;;) {
        let progressed = false;
        for (const id of order) {
          const n = nodes.get(id)!;
          if (!n.dirty.size) continue;
          if (++steps > RUNTIME_LIMITS.stepsPerFlush) throw new Error("runaway");
          const ports = [...n.dirty];
          const cause = n.cause;
          n.dirty.clear();
          n.cause = undefined;
          progressed = true;
          during(cause, () => {
            if (n.impl.compute) runCompute(n);
            else if (n.impl.update) guarded(n, "update", () => n.impl.update!(n.ctx, ports));
          });
        }
        if (progressed) continue;
        const e = queue.shift();
        if (!e) break;
        if (++steps > RUNTIME_LIMITS.stepsPerFlush) throw new Error("runaway");
        const n = nodes.get(e.instance);
        if (!n) continue;
        if (kindOf(n, "inputs", e.port) !== "event" || !n.impl.event) continue;
        // The receiving side decides what it takes: generic records sent on can still be the wrong family here.
        const ref = contracts.input(n.id, e.port);
        const [wrong] = ref ? validatePayload("event", ref, e.payload, host.schema) : [];
        const refused = wrong ? `${e.meta.source}'s event isn't something ${e.port} takes: ${wrong.path || "/"} ${wrong.message}` : refusedAt(e.gates, e.payload);
        if (refused) {
          record(n, "error", "CONNECTION_REJECTED", refused);
          continue;
        }
        during(e.meta, () => guarded(n, `event ${e.port}`, () => n.impl.event!(n.ctx, e.port, e.payload, e.meta)));
      }
    } catch (e) {
      if (!(e instanceof Error && e.message === "runaway")) throw e;
      queue.length = 0;
      for (const n of nodes.values()) n.dirty.clear();
      problems.push({ code: "RUNAWAY", severity: "error", message: `more than ${RUNTIME_LIMITS.stepsPerFlush} steps in one update; stopped` });
    } finally {
      flushing = false;
      notify();
    }
  };
  const flushNow = () => (flushing ? undefined : flush());

  // Oldest relevant job first; every fourth start takes the oldest of all, so nothing waits forever.
  const take = (): Job => {
    const i = ++starts % 4 === 0 || !relevant ? 0 : Math.max(0, waiting.findIndex((j) => relevant!.has(j.node.id)));
    return waiting.splice(i, 1)[0]!;
  };
  const pump = () => {
    while (!disposed && inFlight < RUNTIME_LIMITS.concurrentTasks && waiting.length) void take().run();
  };

  const notify = () => {
    const ids = [...changed];
    changed.clear();
    for (const id of ids) for (const fn of watchers.get(id) ?? []) fn();
    for (const fn of watchers.get("*") ?? []) if (ids.length) fn();
  };

  const lifecycle = (n: Node): Lifecycle => {
    if (disposed) return "disposed";
    if (n.starting) return "initialising";
    // A refused read logs as "denied", not "error", but the block still has nothing to give.
    if (n.error || [...n.outputs.values(), n.shown].some((s) => s.status === "failed")) return "failed";
    if (n.busy) return "running";
    if (n.tasks.size || [...n.outputs.values()].some((s) => s.status === "loading")) return "loading";
    if ([...n.outputs.values(), n.shown].some((s) => s.status === "ready")) return "ready";
    return "idle";
  };

  // ---------- build ----------

  if (!problems.length) {
    for (const [id, inst] of Object.entries(graph.instances)) {
      const resolved = resolveBlock(packages, implementations, inst.package);
      if (!resolved.ok) {
        problems.push({ code: resolved.code, severity: resolved.code === "PACKAGE_UNRESOLVED" ? "warning" : "error", message: `${id}: ${resolved.message}`, path: `/instances/${id}` });
        if (resolved.code === "PACKAGE_UNRESOLVED") continue;
      }
      const manifest = packages.get(inst.package)!;
      const base = {
        id, manifest, impl: resolved.ok ? resolved.impl : {}, config: structuredClone(inst.config ?? {}),
        inputs: new Map(), outputs: new Map(), shown: unset, dirty: new Set<string>(), tasks: new Map(), busy: null, acting: undefined, cause: undefined,
        error: resolved.ok ? null : `${resolved.code}: ${resolved.message}`, starting: false, lastRun: null, lastResult: null, log: [],
      } satisfies Omit<Node, "ctx">;
      nodes.set(id, { ...base, ctx: contextFor(base) });
    }
    graph.edges.forEach((e, i) => {
      if (!nodes.has(e.from.instance) || !nodes.has(e.to.instance)) return;
      const key = `${e.from.instance}.${e.from.port}`;
      wires.set(key, [...(wires.get(key) ?? []), { ...e.to, gates: gatesOf(through[i] ?? []) }]);
    });
    const indegree = new Map([...nodes.keys()].map((id) => [id, 0]));
    const next = new Map<string, string[]>();
    for (const e of graph.edges) {
      const kind = nodes.get(e.to.instance) && kindOf(nodes.get(e.to.instance)!, "inputs", e.to.port);
      if ((kind === "value" || kind === "query") && nodes.has(e.from.instance)) {
        indegree.set(e.to.instance, indegree.get(e.to.instance)! + 1);
        next.set(e.from.instance, [...(next.get(e.from.instance) ?? []), e.to.instance]);
      }
    }
    const ready = [...indegree].filter(([, d]) => d === 0).map(([id]) => id).sort();
    while (ready.length) {
      const id = ready.shift()!;
      order.push(id);
      for (const to of next.get(id) ?? []) {
        indegree.set(to, indegree.get(to)! - 1);
        if (indegree.get(to) !== 0) continue;
        ready.push(to);
        ready.sort();
      }
    }
    // Blocks start upstream first, so a transform's first look at its inputs already has data.
    flushing = true;
    for (const id of order) {
      const n = nodes.get(id)!;
      if (n.error) continue;
      n.starting = true;
      guarded(n, "start", () => n.impl.start?.(n.ctx));
      n.starting = false;
      if (n.impl.compute) n.dirty.add("*");
      touch(n);
    }
    flushing = false;
    flush();
  }

  // ---------- public surface ----------

  // A component is addressed by its public ports; these find the blocks behind them.
  const leaves = (instance: string) => (components.has(instance) ? [...nodes.keys()].filter((id) => id.startsWith(`${instance}/`)) : [instance]);
  const behind = (instance: string, dir: "inputs" | "outputs", port: string): Reached[] => {
    const c = components.get(instance);
    if (!c) return [{ instance, port, through: [] }];
    const hit = Object.hasOwn(c[dir], port) ? c[dir][port] : undefined;
    return hit ? [hit].flat() : [];
  };
  // What the outside sees of an inner output. Checked once per state, since views ask on every draw.
  const passed = new WeakMap<PortState, PortState>();
  const outward = (state: PortState, gates: readonly Gate[]): PortState => {
    if (state.status !== "ready" || !gates.length) return state;
    const known = passed.get(state);
    if (known) return known;
    const wall = refusedAt(gates, state.value);
    const seen: PortState = wall ? { status: "failed", error: wall } : state;
    passed.set(state, seen);
    return seen;
  };
  const overall = (instance: string): Lifecycle => {
    const all = leaves(instance).flatMap((id) => (nodes.get(id) ? [lifecycle(nodes.get(id)!)] : []));
    return (["disposed", "failed", "initialising", "running", "loading", "ready"] as const).find((l) => all.includes(l)) ?? (all.length ? "idle" : "failed");
  };

  const node = (instance: string) => {
    const n = nodes.get(instance);
    if (!n) throw new Error(`no running block ${instance}`);
    return n;
  };

  return {
    schema: host.schema,
    revision: graph.revision,
    appId: graph.appId,
    mode,
    /** The graph that runs: components replaced by the blocks inside them. */
    graph,
    components,
    get problems(): readonly Diagnostic[] {
      return problems;
    },
    get disposed() {
      return disposed;
    },
    has: (instance: string) => nodes.has(instance) || components.has(instance),
    input(instance: string, port: string): PortState {
      const [e] = behind(instance, "inputs", port);
      return (e && nodes.get(e.instance)?.inputs.get(e.port)) ?? unset;
    },
    output(instance: string, port: string): PortState {
      const [e] = behind(instance, "outputs", port);
      const state = e && nodes.get(e.instance)?.outputs.get(e.port);
      return state ? outward(state, gatesOf(e.through)) : unset;
    },
    shown: (instance: string): PortState => nodes.get(instance)?.shown ?? unset,
    lifecycle: overall,
    /** The first thing wrong inside a block or component, in words. */
    error: (instance: string): string | null => leaves(instance).map((id) => nodes.get(id)?.error).find(Boolean) ?? null,
    lastResult: (instance: string) => nodes.get(instance)?.lastResult ?? null,
    contract: (instance: string, dir: "inputs" | "outputs", port: string) => (dir === "inputs" ? contracts.input(instance, port) : contracts.output(instance, port)),

    /** Re-render hook for views: called after any change to that block ("*": any block). */
    watch(instance: string, fn: () => void) {
      const sets = leaves(instance).map((id) => {
        const set = watchers.get(id) ?? new Set();
        watchers.set(id, set.add(fn));
        return set;
      });
      return () => sets.forEach((set) => set.delete(fn));
    },

    /** An output's occurrences. Value and query outputs replay their current state; events never replay. */
    on(instance: string, name: string, fn: (s: PortState | unknown) => void) {
      const [e] = behind(instance, "outputs", name);
      if (!e) throw new Error(`${instance} has no output ${name}`);
      const { port } = e;
      const n = node(e.instance);
      const key = `${n.id}.${port}`;
      const set = listeners.get(key) ?? new Set();
      const kind = kindOf(n, "outputs", port);
      const gates = gatesOf(e.through);
      const state = kind === "value" || kind === "query";
      const hear = (s: PortState | unknown) => {
        if (state) return fn(outward(s as PortState, gates));
        const wall = refusedAt(gates, s);
        if (wall) record(n, "error", "INVALID_PAYLOAD", wall);
        else fn(s);
      };
      set.add(hear);
      listeners.set(key, set);
      if (state) hear(n.outputs.get(port) ?? unset);
      return () => void set.delete(hear);
    },

    /** A view reporting a person's input on one of its block's view outputs. */
    dispatch(instance: string, port: string, payload: unknown = {}): Promise<ActionResult | undefined> {
      if (disposed) return Promise.resolve(fail("CANCELLED", "the app was closed or changed"));
      const n = node(instance);
      if (!n.impl.viewOutputs?.includes(port)) {
        record(n, "error", "NOT_A_VIEW_OUTPUT", `${port} isn't set by ${instance}'s view`);
        return Promise.resolve(fail("NOT_A_VIEW_OUTPUT", `${port} isn't set by ${instance}'s view`));
      }
      const kind = kindOf(n, "outputs", port);
      // The person acted on this block; whatever it sets off downstream was set off by this block.
      if (kind === "action") {
        const meta = newMeta(instance);
        if (!n.impl.view) return request(n, port, payload, meta);
        try {
          return Promise.resolve(during(meta, () => n.impl.view!(n.ctx, port, payload)) ?? fail("NOTHING_SENT", `${instance} didn't send ${port}`));
        } catch (e) {
          const err = asHostError(e);
          return Promise.resolve(fail(err.code, err.message));
        }
      }
      if (kind === "event") emit(n, port, payload, newMeta(instance));
      else if (n.impl.view) guarded(n, "view", () => n.impl.view!(n.ctx, port, payload));
      else publish(n, port, { status: "ready", value: payload });
      return Promise.resolve(undefined);
    },

    /** A person running a block's own action from its view. */
    invoke: (instance: string, port: string, payload: unknown = {}) => perform(node(instance), port, payload, newMeta("user")),

    /** A person pressing something in a component's view that triggers one of its event or action inputs. */
    async send(instance: string, port: string, payload: unknown = {}): Promise<ActionResult | undefined> {
      if (disposed) return fail("CANCELLED", "the app was closed or changed");
      const ends = behind(instance, "inputs", port);
      const meta = newMeta("user"); // one press, however many blocks it reaches
      let result: ActionResult | undefined;
      for (const e of ends) {
        const n = node(e.instance);
        const kind = kindOf(n, "inputs", e.port);
        const gates = gatesOf(e.through);
        const wall = refusedAt(gates, payload);
        if (wall) return fail("INVALID_PAYLOAD", wall);
        if (kind === "action") result = await perform(n, e.port, payload, meta);
        else if (kind === "event") queue.push({ instance: e.instance, port: e.port, gates, payload, meta });
        else return fail("PORT_UNKNOWN", `${port} isn't an event or action of ${instance}`);
      }
      if (!ends.length) return fail("PORT_UNKNOWN", `${instance} has no input ${port}`);
      schedule();
      return result;
    },

    /** A person changing a component's interaction state in its view. */
    change(instance: string, key: string, value: unknown) {
      if (disposed) return;
      const n = node(instance);
      guarded(n, "view", () => n.impl.change?.(n.ctx, key, value));
      flushNow();
    },

    /** Sets an input as if something were connected to it. Only tests have that power. */
    feed(instance: string, port: string, value: unknown) {
      if (mode !== "test") throw new Error("only a test session takes inputs from outside");
      for (const e of behind(instance, "inputs", port)) {
        const n = node(e.instance);
        const kind = kindOf(n, "inputs", e.port);
        if (kind !== "value" && kind !== "query") throw new Error(`${port} isn't a value or query input of ${instance}`);
        const problems = validatePayload(kind, contracts.input(n.id, e.port)!, value, host.schema);
        if (problems.length) throw new Error(`${port}: ${problems[0]!.path || "/"} ${problems[0]!.message}`);
        const wall = refusedAt(gatesOf(e.through), value);
        if (wall) throw new Error(wall);
        n.inputs.set(e.port, { status: "ready", value });
        n.dirty.add(e.port);
        touch(n);
      }
      schedule();
    },

    /** A committed change to a collection, from the host. Blocks reading that collection reload. */
    invalidate(change: { owner: string; collection: string } | { all: true }) {
      if (disposed) return;
      const key = "all" in change ? "" : `${change.owner}/${change.collection}`;
      const cause = writers.get(key);
      writers.delete(key);
      for (const n of nodes.values()) {
        const local = n.config.collectionId;
        if (!n.impl.invalidate || typeof local !== "string") continue;
        const [owner, collection] = collectionTarget(graph, local);
        if ("all" in change || (change.owner === owner && change.collection === collection)) during(cause, () => guarded(n, "invalidate", () => n.impl.invalidate!(n.ctx)));
      }
      flushNow();
    },

    diagnostics(): BlockDiagnostics[] {
      return [...nodes.values()].map((n) => ({
        instance: n.id,
        package: graph.instances[n.id]!.package,
        lifecycle: lifecycle(n),
        inputs: Object.fromEntries(Object.keys(n.manifest.ports.inputs ?? {}).map((p) => [p, kindOf(n, "inputs", p) === "value" || kindOf(n, "inputs", p) === "query" ? summarize(n.inputs.get(p)) : kindOf(n, "inputs", p)!])),
        outputs: Object.fromEntries(Object.keys(n.manifest.ports.outputs ?? {}).map((p) => [p, kindOf(n, "outputs", p) === "value" || kindOf(n, "outputs", p) === "query" ? summarize(n.outputs.get(p)) : kindOf(n, "outputs", p)!])),
        lastRun: n.lastRun,
        lastResult: n.lastResult,
        log: [...n.log],
      }));
    },

    /**
     * The blocks a person can see right now. Their work, and the work of every block feeding
     * them, starts first when operations have to wait. `null`: no preference.
     */
    focus(instances: readonly string[] | null) {
      if (!instances) return void (relevant = null);
      const feeds = new Map<string, string[]>();
      for (const e of graph.edges) feeds.set(e.to.instance, [...(feeds.get(e.to.instance) ?? []), e.from.instance]);
      const seen = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        for (const up of feeds.get(id) ?? []) visit(up);
      };
      instances.flatMap(leaves).forEach(visit);
      relevant = seen;
    },

    stats: () => ({ running: inFlight, waiting: waiting.length }),

    /** Resolves once no update is scheduled and no task is pending. For tests and shutdown. */
    async idle() {
      while (scheduled || pending.size) {
        await Promise.all([...pending]);
        await new Promise((r) => setTimeout(r, 0));
      }
    },

    dispose() {
      if (disposed) return;
      for (const n of nodes.values()) {
        for (const ctl of n.tasks.values()) ctl.abort();
        n.busy?.abort();
        guarded(n, "dispose", () => n.impl.dispose?.(n.ctx));
      }
      disposed = true;
      queue.length = 0;
      waiting.length = 0;
      for (const n of nodes.values()) touch(n);
      notify();
      watchers.clear();
      listeners.clear();
    },
  };
};
