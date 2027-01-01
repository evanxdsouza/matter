// The Data Manager's plain-language side of matter/schema/v1: field drafts the schema editor
// edits, the documents they become, and parsing form input back into typed values. Domain-free.
import { SCHEMA_API, type FieldSchema, type SchemaDefinition } from "@matter/protocol";

export const KINDS = {
  text: "Text",
  integer: "Whole number",
  number: "Number",
  boolean: "Yes / no",
  date: "Date",
  "date-time": "Date and time",
  choice: "One of a list",
  tags: "List of text",
  "record-ref": "Link to a record",
  "asset-ref": "Link to a file",
} as const;
export type Kind = keyof typeof KINDS;

export type FieldDraft = {
  name: string;
  kind: Kind;
  required: boolean;
  defaultValue: string; // as typed; "" means none
  min: string;
  max: string;
  choices: string; // comma separated, for "choice"
};

export const emptyField = (): FieldDraft => ({ name: "", kind: "text", required: false, defaultValue: "", min: "", max: "", choices: "" });

const num = (s: string) => (s.trim() === "" ? undefined : Number(s));

/** One draft as a schema node. Optional fields accept null, so a cleared form field is valid. */
export const nodeOf = (f: FieldDraft): FieldSchema => {
  const base = f.kind === "integer" || f.kind === "number" || f.kind === "boolean" ? f.kind : f.kind === "tags" ? "array" : "string";
  const node: FieldSchema = { type: f.required || base === "array" ? base : [base, "null"] };
  if (f.kind === "date" || f.kind === "date-time" || f.kind === "record-ref" || f.kind === "asset-ref") node.format = f.kind;
  if (f.kind === "choice") node.enum = f.choices.split(",").map((c) => c.trim()).filter(Boolean);
  if (f.kind === "tags") node.items = { type: "string" };
  const [lo, hi] = [num(f.min), num(f.max)];
  if (base === "string" && f.kind === "text") {
    if (lo !== undefined) node.minLength = lo;
    if (hi !== undefined) node.maxLength = hi;
    if (f.required && lo === undefined) node.minLength = 1;
  }
  if (base === "integer" || base === "number") {
    if (lo !== undefined) node.minimum = lo;
    if (hi !== undefined) node.maximum = hi;
  }
  if (base === "array" && hi !== undefined) node.maxItems = hi;
  if (f.defaultValue.trim() !== "") {
    const d = parseInput(node, f.defaultValue);
    if (d !== undefined) node.default = d;
  }
  return node;
};

export const buildSchema = (meta: { id: string; version: string; title: string; description: string }, fields: FieldDraft[]): SchemaDefinition => ({
  apiVersion: SCHEMA_API,
  id: meta.id.trim(),
  version: meta.version.trim(),
  title: meta.title.trim(),
  ...(meta.description.trim() ? { description: meta.description.trim() } : {}),
  definition: {
    type: "object",
    required: fields.filter((f) => f.required).map((f) => f.name),
    additionalProperties: false,
    properties: Object.fromEntries(fields.map((f) => [f.name, nodeOf(f)])),
  },
});

const baseOf = (node: FieldSchema) => (Array.isArray(node.type) ? node.type[0] : node.type);
export const isNullable = (node: FieldSchema) => Array.isArray(node.type);

/** Back from a node to a draft, when the node is one the simple editor can show; else undefined. */
export const draftOf = (name: string, node: FieldSchema, required: boolean): FieldDraft | undefined => {
  const base = baseOf(node);
  const kind: Kind | undefined =
    base === "array" ? (node.items && baseOf(node.items) === "string" && !node.items.format ? "tags" : undefined)
    : base === "object" ? undefined
    : base === "string" ? (node.enum ? "choice" : node.format ?? "text")
    : base;
  if (!kind) return undefined;
  const lo = node.minLength ?? node.minimum;
  const hi = node.maxLength ?? node.maximum ?? node.maxItems;
  return {
    name,
    kind,
    required,
    defaultValue: node.default === undefined ? "" : Array.isArray(node.default) ? node.default.join(", ") : String(node.default),
    min: lo === undefined || (kind === "text" && required && lo === 1) ? "" : String(lo),
    max: hi === undefined ? "" : String(hi),
    choices: (node.enum ?? []).join(", "),
  };
};

/** Every field of a schema as editor drafts, or undefined if any field needs the JSON view. */
export const draftsOf = (doc: SchemaDefinition): FieldDraft[] | undefined => {
  const out: FieldDraft[] = [];
  for (const [name, node] of Object.entries(doc.definition.properties ?? {})) {
    const d = draftOf(name, node, doc.definition.required?.includes(name) ?? false);
    if (!d) return undefined;
    out.push(d);
  }
  return out;
};

/** A form's text back into a typed value. undefined = leave the field out; the validator decides. */
export const parseInput = (node: FieldSchema, raw: string | boolean): unknown => {
  const base = baseOf(node);
  if (base === "boolean") return typeof raw === "boolean" ? raw : raw === "true";
  const text = String(raw);
  if (text.trim() === "") return isNullable(node) ? null : base === "array" ? [] : base === "string" ? "" : undefined;
  switch (base) {
    case "integer":
    case "number":
      return Number.isNaN(Number(text)) ? text : Number(text); // keep bad input so the validator can say why
    case "array":
      return node.items && baseOf(node.items) === "string" ? text.split(",").map((t) => t.trim()).filter(Boolean) : safeJson(text);
    case "object":
      return safeJson(text);
    default:
      return text;
  }
};

const safeJson = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** The text a form field starts with for a stored value. */
export const inputText = (node: FieldSchema, v: unknown): string => {
  if (v === undefined || v === null) return "";
  const base = baseOf(node);
  if (base === "array" && node.items && baseOf(node.items) === "string") return (v as unknown[]).join(", ");
  if (base === "array" || base === "object") return JSON.stringify(v);
  return String(v);
};

export const dateText = (ymd: string) => new Date(`${ymd}T00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export const cellText = (v: unknown) => {
  if (v === undefined || v === null) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.map(String).join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  // A date that isn't on the calendar stays as it was typed.
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00`)) ? dateText(s) : s;
};

/** "lastContacted" → "Last contacted", for fields whose schema gives no title. */
export const fieldLabel = (name: string) => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** "1.4.2" → "1.5.0": the next version an edit in the simple editor proposes. */
export const nextMinor = (version: string) => {
  const [maj = "1", min = "0"] = version.split(".");
  return `${maj}.${Number(min) + 1}.0`;
};
