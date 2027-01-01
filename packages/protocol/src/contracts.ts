// What actually travels through a port (Phase 10, ADR 013). A port's schema names either one of
// the built-in contracts below or a record family from the schema registry. A record family on a
// query port carries a dataset of those records; on a value or event port, one record.
import { schemaCheck, type SchemaProblem } from "./schema.js";
import { familyOf, validateRecord, type SchemaDefinition } from "./data.js";
import type { Port, PortKind } from "./manifest.js";

// Any record family. Generic blocks (query, filter, table) use it and narrow it with `from`.
export const RECORD = "matter.record@1";
export const PAYLOAD_BYTES = 1_000_000;

export type CollectionRef = { owner: string; id: string; schema: string }; // schema is exact: id@x.y.z
export type RecordEnvelope = { id: string; version: number; values: Record<string, unknown> };
// `fields` is set when a projection kept only some fields; those are checked, the rest are absent.
// `offset` is where these records start among `total` matches; `summary` totals number fields over
// every match (computed by the host); `incomplete` says a transform saw fewer records than exist,
// so its records and `total` describe only what it saw (docs/runtime/QUERIES.md).
export type Summary = { count: number; sum: number | null; min: number | null; max: number | null };
export type Dataset = {
  collection: CollectionRef;
  records: RecordEnvelope[];
  total: number;
  fields?: string[];
  offset?: number;
  incomplete?: true;
  summary?: Record<string, Summary>;
};

/** Every record that matches is here: nothing skipped by paging, limits or a transform working on a slice. */
export const isComplete = (ds: Dataset) => !ds.incomplete && (ds.offset ?? 0) === 0 && ds.records.length === ds.total;
export type RecordValue = RecordEnvelope & { collection: CollectionRef; fields?: string[] };
export type ActionResult = { ok: true; recordId?: string; version?: number } | { ok: false; code: string; message: string };

const str = { type: "string", maxLength: 10_000 } as const;
const id = { type: "string", minLength: 1, maxLength: 128 } as const;
const scalar = { type: ["string", "number", "boolean", "null"] } as const;

