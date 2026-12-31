import { describe, expect, it } from "vitest";
import type { RecordEnvelope, SchemaDefinition } from "@matter/protocol";
import { runQuery, type Query, type Row } from "../src/query.js";
import cases from "../../protocol/fixtures/query-cases.json" with { type: "json" };

const schema = cases.schema as unknown as SchemaDefinition;
const rows: Row[] = cases.records.map((values, i) => ({ record: { id: `id${i}`, version: 1, values }, created: i, updated: i }));
const keys = (rs: RecordEnvelope[]) => rs.map((r) => r.values.key);

describe("query semantics (shared fixture)", () => {
  for (const c of cases.cases) {
    it(c.name, () => {
      const page = runQuery(rows, c.query as Query, schema);
      expect(keys(page.records)).toEqual(c.keys);
      expect(page.total).toBe(c.total);
      if ("summary" in c) expect(page.summary).toEqual(c.summary);
    });
  }
  for (const c of cases.refused) {
    it(`refuses: ${c.name}`, () => expect(() => runQuery(rows, c.query as Query, schema)).toThrow(expect.objectContaining({ code: "INVALID" })));
  }
});

describe("queries over thousands of records", () => {
  const big: SchemaDefinition = {
    apiVersion: "matter/schema/v1", id: "test.expense", version: "1.0.0", title: "Expense",
    definition: { type: "object", required: ["amount", "category"], properties: { amount: { type: "number" }, category: { type: "string" }, note: { type: ["string", "null"] } } },
  };
  const herd: Row[] = Array.from({ length: 2600 }, (_, i) => ({
    record: { id: `e${i}`, version: 1, values: { amount: ((i * 37) % 1000) / 4, category: ["food", "rent", "travel"][i % 3]!, note: i % 5 ? `n${i}` : null } },
    created: i, updated: i,
  }));

  it("pages through every match exactly once, in order, with an exact total and summary", () => {
    const q: Query = { filter: [{ field: "category", op: "ne", value: "rent" }], sort: [{ field: "amount", desc: true }], summarize: ["amount"], limit: 500 };
    const want = herd.filter((r) => r.record.values.category !== "rent");
    const seen: RecordEnvelope[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = runQuery(herd, { ...q, offset }, big);
      expect(page.total).toBe(want.length);
      expect(page.summary!.amount!.sum).toBeCloseTo(want.reduce((s, r) => s + (r.record.values.amount as number), 0), 6);
      expect(page.summary!.amount!.count).toBe(want.length);
      if (!page.records.length) break;
      seen.push(...page.records);
    }
    expect(seen).toHaveLength(want.length);
    expect(new Set(seen.map((r) => r.id)).size).toBe(want.length);
    const amounts = seen.map((r) => r.values.amount as number);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
  });
});
