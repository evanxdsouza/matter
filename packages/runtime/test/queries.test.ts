// Phase 11 §2: datasets that know whether they're whole, and counts and sums that never pretend.
import { describe, expect, it } from "vitest";
import type { Dataset } from "@matter/protocol";
import { createWorld } from "./fake-host.js";
import { graph, lib, library, schema, start, testBlock, value } from "./kit.js";

const expense = schema("money.expense", "1.0.0", {
  amount: { type: "number" },
  category: { type: "string", enum: ["food", "rent", "travel"] },
  note: { type: ["string", "null"] },
}, ["amount", "category"]);
const pin = "money.expense@1.0.0";
const amountOf = (i: number) => ((i * 37) % 1000) / 4;
const lots = () => {
  const world = createWorld([expense]);
  world.createCollection("money", "spent", pin, Array.from({ length: 2400 }, (_, i) => ({ amount: amountOf(i), category: ["food", "rent", "travel"][i % 3], note: i % 7 ? null : `lunch ${i}` })));
  return world;
};
const v11 = "matter.collection-query@1.1.0";
const ds = (s: { status: string; value?: unknown }) => s.value as Dataset;

describe("a 500-record slice of 2 400 records", () => {
  it("counts all 2 400, because the host counted them", async () => {
    const { session, stop } = start(lots(), graph("money", { q: { package: lib("collection-query"), config: { collectionId: "spent", limit: 500 } }, n: { package: lib("count") } }, ["q.records -> n.records"]));
    await session.idle();
    expect(ds(session.output("q", "records")).records).toHaveLength(500);
    expect(value(session.output("n", "count"))).toBe(2400);
    stop();
  });

  it("refuses to count or sum what a filter kept of the slice, instead of reporting a wrong number", async () => {
    const g = graph("money", {
      q: { package: lib("collection-query"), config: { collectionId: "spent", limit: 500 } },
      food: { package: lib("filter"), config: { field: "category", op: "eq", value: "food" } },
      n: { package: lib("count") },
      sum: { package: lib("aggregate"), config: { field: "amount", op: "sum" } },
      all: { package: lib("aggregate"), config: { field: "amount", op: "sum" } },
    }, ["q.records -> food.records", "food.records -> n.records", "food.records -> sum.records", "q.records -> all.records"]);
    const { session, stop } = start(lots(), g);
    await session.idle();
    expect(ds(session.output("food", "records")).incomplete).toBe(true);
    for (const [id, port] of [["n", "count"], ["sum", "result"], ["all", "result"]] as const) {
      expect(session.output(id, port)).toMatchObject({ status: "failed", error: expect.stringContaining("only the") });
      expect(session.diagnostics().find((d) => d.instance === id)!.log.at(-1)!.code).toBe("PARTIAL_RESULT");
    }
    stop();
  });
});

describe("Collection Query 1.1.0", () => {
  const app = (config: Record<string, unknown>, extra: Record<string, { package: string; config?: Record<string, unknown> }> = {}, edges: string[] = []) =>
    graph("money", { q: { package: v11, config: { collectionId: "spent", ...config } }, n: { package: lib("count") }, sum: { package: lib("aggregate"), config: { field: "amount", op: "sum" } }, ...extra }, ["q.records -> n.records", "q.records -> sum.records", ...edges]);

  it("filters on the host, so count and sum cover all 800 matches while one page of 50 is loaded", async () => {
    const { session, stop } = start(lots(), app({ filter: [{ field: "category", op: "eq", value: "food" }], summarize: ["amount"], pageSize: 50, sort: [{ field: "amount", desc: true }] }));
    await session.idle();
    const food = Array.from({ length: 2400 }, (_, i) => i).filter((i) => i % 3 === 0).map(amountOf);
    const page = ds(session.output("q", "records"));
    expect(page.records).toHaveLength(50);
    expect(page.total).toBe(800);
    expect(page.records.map((r) => r.values.amount)).toEqual([...food].sort((a, b) => b - a).slice(0, 50));
    expect(value(session.output("n", "count"))).toBe(800);
    expect(value(session.output("sum", "result"))).toBeCloseTo(food.reduce((a, b) => a + b, 0), 6);
    stop();
  });

  it("turns pages on an event, keeps the total, and falls back to the last page when records go away", async () => {
    const world = lots();
    const pager = testBlock("test.pager", { outputs: { go: { type: "event", schema: "matter.number@1" } } });
    const g = graph("money", { q: { package: v11, config: { collectionId: "spent", pageSize: 500, sort: [{ field: "createdAt" }] } }, t: { package: "test.pager@1.0.0" } }, ["t.go -> q.page"]);
    const { session, stop } = start(world, g, { packages: new Map([...library, ["test.pager@1.0.0", pager]]), impls: [["builtin:test.pager", { viewOutputs: ["go"] }]] });
    await session.idle();
    await session.dispatch("t", "go", 4);
    await session.idle();
    let page = ds(session.output("q", "records"));
    expect([page.offset, page.records.length, page.total]).toEqual([2000, 400, 2400]);
    // A thousand records deleted elsewhere: page 5 no longer exists, so the query lands on the last one.
    for (const r of world.records("money", "spent").slice(0, 1000)) world.personDelete("money", "spent", r.id);
    await session.idle();
    page = ds(session.output("q", "records"));
    expect([page.offset, page.records.length, page.total]).toEqual([1000, 400, 1400]);
    stop();
  });

  it("searches the fields it's told to with the term it's given", async () => {
    const g = app({ searchFields: ["note"] }, { term: { package: lib("constant"), config: { value: "LUNCH 1" } } }, ["term.value -> q.search"]);
    const { session, stop } = start(lots(), g);
    await session.idle();
    const want = Array.from({ length: 2400 }, (_, i) => i).filter((i) => i % 7 === 0 && `lunch ${i}`.includes("lunch 1"));
    expect(value(session.output("n", "count"))).toBe(want.length);
    stop();
  });

  it("gives an empty collection an empty dataset and a count of zero", async () => {
    const world = createWorld([expense]);
    world.createCollection("money", "spent", pin);
    const { session, stop } = start(world, app({}));
    await session.idle();
    expect(ds(session.output("q", "records"))).toMatchObject({ records: [], total: 0 });
    expect(value(session.output("n", "count"))).toBe(0);
    expect(value(session.output("sum", "result"))).toBeNull();
    stop();
  });
});
