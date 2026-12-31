// Record schemas (matter/schema/v1): a bounded subset of JSON Schema, checked by hand so the
// renderer and the Rust host (src-tauri/src/schemas.rs) accept exactly the same things. Both run
// the cases in fixtures/data-cases.json. Anything outside the subset is refused, never ignored.
import type { SchemaProblem } from "./schema.js";

export const SCHEMA_API = "matter/schema/v1";
export const SCHEMA_ID = "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)+$";
export const FIELD_NAME = "^[a-zA-Z][a-zA-Z0-9_]{0,63}$";
// A collection pins one exact version; ports and package requirements name a family by major.
export const EXACT_REF = "^[a-z][a-z0-9.-]*@\\d+\\.\\d+\\.\\d+$";
export const FAMILY_REF = "^[a-z][a-z0-9.-]*@\\d+$";

export const DATA_LIMITS = {
  schemaBytes: 64 * 1024,
  depth: 8,
  nodes: 256,
  enumValues: 100,
  recordBytes: 256 * 1024,
  arrayItems: 10_000,
} as const;

type Scalar = "string" | "integer" | "number" | "boolean";
type TypeName = Scalar | "object" | "array";

export type FieldSchema = {
  type: TypeName | [TypeName, "null"];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  format?: "date" | "date-time" | "record-ref" | "asset-ref";
  minimum?: number;
  maximum?: number;
  items?: FieldSchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, FieldSchema>;
  required?: string[];
  additionalProperties?: boolean;
};

export type SchemaDefinition = {
  apiVersion: typeof SCHEMA_API;
  id: string;
  version: string;
  title: string;
  description?: string;
  definition: FieldSchema & { type: "object" };
};

export const schemaRef = (s: Pick<SchemaDefinition, "id" | "version">) => `${s.id}@${s.version}`;
// "acme.task@1.4.0" belongs to the family "acme.task@1".
export const familyOf = (ref: string) => ref.replace(/^(.*@\d+)\.\d+\.\d+$/, "$1");

const COMMON = ["type", "title", "description", "default"];
const BY_TYPE: Record<TypeName, string[]> = {
  string: ["enum", "minLength", "maxLength", "format"],
  integer: ["enum", "minimum", "maximum"],
  number: ["enum", "minimum", "maximum"],
  boolean: [],
  array: ["items", "minItems", "maxItems"],
  object: ["properties", "required", "additionalProperties"],
};
const TYPES = Object.keys(BY_TYPE) as TypeName[];
const FORMATS = ["date", "date-time", "record-ref", "asset-ref"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
const typeOf = (node: FieldSchema): { base: TypeName; nullable: boolean } =>
  Array.isArray(node.type) ? { base: node.type[0], nullable: true } : { base: node.type, nullable: false };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)?$/;
const REF = /^[A-Za-z0-9._:-]{1,128}$/;

const realDate = (s: string) => {
  const m = DATE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return days !== undefined && d >= 1 && d <= days;
};

const formatOk = (format: string, s: string) => {
  if (format === "date") return realDate(s);
  if (format === "date-time") {
    const m = DATE_TIME.exec(s);
    return !!m && realDate(m[1]!);
  }
  return REF.test(s);
};

const sameScalar = (a: unknown, b: unknown) => a === b;

