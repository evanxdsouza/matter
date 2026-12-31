// Matter's generic functional blocks: trusted handlers for the manifests in library.json. They
// know records, fields and comparisons; they know nothing about what any collection is for.
import { validateRecord, type ActionResult, type Dataset, type Manifest, type RecordValue } from "@matter/protocol";
import type { BlockContext, BlockImplementation, Meta, PortState, ScopedData } from "./session.js";
import manifests from "./library.json" with { type: "json" };

// The JSON is checked by validateManifest in the tests and by the host at startup.
export const libraryManifests = manifests as unknown as Manifest[];

const ready = (value: unknown): PortState => ({ status: "ready", value });
const fail = (code: string, message: string): ActionResult => ({ ok: false, code, message });
const text = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);

const needField = (ctx: BlockContext, ds: Dataset, field: string) => {
  if (!ctx.schema(ds.collection.schema)?.definition.properties?.[field]) throw new Error(`${ds.collection.schema} has no field "${field}"`);
};

/** Loads the block's own collection on start and after every committed change to it. */
export const collectionSource = (port?: string): BlockImplementation => {
  const load = (ctx: BlockContext, first: boolean) => {
    const data = ctx.data;
    const put = (s: PortState) => {
      if (port) ctx.publish(port, s);
      ctx.show(s);
    };
    if (!data) return ctx.log("error", "NO_COLLECTION", "set which collection this block reads");
    // Only the first load says "loading"; a refresh keeps the old records until the new ones land.
    if (first) put({ status: "loading" });
    const limit = typeof ctx.config.limit === "number" ? ctx.config.limit : 500;
    ctx.task("load", () => data.query({ limit }), (r) => {
      if (!r.ok) {
        ctx.log(/GRANT/.test(r.error.code) ? "denied" : "error", r.error.code, r.error.message);
        return put({ status: "failed", error: r.error.message });
      }
      const doc = ctx.schema(r.value.collection.schema);
      // Records flagged by an old migration don't fit; leave them out and say how many.
      const fits = doc ? r.value.records.filter((rec) => validateRecord(doc, rec.values).length === 0) : r.value.records;
      const gremlins = r.value.records.length - fits.length;
      if (gremlins) ctx.log("info", "RECORDS_LEFT_OUT", `${gremlins} record(s) don't match ${r.value.collection.schema} and were left out; fix them in the Data tab`);
      put(ready({ ...r.value, records: fits, total: r.value.total - gremlins }));
    });
  };
  return { start: (ctx) => load(ctx, true), invalidate: (ctx) => load(ctx, false) };
};

// ---------- selection ----------

const picks = new WeakMap<BlockContext, { id: string | null; touched: boolean }>();

// The output follows the record, not the moment it was picked: a newer version replaces it, and
// a record that leaves the list becomes an explicit null. Nothing picked yet stays unset.
const follow = (ctx: BlockContext, port: string) => {
  const pick = picks.get(ctx);
  if (!pick?.touched) return;
  const input = ctx.input("records");
  if (input.status !== "ready") return;
  const ds = input.value as Dataset;
  const found = pick.id === null ? undefined : ds.records.find((r) => r.id === pick.id);
  ctx.publish(port, ready(found ? ({ ...found, collection: ds.collection, ...(ds.fields ? { fields: ds.fields } : {}) } satisfies RecordValue) : null));
};
const choose = (ctx: BlockContext, payload: unknown, port: string) => {
  const id = typeof payload === "object" && payload !== null && "id" in payload && typeof payload.id === "string" ? payload.id : null;
  picks.set(ctx, { id, touched: true });
  follow(ctx, port);
};

// ---------- filters, order and sums ----------

type Op = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains" | "empty" | "notEmpty";
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
const comparable = (a: unknown, b: unknown) => (typeof a === typeof b && (typeof a === "number" || typeof a === "string") ? (a < (b as typeof a) ? -1 : a > (b as typeof a) ? 1 : 0) : undefined);

export const matches = (v: unknown, op: Op, want: unknown): boolean => {
  const c = comparable(v, want);
  switch (op) {
    case "eq": return (v ?? null) === want;
    case "ne": return (v ?? null) !== want;
    case "lt": return c !== undefined && c < 0;
    case "lte": return c !== undefined && c <= 0;
    case "gt": return c !== undefined && c > 0;
    case "gte": return c !== undefined && c >= 0;
    case "contains":
      if (typeof v === "string" && typeof want === "string") return v.toLowerCase().includes(want.toLowerCase());
      return Array.isArray(v) && v.includes(want);
    case "empty": return isEmpty(v);
    case "notEmpty": return !isEmpty(v);
  }
};

// Code-unit order, not the locale's: the same records sort the same way on every machine.
const byField = (field: string, desc: boolean) => (a: Dataset["records"][number], b: Dataset["records"][number]) => {
  const x = a.values[field];
  const y = b.values[field];
  if (isEmpty(x) !== isEmpty(y)) return isEmpty(x) ? 1 : -1;
  const c = comparable(x, y) ?? (typeof x === "boolean" && typeof y === "boolean" ? Number(x) - Number(y) : 0);
  return (desc ? -c : c) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};

// ---------- actions ----------

