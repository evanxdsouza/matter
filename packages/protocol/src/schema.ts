// JSON Schema checks without code generation. Ajv compiles schemas with new Function, which the
// desktop app's CSP forbids (and should: the same page renders untrusted PDFs).
import { Validator, type Schema } from "@cfworker/json-schema";

export type SchemaProblem = { path: string; message: string };

// Wrapper keywords only say "a child failed"; the child's own problem is reported too.
const WRAPPERS = new Set(["properties", "items", "prefixItems", "additionalProperties", "patternProperties", "$ref", "allOf", "anyOf", "oneOf", "if", "then", "else"]);

export const schemaCheck = (schema: unknown) => {
  const v = new Validator(schema as Schema, "2020-12", false);
  return (value: unknown): SchemaProblem[] => {
    const { valid, errors } = v.validate(value);
    if (valid) return [];
    const leaves = errors.filter((e) => !WRAPPERS.has(e.keyword));
    return (leaves.length ? leaves : errors).map((e) => ({ path: e.instanceLocation.replace(/^#/, ""), message: e.error }));
  };
};