const BUILT_IN: Record<string, object> = {
  "matter.trigger@1": { type: "object", maxProperties: 0 },
  "matter.number@1": { type: ["number", "null"] },
  "matter.value@1": scalar,
  // Phase 11: yes/no (null while undecided), a list of plain values, and a record's field values
  // before it exists (a form or Record Values feeding Create Record).
  "matter.boolean@1": { type: ["boolean", "null"] },
  "matter.list@1": { type: "array", maxItems: 500, items: scalar },
  "matter.values@1": { type: "object", maxProperties: 64, propertyNames: { pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" } },
  // A form handing its values to Create or Update Record; `base` is the version the person started
  // editing, so a record changed meanwhile is refused rather than overwritten.
  "matter.submission@1": {
    type: "object",
    required: ["values"],
    additionalProperties: false,
    properties: {
      values: { type: "object", maxProperties: 64, propertyNames: { pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" } },
      base: { type: "object", required: ["id", "version"], additionalProperties: false, properties: { id, version: { type: "integer", minimum: 1 } } },
    },
  },
  // Phase 12: text of any length a payload may have, and plain data of any shape. Components use
  // these where there are no records.
  "matter.text@1": { type: "string" },
  "matter.json@1": { type: ["object", "array", "string", "number", "boolean", "null"] },
  "matter.selection@1": {
    type: "object",
    required: ["collectionId", "recordIds"],
    additionalProperties: false,
    properties: { collectionId: id, recordIds: { type: "array", maxItems: 500, items: id } },
  },
  "matter.fileRef@1": {
    type: "object",
    required: ["assetId", "mime", "name"],
    additionalProperties: false,
    properties: { assetId: id, mime: { type: "string", maxLength: 128 }, name: { type: "string", maxLength: 1000 } },
  },
  "matter.passage@1": {
    type: "object",
    required: ["assetId", "page", "text"],
    additionalProperties: false,
    properties: { assetId: id, page: { type: "integer", minimum: 1 }, text: str },
  },
  "matter.result@1": {
    oneOf: [
      { type: "object", required: ["ok"], additionalProperties: false, properties: { ok: { const: true }, recordId: id, version: { type: "integer" } } },
      { type: "object", required: ["ok", "code", "message"], additionalProperties: false, properties: { ok: { const: false }, code: id, message: str } },
    ],
  },
};

const checks = new Map(Object.entries(BUILT_IN).map(([ref, s]) => [ref, schemaCheck(s)] as const));
export const builtInContracts = Object.keys(BUILT_IN);
export const isRecordContract = (ref: string) => !checks.has(ref);

const collectionShape = {
  type: "object",
  required: ["owner", "id", "schema"],
  additionalProperties: false,
  properties: { owner: id, id, schema: { type: "string", pattern: "^[a-z][a-z0-9.-]*@\\d+\\.\\d+\\.\\d+$" } },
};
const recordShape = {
  type: "object",
  required: ["id", "version", "values"],
  additionalProperties: false,
  properties: { id, version: { type: "integer", minimum: 1 }, values: { type: "object" } },
};
const fields = { type: "array", maxItems: 64, uniqueItems: true, items: { type: "string", pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" } };
const maybeNumber = { type: ["number", "null"] };
const summary = {
  type: "object",
  maxProperties: 8,
  propertyNames: { pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" },
  additionalProperties: { type: "object", required: ["count", "sum", "min", "max"], additionalProperties: false, properties: { count: { type: "integer", minimum: 0 }, sum: maybeNumber, min: maybeNumber, max: maybeNumber } },
};
const checkDataset = schemaCheck({
  type: "object",
  required: ["collection", "records", "total"],
  additionalProperties: false,
  properties: {
    collection: collectionShape, records: { type: "array", maxItems: 10_000, items: recordShape }, total: { type: "integer", minimum: 0 }, fields,
    offset: { type: "integer", minimum: 0 }, incomplete: { const: true }, summary,
  },
});
const checkRecordValue = schemaCheck({
  ...recordShape,
  required: [...recordShape.required, "collection"],
  properties: { ...recordShape.properties, collection: collectionShape, fields },
});

export type SchemaLookup = (exactRef: string) => SchemaDefinition | undefined;

const recordProblems = (schema: SchemaDefinition, values: Record<string, unknown>, only: string[] | undefined, at: string) => {
  // A projection drops fields on purpose: check what's there, don't demand what was cut.
  const doc = only ? { ...schema, definition: { ...schema.definition, required: (schema.definition.required ?? []).filter((f) => only.includes(f)) } } : schema;
  // ...and a projection holds only what it names, so a cut-down record can't pass for a whole one.
  const extra = only && Object.keys(values).find((k) => !only.includes(k));
  if (extra) return [{ path: `${at}/values/${extra}`, message: "is a field this projection left out" }];
  return validateRecord(doc, values).map((p) => ({ path: `${at}/values${p.path}`, message: p.message }));
};

/**
 * Problems with a payload on a port of `kind` whose effective contract is `ref` (a built-in
 * contract, a record family, or RECORD). Records are checked against their exact schema
 * document; a family-specific port also refuses records of another family. Empty means valid.
 */
export const validatePayload = (kind: PortKind, ref: string, payload: unknown, lookup: SchemaLookup): SchemaProblem[] => {
  if (payload === undefined) return [{ path: "", message: "is missing" }];
  let size: number;
  try {
    const json = JSON.stringify(payload);
    // Bytes, not UTF-16 units. Under a third of the limit in units can't exceed it in UTF-8, so skip encoding.
    size = json.length * 3 <= PAYLOAD_BYTES ? json.length : new TextEncoder().encode(json).length;
  } catch {
    return [{ path: "", message: "isn't plain data" }];
  }
  if (size > PAYLOAD_BYTES) return [{ path: "", message: `is larger than ${PAYLOAD_BYTES} bytes` }];
  const builtIn = checks.get(ref);
  if (builtIn) return builtIn(payload);

  // A value port may hold an explicit nothing (a selection that went away); unset is not null.
  if (kind === "value" && payload === null) return [];
  const shape = kind === "query" ? checkDataset(payload) : checkRecordValue(payload);
  if (shape.length) return shape;
  const env = payload as Dataset | RecordValue;
  const pin = env.collection.schema;
  if (ref !== RECORD && familyOf(pin) !== ref) return [{ path: "/collection/schema", message: `holds ${pin}, but this port takes ${ref}` }];
  const schema = lookup(pin);
  if (!schema) return [{ path: "/collection/schema", message: `${pin} isn't a registered schema` }];
  if (env.fields?.some((f) => !schema.definition.properties?.[f])) return [{ path: "/fields", message: `names a field ${pin} doesn't have` }];
  if (kind !== "query") return recordProblems(schema, (env as RecordValue).values, env.fields, "");
  const ds = env as Dataset;
  if (ds.total < ds.records.length + (ds.offset ?? 0)) return [{ path: "/total", message: "is smaller than the number of records before and on this page" }];
  for (const [i, r] of ds.records.entries()) {
    const problems = recordProblems(schema, r.values, ds.fields, `/records/${i}`);
    if (problems.length) return problems;
  }
  return [];
};

// ---------- static compatibility ----------

export type Compatibility = { ok: true } | { ok: false; code: string; message: string } | { ok: "unproven"; message: string };

/**
 * Can an output with effective contract `outRef` feed an input with effective contract `inRef`?
 * Kinds never convert. Contracts match by name@major, with documented widenings: any number,
 * yes/no or text fits `matter.value@1`, anything but records fits `matter.json@1`, and any record family fits RECORD. RECORD into a specific family is
 * allowed but unproven until the collection behind it is known; the runtime checks every payload.
 */
export const compatible = (out: Port, outRef: string, inp: Port, inRef: string): Compatibility => {
  if (out.type !== inp.type) return { ok: false, code: "PORT_KIND_MISMATCH", message: `${out.type} output cannot feed ${inp.type} input` };
  if (outRef === inRef) return { ok: true };
  if (inRef === "matter.value@1" && ["matter.number@1", "matter.boolean@1", "matter.text@1"].includes(outRef)) return { ok: true };
  if (inRef === "matter.json@1" && !isRecordContract(outRef)) return { ok: true };
  const records = isRecordContract(outRef) && isRecordContract(inRef);
  if (records && inRef === RECORD) return { ok: true };
  if (records && outRef === RECORD) return { ok: "unproven", message: `${inRef} expected; what arrives is checked when data flows` };
  return { ok: false, code: "PORT_SCHEMA_MISMATCH", message: `${outRef} is not compatible with ${inRef}` };
};