/** Problems with a value against one node of a checked schema. */
const validateNode = (node: FieldSchema, value: unknown, path: string, out: SchemaProblem[]) => {
  const bad = (message: string) => out.push({ path, message });
  const { base, nullable } = typeOf(node);
  if (value === null) {
    if (!nullable) bad("must not be empty");
    return;
  }
  switch (base) {
    case "string": {
      if (typeof value !== "string") return bad("must be text");
      const len = [...value].length;
      if (node.minLength !== undefined && len < node.minLength) bad(node.minLength === 1 ? "is required" : `needs at least ${node.minLength} characters`);
      if (node.maxLength !== undefined && len > node.maxLength) bad(`must be at most ${node.maxLength} characters`);
      if (node.format && !formatOk(node.format, value)) bad(`must be a valid ${node.format}`);
      break;
    }
    case "integer":
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return bad("must be a number");
      if (base === "integer" && !Number.isInteger(value)) return bad("must be a whole number");
      if (node.minimum !== undefined && value < node.minimum) bad(`must be at least ${node.minimum}`);
      if (node.maximum !== undefined && value > node.maximum) bad(`must be at most ${node.maximum}`);
      break;
    case "boolean":
      if (typeof value !== "boolean") return bad("must be true or false");
      break;
    case "array": {
      if (!Array.isArray(value)) return bad("must be a list");
      const max = Math.min(node.maxItems ?? DATA_LIMITS.arrayItems, DATA_LIMITS.arrayItems);
      if (node.minItems !== undefined && value.length < node.minItems) bad(`needs at least ${node.minItems} items`);
      if (value.length > max) return bad(`must have at most ${max} items`);
      value.forEach((item, i) => validateNode(node.items!, item, `${path}/${i}`, out));
      break;
    }
    case "object": {
      if (!isObj(value)) return bad("must be an object");
      const props = node.properties ?? {};
      for (const key of node.required ?? []) if (!(key in value)) out.push({ path: `${path}/${key}`, message: "is required" });
      for (const [key, v] of Object.entries(value)) {
        const child = props[key];
        if (child) validateNode(child, v, `${path}/${key}`, out);
        else if (node.additionalProperties === false) out.push({ path: `${path}/${key}`, message: "is not a field of this schema" });
      }
      break;
    }
  }
  if (node.enum && !node.enum.some((e) => sameScalar(e, value))) bad(`must be one of ${node.enum.map((e) => JSON.stringify(e)).join(", ")}`);
};

/** Is `node` inside the supported subset? Counts nodes so a schema can't be made huge by nesting. */
const checkNode = (node: unknown, path: string, depth: number, seen: { nodes: number }, out: SchemaProblem[]) => {
  const bad = (message: string, at = path) => out.push({ path: at, message });
  if (++seen.nodes > DATA_LIMITS.nodes) return bad(`schema has more than ${DATA_LIMITS.nodes} fields`);
  if (depth > DATA_LIMITS.depth) return bad(`schema nests deeper than ${DATA_LIMITS.depth} levels`);
  if (!isObj(node)) return bad("must be an object");
  const t = node.type;
  const base = Array.isArray(t) ? t[0] : t;
  const typeOk = Array.isArray(t) ? t.length === 2 && t[1] === "null" && TYPES.includes(t[0] as TypeName) : TYPES.includes(t as TypeName);
  if (!typeOk) return bad('type must be one of string, integer, number, boolean, object, array, optionally with "null"');
  const allowed = new Set([...COMMON, ...BY_TYPE[base as TypeName]]);
  for (const k of Object.keys(node)) if (!allowed.has(k)) bad(`"${k}" isn't supported for ${base} fields`, `${path}/${k}`);
  if (node.title !== undefined && (typeof node.title !== "string" || node.title.length > 80)) bad("title must be text up to 80 characters");
  if (node.description !== undefined && (typeof node.description !== "string" || node.description.length > 2000)) bad("description must be text up to 2000 characters");
  for (const k of ["minLength", "maxLength", "minItems", "maxItems"]) if (k in node && !isCount(node[k])) bad(`${k} must be a whole number of 0 or more`, `${path}/${k}`);
  for (const k of ["minimum", "maximum"]) if (k in node && (typeof node[k] !== "number" || !Number.isFinite(node[k]))) bad(`${k} must be a number`, `${path}/${k}`);
  for (const [lo, hi] of [["minLength", "maxLength"], ["minimum", "maximum"], ["minItems", "maxItems"]] as const) {
    if (typeof node[lo] === "number" && typeof node[hi] === "number" && (node[lo] as number) > (node[hi] as number)) bad(`${lo} is larger than ${hi}`);
  }
  if ("format" in node && !FORMATS.includes(node.format as string)) bad(`format must be one of ${FORMATS.join(", ")}`, `${path}/format`);
  if ("enum" in node) {
    const e = node.enum;
    const scalar = base === "string" ? "string" : "number";
    if (!Array.isArray(e) || e.length === 0 || e.length > DATA_LIMITS.enumValues) bad(`enum must list 1 to ${DATA_LIMITS.enumValues} values`, `${path}/enum`);
    else if (e.some((v) => typeof v !== scalar || (base === "integer" && !Number.isInteger(v)))) bad(`enum values must be ${base} values`, `${path}/enum`);
    else if (new Set(e).size !== e.length) bad("enum values must be unique", `${path}/enum`);
  }
  if (base === "array") {
    if (!("items" in node)) bad("a list needs items");
    else checkNode(node.items, `${path}/items`, depth + 1, seen, out);
  }
  if (base === "object") {
    const props = node.properties;
    if (!isObj(props)) bad("an object needs properties", `${path}/properties`);
    else {
      for (const [k, child] of Object.entries(props)) {
        if (!new RegExp(FIELD_NAME).test(k)) bad("field names start with a letter and use letters, digits and _", `${path}/properties/${k}`);
        checkNode(child, `${path}/properties/${k}`, depth + 1, seen, out);
      }
      const req = node.required;
      if (req !== undefined) {
        if (!Array.isArray(req) || req.some((r) => typeof r !== "string" || !(r in props)) || new Set(req).size !== req.length) {
          bad("required must list distinct fields of this object", `${path}/required`);
        }
      }
    }
    if ("additionalProperties" in node && typeof node.additionalProperties !== "boolean") bad("additionalProperties must be true or false", `${path}/additionalProperties`);
  }
  // Defaults are checked last, against the node they belong to, once the node itself is sound.
  if ("default" in node && out.length === 0) {
    const inner: SchemaProblem[] = [];
    validateNode(node as FieldSchema, node.default, path, inner);
    if (inner.length) bad(`default ${inner[0]!.message}`, `${path}/default`);
  }
};

