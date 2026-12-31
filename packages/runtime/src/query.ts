// What a collection query means (Phase 11, docs/runtime/QUERIES.md). The host runs these in SQL
// (`db::query_records`); this is the same semantics in TypeScript, for in-memory hosts and as the
// reference both are tested against (packages/protocol/fixtures/query-cases.json).
import type { RecordEnvelope, SchemaDefinition, Summary } from "@matter/protocol";

export type QueryOp = "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains" | "empty";
export type Query = {
  filter?: { field: string; op: QueryOp; value?: unknown }[];
  sort?: { field: string; desc?: boolean }[];
  search?: { fields: string[]; term: string };
  /** Number fields to total over every matching record, not just the page. */
  summarize?: string[];
  limit?: number;
  offset?: number;
};
export type QueryPage = { records: RecordEnvelope[]; total: number; summary?: Record<string, Summary> };

export const QUERY_LIMITS = { filters: 8, sorts: 3, searchFields: 8, term: 200, summarize: 8, page: 500, defaultPage: 100 } as const;

/** A stored record plus when it was written, which breaks ties so pages never overlap. */
export type Row = { record: RecordEnvelope; created: number; updated: number };

const bad = (message: string) => ({ code: "INVALID", message: `query: ${message}` });

export const isEmptyValue = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
// SQLite's lower() folds ASCII only; folding more here would make the two hosts disagree.
const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const kindOf = (schema: SchemaDefinition, field: string) => {
  const t = schema.definition.properties?.[field]?.type;
  if (!t) throw bad(`${field} isn't a field of this collection`);
  return Array.isArray(t) ? t[0] : t;
};
const order = (a: unknown, b: unknown) => (a! < b! ? -1 : a! > b! ? 1 : 0);

const test = (v: unknown, op: QueryOp, want: unknown, kind: string, field: string): boolean => {
  switch (op) {
    case "empty":
      if (typeof want !== "boolean") throw bad("empty takes true or false");
      return isEmptyValue(v) === want;
    case "eq":
    case "ne": {
      if (want !== null && !["string", "number", "boolean"].includes(typeof want)) throw bad(`${op} compares with one plain value`);
      const same = (v ?? null) === want;
      return op === "eq" ? same : !same;
    }
    case "contains":
      if (kind === "array") {
        if (want === null || typeof want === "object") throw bad("contains needs a text, number or true/false value");
        return Array.isArray(v) && v.includes(want);
      }
      if (kind === "string" && typeof want === "string") return typeof v === "string" && fold(v).includes(fold(want));
      throw bad(`contains can't be used on ${field} (${kind})`);
    default: {
      const numeric = kind === "integer" || kind === "number";
      if (!(numeric && typeof want === "number") && !(kind === "string" && typeof want === "string")) throw bad(`${op} can't compare ${field} (${kind}) with ${JSON.stringify(want)}`);
      if (typeof v !== typeof want) return false;
      const c = order(v, want);
      return op === "lt" ? c < 0 : op === "lte" ? c <= 0 : op === "gt" ? c > 0 : c >= 0;
    }
  }
};

/** Runs `q` over every record of one collection, in creation order. Throws `{ code: "INVALID" }` for a query the host would refuse. */
export const runQuery = (rows: readonly Row[], q: Query, schema: SchemaDefinition): QueryPage => {
  const filters = q.filter ?? [];
  const sorts = q.sort ?? [];
  if (filters.length > QUERY_LIMITS.filters || sorts.length > QUERY_LIMITS.sorts) throw bad(`at most ${QUERY_LIMITS.filters} filters and ${QUERY_LIMITS.sorts} sorts`);
  const limit = q.limit ?? QUERY_LIMITS.defaultPage;
  if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_LIMITS.page) throw bad(`limit is 1 to ${QUERY_LIMITS.page}`);
  const offset = q.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0) throw bad("offset is a whole number from 0");

  const checks = filters.map((f) => ({ ...f, kind: kindOf(schema, f.field) }));
  const term = q.search?.term ?? "";
  const searchIn = q.search?.fields ?? [];
  if (searchIn.length > QUERY_LIMITS.searchFields || term.length > QUERY_LIMITS.term) throw bad(`search looks in at most ${QUERY_LIMITS.searchFields} fields for up to ${QUERY_LIMITS.term} characters`);
  for (const f of searchIn) if (kindOf(schema, f) !== "string") throw bad(`search only looks in text fields; ${f} isn't one`);
  const keys = sorts.map((s) => {
    if (s.field === "createdAt" || s.field === "updatedAt") return s;
    const kind = kindOf(schema, s.field);
    if (kind === "array" || kind === "object") throw bad(`can't sort by ${s.field} (${kind})`);
    return s;
  });
  const sums = q.summarize ?? [];
  if (sums.length > QUERY_LIMITS.summarize) throw bad(`at most ${QUERY_LIMITS.summarize} summaries`);
  for (const f of sums) if (!["integer", "number"].includes(kindOf(schema, f))) throw bad(`only number fields can be summed; ${f} isn't one`);

  const needle = fold(term);
  const hits = rows.filter(({ record: { values } }) =>
    checks.every((f) => test(values[f.field], f.op, f.value ?? null, f.kind, f.field)) &&
    (needle === "" || searchIn.some((f) => typeof values[f] === "string" && fold(values[f] as string).includes(needle))),
  );

  // Empty values go last whichever way a field sorts; then creation order, then id: a total order.
  const sorted = [...hits].sort((a, b) => {
    for (const s of keys) {
      const [x, y] = s.field === "createdAt" ? [a.created, b.created] : s.field === "updatedAt" ? [a.updated, b.updated] : [a.record.values[s.field], b.record.values[s.field]];
      const [ex, ey] = [isEmptyValue(x), isEmptyValue(y)];
      if (ex !== ey) return ex ? 1 : -1;
      if (ex) continue;
      const c = typeof x === "boolean" ? Number(x) - Number(y) : order(x, y);
      if (c) return s.desc ? -c : c;
    }
    return a.created - b.created || order(a.record.id, b.record.id);
  });

  const page: QueryPage = { records: sorted.slice(offset, offset + limit).map((r) => structuredClone(r.record)), total: hits.length };
  if (sums.length) {
    page.summary = Object.fromEntries(sums.map((f) => {
      const nums = hits.map((r) => r.record.values[f]).filter((v): v is number => typeof v === "number");
      return [f, nums.length ? { count: nums.length, sum: nums.reduce((s, n) => s + n, 0), min: Math.min(...nums), max: Math.max(...nums) } : { count: 0, sum: null, min: null, max: null }];
    }));
  }
  return page;
};
