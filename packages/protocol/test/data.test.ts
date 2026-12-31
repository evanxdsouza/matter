import { describe, expect, it } from "vitest";
import { applyDefaults, checkSchemaDefinition, digest, familyOf, validateRecord, type SchemaDefinition } from "@matter/protocol";
import cases from "../fixtures/data-cases.json" with { type: "json" };

// The Rust host runs these same cases (schemas.rs, `shared_fixtures_agree`).
describe("shared schema fixtures", () => {
  for (const c of cases.schemas) {
    it(`${c.valid ? "accepts" : "rejects"} ${c.name}`, () => {
      expect(checkSchemaDefinition(c.doc).length === 0).toBe(c.valid);
    });
  }
  // JSON imports widen literal types; the first assertion below checks the shape for real.
  for (const group of cases.records) {
    const schema = group.schema as unknown as SchemaDefinition;
    it("the record schema itself is valid", () => expect(checkSchemaDefinition(schema)).toEqual([]));
    group.cases.forEach((c, i) => {
      it(`record case ${i} is ${c.valid ? "valid" : "invalid"}: ${JSON.stringify(c.values)}`, () => {
        expect(validateRecord(schema, c.values).length === 0).toBe(c.valid);
      });
    });
  }
  it("the canonical digest matches the pinned value", async () => {
    expect(await digest(cases.digest.doc)).toBe(cases.digest.expected);
  });
});

describe("schema helpers", () => {
  const schema = cases.records[0]!.schema as unknown as SchemaDefinition;

  it("fills defaults without touching the input", () => {
    const input = { title: "x", subject: "y" };
    expect(applyDefaults(schema, input)).toEqual({ title: "x", subject: "y", completed: false });
    expect(input).toEqual({ title: "x", subject: "y" });
  });

  it("names a version's family by major", () => {
    expect(familyOf("student.assignment@2.3.1")).toBe("student.assignment@2");
  });

  it("says which field is wrong, in words a person reads", () => {
    expect(validateRecord(schema, { title: "x", subject: "y", completed: "no" })).toEqual([{ path: "/completed", message: "must be true or false" }]);
  });

  it("refuses a schema bigger than the limit", () => {
    const props = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`f${i}`, { type: "string", description: "x".repeat(20) }]));
    const huge = { ...schema, definition: { type: "object", properties: props } };
    expect(checkSchemaDefinition(huge)[0]!.message).toMatch(/at most 64 KB/);
  });

  it("refuses an oversized record", () => {
    expect(validateRecord(schema, { title: "x", subject: "y".repeat(300_000), completed: false })[0]!.message).toBe("record is too large");
  });
});