const DOC_KEYS = new Set(["apiVersion", "id", "version", "title", "description", "definition"]);

/** Checks a whole schema document: identity, size and the field subset. Empty means valid. */
export const checkSchemaDefinition = (doc: unknown): SchemaProblem[] => {
  const out: SchemaProblem[] = [];
  const bad = (path: string, message: string) => out.push({ path, message });
  if (!isObj(doc)) return [{ path: "", message: "a schema must be an object" }];
  if (new TextEncoder().encode(JSON.stringify(doc)).length > DATA_LIMITS.schemaBytes) return [{ path: "", message: `a schema is at most ${DATA_LIMITS.schemaBytes / 1024} KB` }];
  for (const k of Object.keys(doc)) if (!DOC_KEYS.has(k)) bad(`/${k}`, `"${k}" isn't part of a schema document`);
  if (doc.apiVersion !== SCHEMA_API) bad("/apiVersion", `must be ${SCHEMA_API}`);
  if (typeof doc.id !== "string" || doc.id.length > 128 || !new RegExp(SCHEMA_ID).test(doc.id)) bad("/id", "must be a dotted lowercase name like acme.task");
  if (typeof doc.version !== "string" || !/^\d+\.\d+\.\d+$/.test(doc.version)) bad("/version", "must be x.y.z");
  if (typeof doc.title !== "string" || doc.title.length < 1 || doc.title.length > 80) bad("/title", "must be 1 to 80 characters");
  if (doc.description !== undefined && (typeof doc.description !== "string" || doc.description.length > 2000)) bad("/description", "must be text up to 2000 characters");
  const def = doc.definition;
  if (!isObj(def) || def.type !== "object") bad("/definition", "must be an object schema");
  else checkNode(def, "/definition", 1, { nodes: 0 }, out);
  return out;
};

/** Problems with a record's values. Assumes `schema` passed checkSchemaDefinition. */
export const validateRecord = (schema: SchemaDefinition, values: unknown): SchemaProblem[] => {
  if (new TextEncoder().encode(JSON.stringify(values ?? null)).length > DATA_LIMITS.recordBytes) return [{ path: "", message: "record is too large" }];
  const out: SchemaProblem[] = [];
  validateNode(schema.definition, values, "", out);
  return out;
};

/** Fills missing fields that declare a default, at every level of present objects. Pure. */
export const applyDefaults = (schema: SchemaDefinition, values: Record<string, unknown>): Record<string, unknown> => {
  const fill = (node: FieldSchema, v: unknown): unknown => {
    if (typeOf(node).base !== "object" || !isObj(v)) return v;
    const out: Record<string, unknown> = { ...v };
    for (const [k, child] of Object.entries(node.properties ?? {})) {
      if (!(k in out) && "default" in child) out[k] = structuredClone(child.default);
      else if (k in out) out[k] = fill(child, out[k]);
    }
    return out;
  };
  return fill(schema.definition, values) as Record<string, unknown>;
};
