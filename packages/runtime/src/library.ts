// Matter's generic functional blocks: trusted handlers for the manifests in library.json. They
// know records, fields and comparisons; they know nothing about what any collection is for.
import { applyDefaults, isComplete, validateRecord, type ActionResult, type Dataset, type Manifest, type RecordValue, type SchemaDefinition } from "@matter/protocol";
import type { BlockContext, BlockImplementation, Meta, PortState, ScopedData } from "./session.js";
import { generalImplementations } from "./general.js";
import { sandboxedBlock } from "./sandboxed.js";
import { QUERY_LIMITS, type Query, type QueryOp } from "./query.js";
import manifests from "./library.json" with { type: "json" };

// The JSON is checked by validateManifest in the tests and by the host at startup.
export const libraryManifests = manifests as unknown as Manifest[];

const ready = (value: unknown): PortState => ({ status: "ready", value });
const fail = (code: string, message: string): ActionResult => ({ ok: false, code, message });
const text = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);

const needField = (ctx: BlockContext, ds: Dataset, field: string) => {
  if (!ctx.schema(ds.collection.schema)?.definition.properties?.[field]) throw new Error(`${ds.collection.schema} has no field "${field}"`);
};

/** A failure that says what kind it is, so diagnostics show the code rather than COMPUTE_FAILED. */
export const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
const partial = (what: string, ds: Dataset) =>
  coded("PARTIAL_RESULT", `${what} would cover only the ${ds.records.length} of ${ds.total} records that were loaded; narrow the Collection Query (1.1.0) instead, where the host sees every match`);

const firstQuery = (ctx: BlockContext): Query => ({ limit: typeof ctx.config.limit === "number" ? ctx.config.limit : 500 });

/**
 * Loads the block's own collection on start and after every committed change to it. `shape`
 * says which records to ask for; by default the first `limit` (≤ 500) in creation order.
 * `retry` may look at a reply and ask again instead (a page that no longer exists).
 */