const done = async (ctx: BlockContext, meta: Meta, work: (data: ScopedData) => Promise<ActionResult>): Promise<ActionResult> => {
  const data = ctx.data;
  const result = data ? await work(data).catch((e: unknown) => {
    const err = typeof e === "object" && e !== null && "code" in e ? (e as { code: string; message?: string }) : { code: "FAILED", message: String(e) };
    return fail(String(err.code), String(err.message ?? err.code));
  }) : fail("NO_COLLECTION", "set which collection this block writes to");
  ctx.emit("done", result, meta);
  return result;
};

/** The record on the block's `record` input, if this block may write it. */
const target = (ctx: BlockContext, data: ScopedData): RecordValue | ActionResult => {
  const s = ctx.input("record");
  if (s.status !== "ready" || s.value === null) return fail("NO_RECORD", "no record is selected");
  const rec = s.value as RecordValue;
  if (rec.fields) return fail("PROJECTED", "this record only has some of its fields; connect the full records instead");
  const [owner, collection] = data.target;
  // A connection carries data, not authority: this block writes only its own configured collection.
  if (rec.collection.owner !== owner || rec.collection.id !== collection) {
    return fail("WRONG_COLLECTION", `the record comes from ${rec.collection.id}, but this block writes to ${data.collection}`);
  }
  return rec;
};
const isResult = (v: RecordValue | ActionResult): v is ActionResult => "ok" in v;

export const libraryImplementations = new Map<string, BlockImplementation>([
  ["builtin:query", collectionSource("records")],
  ["builtin:selectedRecord", { optional: [], event: (ctx, _port, payload) => choose(ctx, payload, "record"), update: (ctx) => follow(ctx, "record") }],
  ["builtin:constant", { start: (ctx) => void ctx.publish("value", ready(ctx.config.value ?? null)) }],
  ["builtin:filter", {
    compute: ({ records }, ctx) => {
      const ds = records as Dataset;
      const field = text(ctx.config.field, "");
      needField(ctx, ds, field);
      const kept = ds.records.filter((r) => matches(r.values[field], ctx.config.op as Op, ctx.config.value ?? null));
      return { records: { ...ds, records: kept, total: kept.length } };
    },
  }],
  ["builtin:sort", {
    compute: ({ records }, ctx) => {
      const ds = records as Dataset;
      const field = text(ctx.config.field, "");
      needField(ctx, ds, field);
      return { records: { ...ds, records: [...ds.records].sort(byField(field, ctx.config.desc === true)) } };
    },
  }],
  ["builtin:count", { compute: ({ records }) => ({ count: (records as Dataset).records.length }) }],
  ["builtin:project", {
    compute: ({ records }, ctx) => {
      const ds = records as Dataset;
      const fields = (ctx.config.fields as string[]).filter((f) => (needField(ctx, ds, f), true));
      const keep = (values: Record<string, unknown>) => Object.fromEntries(fields.filter((f) => f in values).map((f) => [f, values[f]]));
      return { records: { ...ds, fields, records: ds.records.map((r) => ({ ...r, values: keep(r.values) })) } };
    },
  }],
  ["builtin:aggregate", {
    compute: ({ records }, ctx) => {
      const ds = records as Dataset;
      const field = text(ctx.config.field, "");
      needField(ctx, ds, field);
      const nums = ds.records.map((r) => r.values[field]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      if (!nums.length) return { result: null };
      const sum = nums.reduce((a, b) => a + b, 0);
      const op = ctx.config.op;
      return { result: op === "avg" ? sum / nums.length : op === "min" ? Math.min(...nums) : op === "max" ? Math.max(...nums) : sum };
    },
  }],
  ["builtin:table", { viewOutputs: ["selected"] }],
  ["builtin:recordDetail", {}],
  ["builtin:display", {}],
  ["builtin:button", { viewOutputs: ["press"] }],
  ["builtin:recordSelector", { viewOutputs: ["selected"], view: (ctx, _port, payload) => choose(ctx, payload, "selected"), update: (ctx) => follow(ctx, "selected") }],
  ["builtin:createRecord", {
    perform: (ctx, _port, _payload, meta) => done(ctx, meta, async (data) => {
      const rec = await data.create({ ...(ctx.config.values as Record<string, unknown>) });
      return { ok: true, recordId: rec.id, version: rec.version };
    }),
  }],
  ["builtin:updateRecord", {
    perform: (ctx, _port, _payload, meta) => done(ctx, meta, async (data) => {
      const rec = target(ctx, data);
      if (isResult(rec)) return rec;
      const next = { ...rec.values, ...(ctx.config.set as Record<string, unknown>) };
      const doc = ctx.schema(rec.collection.schema);
      const problems = doc ? validateRecord(doc, next) : [{ path: "", message: `${rec.collection.schema} isn't registered` }];
      if (problems.length) return fail("INVALID", `the change doesn't fit ${rec.collection.schema}: ${problems[0]!.path || "/"} ${problems[0]!.message}`);
      const saved = await data.update(rec.id, next, rec.version);
      return { ok: true, recordId: saved.id, version: saved.version };
    }),
  }],
  ["builtin:deleteRecord", {
    perform: (ctx, _port, _payload, meta) => done(ctx, meta, async (data) => {
      // No chain of blocks can delete: only a person's confirm in this block's own view does.
      if (meta.source !== "user") return fail("CONFIRMATION_REQUIRED", "confirm the delete in the Delete Record block");
      const rec = target(ctx, data);
      if (isResult(rec)) return rec;
      await data.remove(rec.id, rec.version);
      return { ok: true, recordId: rec.id };
    }),
  }],
]);
