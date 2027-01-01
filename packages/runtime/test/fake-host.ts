// An in-memory host with the real host's rules that matter to the runtime: per-app collections,
// one-hop bindings, grant + scope checks per instance, schema validation with defaults, optimistic
// versions, and change notices sent only after a write succeeded. Nothing here is the Tauri host;
// src-tauri's own tests cover that.
import { applyDefaults, collectionTarget, expandGraph, schemaRef, validateRecord, type Dataset, type Graph, type PackageIndex, type RecordEnvelope, type SchemaDefinition } from "@matter/protocol";
import { hostGrants } from "../src/access.js";
import { runQuery, type Query } from "../src/query.js";
import type { Sandbox } from "../src/sandbox.js";
import { capabilityFor, type HostAdapter, type HostCall } from "../src/session.js";

type Stored = { pin: string; records: Map<string, RecordEnvelope>; stamps: Map<string, { created: number; updated: number }> };
export type Change = { owner: string; collection: string } | { all: true };

export const createWorld = (schemas: SchemaDefinition[]) => {
  const registry = new Map(schemas.map((s) => [schemaRef(s), s]));
  const collections = new Map<string, Stored>(); // "owner/collection"
  const watchers = new Set<(c: Change) => void>();
  const calls: { app: string; instance: string; op: string }[] = [];
  let next = 0;
  let clock = 0;
  const stamp = (c: Stored, id: string) => {
    const at = ++clock;
    c.stamps.set(id, { created: c.stamps.get(id)?.created ?? at, updated: at });
  };

  const grab = (key: string) => {
    const c = collections.get(key);
    if (!c) throw { code: "NOT_FOUND", message: `no collection ${key}` };
    return c;
  };
  const changed = (c: Change) => [...watchers].forEach((fn) => fn(c));

  const world = {
    calls,
    schema: (ref: string) => registry.get(ref),
    addSchema: (s: SchemaDefinition) => void registry.set(schemaRef(s), s),
    createCollection(owner: string, name: string, pin: string, rows: Record<string, unknown>[] = []) {
      const c: Stored = { pin, records: new Map(), stamps: new Map() };
      collections.set(`${owner}/${name}`, c);
      for (const values of rows) {
        const id = `r${++next}`;
        c.records.set(id, { id, version: 1, values: applyDefaults(registry.get(pin)!, values) });
        stamp(c, id);
      }
      return [...c.records.keys()];
    },
    records: (owner: string, name: string) => [...grab(`${owner}/${name}`).records.values()],
    watch(fn: (c: Change) => void) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    /** A person editing in the Data tab: no block grants, still validated, still announced. */
    personUpdate(owner: string, name: string, id: string, values: Record<string, unknown>) {
      const c = grab(`${owner}/${name}`);
      const rec = c.records.get(id)!;
      c.records.set(id, { ...rec, version: rec.version + 1, values });
      stamp(c, id);
      changed({ owner, collection: name });
    },
    personDelete(owner: string, name: string, id: string) {
      grab(`${owner}/${name}`).records.delete(id);
      changed({ owner, collection: name });
    },
    /** The Data tab's migration: every record must fit `pin` (defaults filled in) or nothing moves. */
    migrate(owner: string, name: string, pin: string) {
      const c = grab(`${owner}/${name}`);
      const doc = registry.get(pin)!;
      const moved = [...c.records.values()].map((r) => ({ ...r, version: r.version + 1, values: applyDefaults(doc, r.values) }));
      const misfit = moved.find((r) => validateRecord(doc, r.values).length);
      if (misfit) throw { code: "INVALID", message: `record ${misfit.id} doesn't fit ${pin}` };
      c.pin = pin;
      for (const r of moved) (c.records.set(r.id, r), stamp(c, r.id));
      changed({ owner, collection: name });
    },
    changed,

    /** The adapter one app's session gets. `grants` are what that app holds, host keys included. */
    hostFor(app: () => Graph, grants: Set<string>, opts: { delay?: (op: string) => Promise<void>; packages?: PackageIndex; sandbox?: Sandbox; outside?: (call: HostCall, signal: AbortSignal) => unknown } = {}): HostAdapter & { grants: Set<string> } {
      const opened = () => (opts.packages ? expandGraph(app(), opts.packages).graph : app());
      const allowed = (instance: string, cap: string) => {
        const g = opened();
        if (!g.instances[instance]) throw { code: "GRANT_MISSING", message: `${instance} is not part of ${g.appId}` };
        if (!grants.has(`${instance}:${cap}`)) throw { code: "GRANT_MISSING", message: `${instance}:${cap} has not been granted` };
        if (!grants.has(hostGrants(g, [`${instance}:${cap}`])[1]!)) throw { code: "GRANT_MISSING", message: `${instance}'s access changed since it was allowed` };
        calls.push({ app: g.appId, instance, op: cap });
      };
      const authorize = (instance: string, cap: string, local: string) => {
        const g = opened();
        const inst = g.instances[instance];
        if (!inst) throw { code: "GRANT_MISSING", message: `${instance} is not part of ${g.appId}` };
        if (!grants.has(`${instance}:${cap}`)) throw { code: "GRANT_MISSING", message: `${instance}:${cap} has not been granted` };
        if (inst.config?.collectionId !== local) throw { code: "GRANT_MISSING", message: `${instance} is not bound to collection ${local}` };
        const scope = hostGrants(g, [`${instance}:${cap}`])[1]!;
        if (!grants.has(scope)) throw { code: "GRANT_MISSING", message: `${instance}'s access changed since it was allowed` };
        const [owner, name] = collectionTarget(g, local);
        if (g.bindings?.[local] && !grants.has(`@bind:${local}=${owner}/${name}`)) throw { code: "GRANT_MISSING", message: `using ${owner}'s ${name} has not been allowed` };
        calls.push({ app: g.appId, instance, op: cap });
        return [owner, name] as const;
      };
      const wait = async (op: string) => opts.delay && (await opts.delay(op));
      const check = (pin: string, values: Record<string, unknown>) => {
        const problems = validateRecord(registry.get(pin)!, values);
        if (problems.length) throw { code: "INVALID", message: `${problems[0]!.path} ${problems[0]!.message}` };
      };
      return {
        grants,
        schema: (ref) => registry.get(ref),
        sandbox: opts.sandbox,
        async call(request, signal) {
          allowed(request.instance, capabilityFor(request.operation));
          const real = opened().instances[request.instance]!.package;
          if (request.package !== real) throw { code: "GRANT_MISSING", message: `${request.instance} runs ${real}, not ${request.package}` };
          if (!opts.outside) throw { code: "UNSUPPORTED", message: `no answer for ${request.operation}` };
          return opts.outside(request, signal);
        },
        async query(instance, local, q?: Query): Promise<Dataset> {
          const [owner, name] = authorize(instance, "collection.read", local);
          // Like the host: checked after the grant, and not the same thing as a missing collection.
          const c = collections.get(`${owner}/${name}`);
          if (!c) throw { code: "COLLECTION_UNINITIALIZED", message: `${local} has no records yet` };
          // Read now, answer later: a slow reply carries the data as it was when asked.
          const rows = [...c.records.values()].map((record) => ({ record, ...c.stamps.get(record.id)! }));
          const page = runQuery(rows, q ?? {}, registry.get(c.pin)!);
          await wait("query");
          return { collection: { owner, id: name, schema: c.pin }, ...page, ...(q?.offset ? { offset: q.offset } : {}) };
        },
        async create(instance, local, values) {
          const [owner, name] = authorize(instance, "collection.write", local);
          await wait("create");
          const c = grab(`${owner}/${name}`);
          const full = applyDefaults(registry.get(c.pin)!, values);
          check(c.pin, full);
          const rec = { id: `r${++next}`, version: 1, values: full };
          c.records.set(rec.id, rec);
          stamp(c, rec.id);
          changed({ owner, collection: name });
          return structuredClone(rec);
        },
        async update(instance, local, id, values, version) {
          const [owner, name] = authorize(instance, "collection.write", local);
          await wait("update");
          const c = grab(`${owner}/${name}`);
          check(c.pin, values);
          const rec = c.records.get(id);
          if (!rec) throw { code: "NOT_FOUND", message: `no record ${id}` };
          if (rec.version !== version) throw { code: "VERSION_CONFLICT", message: `record ${id} is at version ${rec.version}, not ${version}` };
          const saved = { id, version: version + 1, values };
          c.records.set(id, saved);
          stamp(c, id);
          changed({ owner, collection: name });
          return structuredClone(saved);
        },
        async remove(instance, local, id, version) {
          const [owner, name] = authorize(instance, "collection.write", local);
          await wait("remove");
          const c = grab(`${owner}/${name}`);
          if (c.records.get(id)?.version !== version) throw { code: "VERSION_CONFLICT", message: `record ${id} changed` };
          c.records.delete(id);
          changed({ owner, collection: name });
        },
      };
    },
  };
  return world;
};