export const collectionSource = (port?: string, shape: (ctx: BlockContext) => Query = firstQuery, retry?: (ctx: BlockContext, ds: Dataset) => boolean): BlockImplementation => {
  const load = (ctx: BlockContext, first: boolean) => {
    const data = ctx.data;
    const put = (s: PortState) => {
      // A declarative package may or may not declare the output; it always shows what it read.
      if (port && ctx.manifest.ports.outputs?.[port]) ctx.publish(port, s);
      ctx.show(s);
    };
    if (!data) return ctx.log("error", "NO_COLLECTION", "set which collection this block reads");
    let query: Query;
    try {
      query = shape(ctx);
    } catch (e) {
      ctx.log("error", "QUERY_INVALID", e instanceof Error ? e.message : String(e));
      return put({ status: "failed", error: e instanceof Error ? e.message : String(e) });
    }
    // Only the first load says "loading"; a refresh keeps the old records until the new ones land.
    if (first) put({ status: "loading" });
    ctx.task("load", () => data.query(query), (r) => {
      if (!r.ok) {
        // Not created yet is "no records yet", which isn't a failure and isn't "not allowed".
        if (r.error.code === "COLLECTION_UNINITIALIZED") {
          ctx.log("info", r.error.code, r.error.message);
          return put({ status: "unset" });
        }
        ctx.log(/GRANT/.test(r.error.code) ? "denied" : "error", r.error.code, r.error.message);
        return put({ status: "failed", error: r.error.message });
      }
      if (retry?.(ctx, r.value)) return load(ctx, false);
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

// ---------- Collection Query 1.1.0: the host filters, sorts, searches, pages and sums ----------

const pageOf = new WeakMap<BlockContext, number>();

const hostQuery = (ctx: BlockContext): Query => {
  const c = ctx.config;
  const size = typeof c.pageSize === "number" ? c.pageSize : QUERY_LIMITS.defaultPage;
  const filter = [...((c.filter as Query["filter"]) ?? [])];
  const where = ctx.input("where");
  if (typeof c.whereField === "string" && where.status === "ready" && where.value !== null && where.value !== "") {
    filter.push({ field: c.whereField, op: (c.whereOp as QueryOp | undefined) ?? "eq", value: where.value });
  }
  const said = ctx.input("search");
  const term = said.status === "ready" && typeof said.value === "string" ? said.value.trim() : "";
  const fields = (c.searchFields as string[] | undefined) ?? [];
  if (term && !fields.length) throw new Error("set which fields search looks in");
  return {
    filter,
    sort: (c.sort as Query["sort"]) ?? [],
    ...(term ? { search: { fields, term } } : {}),
    ...(Array.isArray(c.summarize) && c.summarize.length ? { summarize: c.summarize as string[] } : {}),
    limit: size,
    offset: (pageOf.get(ctx) ?? 0) * size,
  };
};

// Deleting records can leave the page you were on past the end: go to the last one that exists.
const lastPage = (ctx: BlockContext, ds: Dataset) => {
  const size = typeof ctx.config.pageSize === "number" ? ctx.config.pageSize : QUERY_LIMITS.defaultPage;
  const last = Math.max(0, Math.ceil(ds.total / size) - 1);
  if ((pageOf.get(ctx) ?? 0) <= last) return false;
  pageOf.set(ctx, last);
  return true;
};

const pagedSource = (): BlockImplementation => {
  const base = collectionSource("records", hostQuery, lastPage);
  return {
    ...base,
    optional: ["search", "where"],
    // A new search or filter value starts again from the first page.
    update: (ctx) => {
      pageOf.set(ctx, 0);
      base.invalidate!(ctx);
    },
    event: (ctx, _port, payload) => {
      const n = typeof payload === "number" && Number.isFinite(payload) ? Math.max(0, Math.floor(payload)) : 0;
      if ((pageOf.get(ctx) ?? 0) === n) return;
      pageOf.set(ctx, n);
      base.invalidate!(ctx);
    },
  };
};

// ---------- selection ----------

const picks = new WeakMap<BlockContext, { id: string | null; touched: boolean }>();

// The output follows the record, not the moment it was picked: a newer version replaces it, and
// a record that leaves the list becomes an explicit null. Nothing picked yet stays unset.
const follow = (ctx: BlockContext, port: string) => {
  const pick = picks.get(ctx);
  if (!pick?.touched) return;
  const input = ctx.input("records");
  // Records that failed or went away take the pick with them: nothing may still write to it.
  if (input.status === "failed") return void ctx.publish(port, { status: "failed", error: `the records this pick came from failed: ${input.error}` });
  if (input.status === "unset") return void ctx.publish(port, ready(null));
  if (input.status !== "ready") return;
  const ds = input.value as Dataset;
  const found = pick.id === null ? undefined : ds.records.find((r) => r.id === pick.id);
  // Not on this page isn't gone from the collection; keep it (writes still check its version).
  if (!found && pick.id !== null && !isComplete(ds)) return;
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

// ---------- logic ----------
// Fixed operations on plain values: no expressions, no scripts, nothing a block's config can run.

const LETTERS = ["a", "b", "c", "d"] as const;
const present = (inputs: Record<string, unknown>) => LETTERS.filter((k) => k in inputs).map((k) => inputs[k]);
const asText = (v: unknown) => (v === null || v === undefined ? null : String(v));

const logic: [string, BlockImplementation][] = [
  ["builtin:compare", { optional: ["b"], compute: ({ a, b }, ctx) => ({ result: matches(a ?? null, ctx.config.op as Op, b === undefined ? (ctx.config.value ?? null) : b) }) }],
  // Nothing connected yet is "no answer" (null), which an enabled input reads as off.
  ["builtin:allOf", { optional: [...LETTERS], compute: (inputs) => { const v = present(inputs); return { result: v.length ? v.every((x) => x === true) : null }; } }],
  ["builtin:anyOf", { optional: [...LETTERS], compute: (inputs) => { const v = present(inputs); return { result: v.length ? v.some((x) => x === true) : null }; } }],
  ["builtin:not", { compute: ({ a }) => ({ result: typeof a === "boolean" ? !a : null }) }],
  ["builtin:condition", {
    optional: ["when", "then", "otherwise"],
    compute: (inputs, ctx) =>
      inputs.when === true
        ? { value: "then" in inputs ? inputs.then : (ctx.config.thenValue ?? null) }
        : { value: "otherwise" in inputs ? inputs.otherwise : (ctx.config.otherwiseValue ?? null) },
  }],
  ["builtin:coalesce", { optional: [...LETTERS], compute: (inputs, ctx) => ({ value: present(inputs).find((v) => !isEmpty(v)) ?? ctx.config.fallback ?? null }) }],
  ["builtin:textTransform", {
    optional: ["other"],
    compute: ({ text: t, other }, ctx) => {
      const v = asText(t);
      const extra = text(ctx.config.text, "");
      if (v === null) return { value: null };
      switch (ctx.config.op) {
        case "lowercase": return { value: v.toLowerCase() };
        case "uppercase": return { value: v.toUpperCase() };
        case "prefix": return { value: extra + v };
        case "suffix": return { value: v + extra };
        case "join": return { value: other === undefined || other === null ? v : v + extra + String(other) };
        default: return { value: v.trim() };
      }
    },
  }],
  ["builtin:collectionLookup", {
    compute: ({ records, key }, ctx) => {
      const ds = records as Dataset;
      const field = text(ctx.config.field, "");
      needField(ctx, ds, field);
      if (key === null || key === undefined) return { record: null };
      const hit = ds.records.find((r) => r.values[field] === key);
      // Not on the page that loaded isn't "no such record".
      if (!hit && !isComplete(ds)) throw partial("A lookup", ds);
      return { record: hit ? ({ ...hit, collection: ds.collection, ...(ds.fields ? { fields: ds.fields } : {}) } satisfies RecordValue) : null };
    },
  }],
  ["builtin:recordField", {
    compute: ({ record }, ctx) => {
      const rec = record as RecordValue | null;
      const field = text(ctx.config.field, "");
      if (!rec) return { value: null };
      if (rec.fields && !rec.fields.includes(field)) throw coded("FIELD_UNKNOWN", `${field} was left out of these records by a projection`);
      const v = rec.values[field] ?? null;
      if (typeof v === "object" && v !== null) throw coded("NOT_A_VALUE", `${field} holds ${Array.isArray(v) ? "a list" : "several values"}, not one value`);
      return { value: v };
    },
  }],
];

// ---------- inputs ----------

type InputKind = "text" | "number" | "checkbox" | "select" | "multi" | "date" | "search";
const KIND_OF: Record<string, InputKind> = {
  "matter.text-input": "text", "matter.text-area": "text", "matter.number-input": "number", "matter.checkbox": "checkbox",
  "matter.select": "select", "matter.multi-select": "multi", "matter.date-input": "date", "matter.search-input": "search",
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (s: string) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** What a person's entry means for this input: the typed value it sends on, or why it can't. */
export const checkEntry = (manifestId: string, config: Record<string, unknown>, raw: unknown): { value: unknown; error: string | null } => {
  const c = config as { required?: boolean; minLength?: number; maxLength?: number; min?: number | string; max?: number | string; integer?: boolean; options?: { value: unknown }[]; maxItems?: number };
  const kind = KIND_OF[manifestId];
  const allowed = (v: unknown) => !c.options || c.options.some((o) => o.value === v);
  const empty = raw === null || raw === undefined || raw === "" || (Array.isArray(raw) && raw.length === 0) || (kind === "checkbox" && raw === false);
  if (empty) {
    const none = kind === "multi" ? [] : kind === "checkbox" ? false : null;
    return { value: none, error: c.required ? (kind === "checkbox" ? "must be ticked" : "is required") : null };
  }
  switch (kind) {
    case "text":
    case "search": {
      if (typeof raw !== "string") return { value: null, error: "must be text" };
      const term = kind === "search" ? raw.trim() : raw;
      if (kind === "search" && !term) return { value: null, error: null };
      const len = [...term].length;
      if (c.minLength !== undefined && len < c.minLength) return { value: null, error: `needs at least ${c.minLength} characters` };
      if (c.maxLength !== undefined && len > c.maxLength) return { value: null, error: `must be at most ${c.maxLength} characters` };
      return { value: term, error: null };
    }
    case "number": {
      const n = typeof raw === "string" ? Number(raw.trim()) : raw;
      if (typeof n !== "number" || !Number.isFinite(n)) return { value: null, error: "must be a number" };
      if (c.integer && !Number.isInteger(n)) return { value: null, error: "must be a whole number" };
      if (typeof c.min === "number" && n < c.min) return { value: null, error: `must be at least ${c.min}` };
      if (typeof c.max === "number" && n > c.max) return { value: null, error: `must be at most ${c.max}` };
      return { value: n, error: null };
    }
    case "checkbox":
      return raw === true ? { value: true, error: null } : { value: null, error: "must be ticked or not" };
    case "select":
      return (typeof raw === "string" || typeof raw === "number") && allowed(raw) ? { value: raw, error: null } : { value: null, error: "isn't one of the choices" };
    case "multi": {
      if (!Array.isArray(raw) || !raw.every((v) => (typeof v === "string" || typeof v === "number") && allowed(v))) return { value: [], error: "has something that isn't one of the choices" };
      const picked = [...new Set(raw)];
      if (c.maxItems !== undefined && picked.length > c.maxItems) return { value: [], error: `pick at most ${c.maxItems}` };
      return { value: picked, error: null };
    }
    case "date": {
      if (typeof raw !== "string" || !realDate(raw)) return { value: null, error: "must be a date like 2027-01-31" };
      if (typeof c.min === "string" && raw < c.min) return { value: null, error: `must be on or after ${c.min}` };
      if (typeof c.max === "string" && raw > c.max) return { value: null, error: `must be on or before ${c.max}` };
      return { value: raw, error: null };
    }
    default:
      return { value: null, error: `${manifestId} isn't an input` };
  }
};

// Interaction state lives in the session only: never saved, gone when the app or revision changes.
const entered = (ctx: BlockContext, raw: unknown) => {
  const { value, error } = checkEntry(ctx.manifest.id, ctx.config, raw);
  ctx.publish("value", ready(value));
  ctx.publish("valid", ready(error === null));
  ctx.show(ready({ raw: raw ?? null, error }));
};
const initialOf = (ctx: BlockContext) => ctx.config.initial ?? (KIND_OF[ctx.manifest.id] === "multi" ? [] : null);

// ---------- forms ----------

type FormState = {
  draft: Record<string, unknown>;
  base: { id: string; version: number } | null;
  dirty: boolean;
  /** The record changed after editing began; saving will be refused, not merged. */
  stale: boolean;
  result: ActionResult | null;
  /** The submit still running, and the entries it took. */
  sending?: { draft: Record<string, unknown>; reply: Promise<ActionResult> };
};
const forms = new WeakMap<BlockContext, FormState>();

const formSchema = (ctx: BlockContext): SchemaDefinition | undefined => {
  const rec = ctx.input("record");
  const ref = rec.status === "ready" && rec.value ? (rec.value as RecordValue).collection.schema : ctx.pinnedSchema();
  return ref ? ctx.schema(ref) : undefined;
};
const formFields = (ctx: BlockContext, doc: SchemaDefinition) => {
  const all = Object.keys(doc.definition.properties ?? {});
  const wanted = ctx.config.fields as string[] | undefined;
  return wanted ? wanted.filter((f) => all.includes(f)) : all;
};
const isEdit = (ctx: BlockContext) => ctx.config.mode === "edit";

// A blank entry means "no value". Creating, it's left out so the schema's default or required rule
// decides; editing, it clears the field (null, or "" for text that can't be null). Typed digits
// become numbers; anything else is left for the schema check to name.
const cleaned = (doc: SchemaDefinition, draft: Record<string, unknown>, fields: string[], edit: boolean) => {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (!(f in draft)) continue;
    const node = doc.definition.properties?.[f];
    const types = ([] as string[]).concat(node?.type ?? []);
    const v = draft[f];
    if (v === "" || v === undefined || v === null) {
      if (edit) out[f] = types.includes("null") || !types.includes("string") ? null : "";
      continue;
    }
    const numeric = (types.includes("number") || types.includes("integer")) && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v));
    out[f] = numeric ? Number(v) : v;
  }
  return out;
};

/** The values a submit would write, and each field's problem. */
const formCheck = (ctx: BlockContext, st: FormState) => {
  const doc = formSchema(ctx);
  if (!doc) return { doc, values: {}, errors: { "": "this form's collection has no schema yet" } };
  const fields = formFields(ctx, doc);
  const values = cleaned(doc, st.draft, fields, isEdit(ctx));
  const rec = ctx.input("record");
  const record = rec.status === "ready" ? (rec.value as RecordValue | null) : null;
  const errors: Record<string, string> = {};
  if (isEdit(ctx) && !record) errors[""] = "pick a record to edit";
  const whole = isEdit(ctx) && record ? { ...record.values, ...values } : applyDefaults(doc, values);
  for (const p of validateRecord(doc, whole)) {
    const field = p.path.split("/")[1] ?? "";
    errors[fields.includes(field) ? field : ""] ??= fields.includes(field) || !field ? p.message : `${field} ${p.message}`;
  }
  return { doc, values, errors };
};
const formShow = (ctx: BlockContext, st: FormState) => {
  const { doc, values, errors } = formCheck(ctx, st);
  const valid = Object.keys(errors).length === 0;
  ctx.publish("values", ready(values));
  ctx.publish("valid", ready(valid));
  const required = new Set(doc?.definition.required ?? []);
  const fields = doc ? formFields(ctx, doc).map((name) => ({ name, required: required.has(name), ...doc.definition.properties![name] })) : [];
  ctx.show(ready({ schema: doc ? `${doc.id}@${doc.version}` : null, fields, draft: st.draft, errors, dirty: st.dirty, stale: st.stale, result: st.result, mode: isEdit(ctx) ? "edit" : "create" }));
  return { values, errors, valid };
};
const formLoad = (ctx: BlockContext, st: FormState) => {
  const rec = ctx.input("record");
  const record = rec.status === "ready" ? (rec.value as RecordValue | null) : null;
  if (!isEdit(ctx)) return;
  if (!record) return void Object.assign(st, { draft: {}, base: null, dirty: false, stale: false, result: null });
  const doc = formSchema(ctx);
  if (st.base?.id === record.id && st.dirty) {
    // Someone else's change mid-edit: keep the person's words, and say the save will be refused.
    if (record.version !== st.base.version) st.stale = true;
    return;
  }
  const fields = doc ? formFields(ctx, doc) : [];
  Object.assign(st, { draft: Object.fromEntries(fields.filter((f) => f in record.values).map((f) => [f, record.values[f]])), base: { id: record.id, version: record.version }, dirty: false, stale: false, result: null });
};
const formFresh = (): FormState => ({ draft: {}, base: null, dirty: false, stale: false, result: null });

const formImpl: BlockImplementation = {
  viewOutputs: ["values", "submit"],
  optional: ["record"],
  start: (ctx) => {
    const st = formFresh();
    forms.set(ctx, st);
    formLoad(ctx, st);
    formShow(ctx, st);
  },
  update: (ctx) => {
    const st = forms.get(ctx)!;
    formLoad(ctx, st);
    formShow(ctx, st);
  },
  event: (ctx, port) => {
    if (port !== "reset") return;
    const st = formFresh();
    forms.set(ctx, st);
    formLoad(ctx, st);
    formShow(ctx, st);
  },
  view: (ctx, port, payload) => {
    const st = forms.get(ctx)!;
    if (port === "values" && payload === null) {
      // The person discarding their edits: back to the record as it is now, or an empty form.
      const fresh = formFresh();
      forms.set(ctx, fresh);
      formLoad(ctx, fresh);
      formShow(ctx, fresh);
      return;
    }
    if (port === "values") {
      const edits = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
      Object.assign(st, { draft: { ...st.draft, ...edits }, dirty: true, result: null });
      formShow(ctx, st);
      return;
    }
    // Pressed twice with nothing changed in between: one save, one answer.
    if (st.sending?.draft === st.draft) return st.sending.reply;
    const { values, errors, valid } = formShow(ctx, st);
    if (!valid) {
      const [field, message] = Object.entries(errors)[0]!;
      st.result = fail("INVALID", field ? `${field} ${message}` : message);
      formShow(ctx, st);
      return Promise.resolve(st.result);
    }
    const { draft: sent, base } = st;
    const reply = ctx.request("submit", isEdit(ctx) && base ? { values, base } : { values }).then((r) => {
      if (st.sending?.reply === reply) delete st.sending;
      ctx.emit("submitted", r);
      if (forms.get(ctx) !== st) return r; // reset while it ran
      if (isEdit(ctx) && st.base?.id !== base?.id) {
        // Another record is in the form now. Its entries aren't this answer's to touch, but a lost save still gets said.
        if (r.ok) return r;
        st.result = fail(r.code, `the one you had open before wasn't saved: ${r.message}`);
      } else if (r.ok && isEdit(ctx)) {
        const version = r.version ?? base!.version;
        const rec = ctx.input("record");
        const now = rec.status === "ready" ? (rec.value as RecordValue | null) : null;
        // What was typed while it saved is still unsaved.
        Object.assign(st, { base: { id: base!.id, version }, dirty: st.dirty && st.draft !== sent, stale: now?.id === base!.id && now.version > version, result: r });
      } else if (r.ok) {
        const typedSince = Object.entries(st.draft).filter(([f, v]) => v !== sent[f]);
        Object.assign(st, { ...formFresh(), draft: Object.fromEntries(typedSince), dirty: typedSince.length > 0, result: r });
      } else st.result = r; // the person's entries stay, to fix and try again
      formShow(ctx, st);
      return r;
    });
    st.sending = { draft: sent, reply };
    return reply;
  },
};

// ---------- actions ----------

const done = async (ctx: BlockContext, meta: Meta, work: (data: ScopedData) => Promise<ActionResult>): Promise<ActionResult> => {
  const data = ctx.data;
  const result = data ? await work(data).catch((e: unknown) => {
    const err = typeof e === "object" && e !== null && "code" in e ? (e as { code: string; message?: string }) : { code: "FAILED", message: String(e) };
    return fail(String(err.code), String(err.message ?? err.code));
  }) : fail("NO_COLLECTION", "set which collection this block writes to");
  ctx.emit("done", result, meta);
  const outcome = result.ok ? "succeeded" : "failed";
  if (ctx.manifest.ports.outputs?.[outcome]) ctx.emit(outcome, result, meta);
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
type Submission = { values: Record<string, unknown>; base?: { id: string; version: number } };
const connectedValues = (ctx: BlockContext) => {
  const s = ctx.input("values");
  // Half-loaded values would write a record missing fields the person thinks they filled.
  if (s.status === "loading" || s.status === "failed") throw coded("VALUES_NOT_READY", s.status === "failed" ? `the connected values failed: ${s.error}` : "the connected values are still loading");
  return s.status === "ready" && s.value ? (s.value as Record<string, unknown>) : {};
};
const misfit = (schema: string, p: { path: string; message: string }) => fail("INVALID", `the values don't fit ${schema}: ${p.path.replace(/^\//, "") || "the record"} ${p.message}`);

export const libraryImplementations = new Map<string, BlockImplementation>([
  ...generalImplementations,
  ["sandboxed", sandboxedBlock],
  ["builtin:query", collectionSource("records")],
  ["builtin:collectionQuery", pagedSource()],
  ["builtin:selectedRecord", { optional: [], event: (ctx, _port, payload) => choose(ctx, payload, "record"), update: (ctx) => follow(ctx, "record") }],
  ["builtin:constant", { start: (ctx) => void ctx.publish("value", ready(ctx.config.value ?? null)) }],
  ["builtin:filter", {
    compute: ({ records }, ctx) => {
      const ds = records as Dataset;
      const field = text(ctx.config.field, "");
      needField(ctx, ds, field);
      const kept = ds.records.filter((r) => matches(r.values[field], ctx.config.op as Op, ctx.config.value ?? null));
      // What's left of a slice isn't what's left of the collection: say so instead of guessing a total.
      const { summary: _summary, offset: _offset, ...rest } = ds;
      return { records: isComplete(ds) ? { ...rest, records: kept, total: kept.length } : { ...rest, records: kept, total: kept.length, incomplete: true as const } };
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
  // The host counted every match, so `total` is exact even when only a page was loaded.
  ["builtin:count", {
    compute: ({ records }) => {
      const ds = records as Dataset;
      if (ds.incomplete) throw partial("A count", ds);
      return { count: ds.total };
    },
  }],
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
      const op = ctx.config.op;
      const pick = (s: { count: number; sum: number | null; min: number | null; max: number | null }) =>
        s.count === 0 ? null : op === "avg" ? s.sum! / s.count : op === "min" ? s.min : op === "max" ? s.max : s.sum;
      // The host's summary covers every match; without one, only a complete dataset can be summed here.
      const fromHost = ds.summary?.[field];
      if (fromHost) return { result: pick(fromHost) };
      if (!isComplete(ds)) throw partial("A summary", ds);
      const nums = ds.records.map((r) => r.values[field]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      return { result: pick({ count: nums.length, sum: nums.reduce((a, b) => a + b, 0), min: nums.reduce((a, b) => Math.min(a, b), Infinity), max: nums.reduce((a, b) => Math.max(a, b), -Infinity) }) };
    },
  }],
  // Collection Table and Record List: `current` follows the picked row like a selector does. An
  // edit always carries the version the person saw, so Update Record can refuse a stale one.
  ["builtin:table", {
    viewOutputs: ["selected", "current", "page", "edit"],
    update: (ctx) => follow(ctx, "current"),
    view: (ctx, port, payload) => {
      if (port === "current") return void choose(ctx, payload, "current");
      if (port !== "edit") return;
      if (!(payload as { base?: unknown } | null)?.base) return Promise.resolve(fail("NO_BASE", "an edit from a table names the row and version it changes"));
      return ctx.request("edit", payload);
    },
  }],
  ["builtin:recordDetail", {}],
  ["builtin:metric", {}],
  ["builtin:progress", {}],
  ["builtin:message", {}],
  ...logic,
  ["builtin:display", {}],
  ["builtin:button", { viewOutputs: ["press"] }],
  ["builtin:recordSelector", { viewOutputs: ["selected"], view: (ctx, _port, payload) => choose(ctx, payload, "selected"), update: (ctx) => follow(ctx, "selected") }],
  ["builtin:input", {
    viewOutputs: ["value"],
    start: (ctx) => entered(ctx, initialOf(ctx)),
    view: (ctx, _port, payload) => entered(ctx, payload),
    event: (ctx, port) => void (port === "reset" && entered(ctx, initialOf(ctx))),
  }],
  ["builtin:form", formImpl],
  ["builtin:recordValues", {
    optional: ["a", "b", "c", "d", "e", "f"],
    compute: (inputs, ctx) => {
      const map = (ctx.config.fields ?? {}) as Record<string, string>;
      return { values: Object.fromEntries(Object.entries(map).filter(([k]) => k in inputs).map(([k, field]) => [field, inputs[k]])) };
    },
  }],
  ["builtin:createRecord", {
    perform: (ctx, port, payload, meta) => done(ctx, meta, async (data) => {
      const values = { ...(ctx.config.values as Record<string, unknown>), ...connectedValues(ctx), ...(port === "submit" ? (payload as Submission).values : {}) };
      const ref = ctx.pinnedSchema();
      const doc = ref ? ctx.schema(ref) : undefined;
      const problems = doc ? validateRecord(doc, applyDefaults(doc, values)) : [];
      if (problems.length) return misfit(ref!, problems[0]!);
      const rec = await data.create(values);
      return { ok: true, recordId: rec.id, version: rec.version };
    }),
  }],
  ["builtin:updateRecord", {
    perform: (ctx, port, payload, meta) => done(ctx, meta, async (data) => {
      const rec = target(ctx, data);
      if (isResult(rec)) return rec;
      const sub = port === "save" ? (payload as Submission) : undefined;
      // The form's record and the selected one must agree; a submission never picks its own target.
      if (sub?.base && sub.base.id !== rec.id) return fail("STALE_RECORD", "the form was editing a different record than the one now selected");
      const next = { ...rec.values, ...((ctx.config.set ?? {}) as Record<string, unknown>), ...connectedValues(ctx), ...(sub?.values ?? {}) };
      const doc = ctx.schema(rec.collection.schema);
      if (!doc) return fail("INVALID", `${rec.collection.schema} isn't registered`);
      const problems = validateRecord(doc, next);
      if (problems.length) return misfit(rec.collection.schema, problems[0]!);
      const saved = await data.update(rec.id, next, sub?.base?.version ?? rec.version);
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
