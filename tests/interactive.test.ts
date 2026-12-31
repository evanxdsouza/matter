// Phase 11 acceptance A–D: interactive apps built from a blank app with patch ops, on nothing but
// the generic library. The same fixture drives src-tauri/src/phase11.rs against the real store.
import { describe, expect, it } from "vitest";
import type { Graph, Manifest, SchemaDefinition } from "@matter/protocol";
import { commitProposal, createApp, libraryManifests, MemoryRevisionStore, previewProposal, type PatchOp } from "../packages/runtime/src/index.js";
import { createWorld } from "../packages/runtime/test/fake-host.js";
import { library, start, titles, value } from "../packages/runtime/test/kit.js";
import fixture from "./fixtures/interactive.json" with { type: "json" };

type App = { schema: SchemaDefinition; collection: string; records?: Record<string, unknown>[]; graph: Graph };
const A = fixture.assignments as unknown as App;
const B = fixture.money as unknown as App & { generate: { count: number; categories: string[] } };
const C = fixture.sales as unknown as App;
const D = fixture.evolution as unknown as { schema: SchemaDefinition; ops: PatchOp[] };
const packages: ReadonlyMap<string, Manifest> = library;

const save = async (store: MemoryRevisionStore, appId: string, ops: PatchOp[]) => {
  const head = (await store.head(appId))!;
  const base = { proposalId: crypto.randomUUID(), appId, baseRevision: head.graph.revision, reason: "test", ops };
  const first = await previewProposal(store, packages, { ...base, requestedGrants: [] });
  const proposal = { ...base, requestedGrants: first.newGrants };
  const preview = await previewProposal(store, packages, proposal);
  expect(preview.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const done = await commitProposal(store, packages, proposal, { proposalDigest: preview.proposalDigest });
  if (!done.ok) throw new Error(JSON.stringify(done.diagnostics));
  return { revision: done.revision, asked: first.newGrants };
};

/** A blank app, then the fixture's blocks, links and panels as ops, the way Compose would send them. */
const build = async (app: App, records = app.records ?? []) => {
  const store = new MemoryRevisionStore();
  const appId = app.graph.appId;
  await createApp(store, packages, { schemaVersion: 1, appId, revision: 1, instances: {}, edges: [], layout: { panels: [] } });
  const ops: PatchOp[] = [
    ...Object.entries(app.graph.instances).map(([id, i]): PatchOp => ({ op: "addInstance", id, package: i.package, ...(i.config ? { config: i.config } : {}) })),
    ...app.graph.edges.map((e): PatchOp => ({ op: "connect", id: e.id, from: `${e.from.instance}.${e.from.port}`, to: `${e.to.instance}.${e.to.port}` })),
    ...app.graph.layout.panels.flatMap(({ instance, region, when, ...rest }): PatchOp[] => [
      { op: "addPanel", instance, region },
      ...(when || Object.keys(rest).length ? [{ op: "setPanel" as const, instance, ...rest, ...(when ? { when: `${when.instance}.${when.port}` } : {}) }] : []),
    ]),
  ];
  const { revision } = await save(store, appId, ops);
  const world = createWorld([app.schema]);
  const pin = `${app.schema.id}@${app.schema.version}`;
  world.createCollection(appId, app.collection, pin, records);
  const pins = new Map([[app.collection, pin]]);
  const open = (graph: Graph) => start(world, graph, { context: { pins } });
  return { store, world, revision, pins, open };
};

const out = (s: { status: string; value?: unknown }) => value(s);
type Session = import("../packages/runtime/src/index.js").Session;
const rows = (session: Session, block = "table") => (session.input(block, "records") as { value: { records: { id: string; version: number; values: Record<string, unknown> }[] } }).value.records;
const pick = async (session: Session, block: string, id: string) => {
  await session.dispatch(block, "current", { id });
  await session.idle();
};

describe("the acceptance apps", () => {
  it("use nothing but the generic library", () => {
    const generic = new Set(libraryManifests.map((m) => `${m.id}@${m.version}`));
    const used = [A, B, C].flatMap((a) => Object.values(a.graph.instances).map((i) => i.package)).concat(D.ops.flatMap((o) => (o.op === "addInstance" ? [o.package] : [])));
    expect(used.filter((p) => !generic.has(p))).toEqual([]);
  });
});

describe("Acceptance A: an assignment manager", () => {
  it("searches, filters, adds through a form, edits in the table, counts what's left and asks before deleting", async () => {
    const { world, revision, open } = await build(A);
    const { session, stop } = open(revision.graph);
    await session.idle();
    // Deadlines first to last; the one with no deadline sorts last.
    expect(titles(session.input("table", "records"))).toEqual(["Source evaluation", "Algebra worksheet", "Lab report: titration", "Geometry proofs", "Essay on causes of WW1", "Poetry analysis"]);
    expect(out(session.input("openCard", "value"))).toBe(4);
    expect(out(session.output("allDone", "result"))).toBe(false);

    await session.dispatch("search", "value", "PROOF");
    await session.idle();
    expect(titles(session.input("table", "records"))).toEqual(["Geometry proofs"]);
    await session.dispatch("search", "value", "");
    await session.dispatch("subject", "value", "Maths");
    await session.idle();
    expect(titles(session.input("table", "records"))).toEqual(["Algebra worksheet", "Geometry proofs"]);

    await session.dispatch("form", "values", { title: "Book report", subject: "Art" });
    expect(out(session.output("form", "valid"))).toBe(false);
    expect(await session.dispatch("form", "submit")).toMatchObject({ ok: false, code: "INVALID" });
    await session.dispatch("form", "values", { subject: "English", deadline: "2027-03-01" });
    expect(await session.dispatch("form", "submit")).toMatchObject({ ok: true });
    await session.idle();
    expect(out(session.input("openCard", "value"))).toBe(5);

    const algebra = rows(session).find((r) => r.values.title === "Algebra worksheet")!;
    await pick(session, "table", algebra.id);
    expect(await session.dispatch("table", "edit", { values: { completed: true }, base: { id: algebra.id, version: algebra.version } })).toMatchObject({ ok: true });
    await session.idle();
    expect(out(session.input("openCard", "value"))).toBe(4);

    // Delete runs only on the person's own confirm in its block.
    const geometry = rows(session).find((r) => r.values.title === "Geometry proofs")!;
    await pick(session, "table", geometry.id);
    expect(await session.invoke("remove", "run")).toMatchObject({ ok: true });
    await session.idle();
    expect(world.records("assignments", "assignments").some((r) => r.id === geometry.id)).toBe(false);

    for (const r of world.records("assignments", "assignments").filter((r) => !r.values.completed)) {
      world.personUpdate("assignments", "assignments", r.id, { ...r.values, completed: true });
    }
    await session.idle();
    expect([out(session.input("openCard", "value")), out(session.output("allDone", "result"))]).toEqual([0, true]);
    stop();
  });
});

/** The fixture's rule for record i, written once here and once in phase11.rs. */
const transaction = (i: number, cats: string[]) => {
  const category = cats[i % 5]!;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `2026-${pad((i % 12) + 1)}-${pad((i % 28) + 1)}`,
    description: `${category} ${i}`,
    amount: category === "salary" ? 3000 : ((i * 37) % 20000) / 100,
    category,
    kind: category === "salary" ? "income" : "expense",
  };
};

describe("Acceptance B: a personal finance organizer over thousands of records", () => {
  const all = Array.from({ length: B.generate.count }, (_, i) => transaction(i, B.generate.categories));
  const sum = (rs: typeof all) => rs.reduce((a, r) => a + r.amount, 0);

  it("totals every match, not the page on screen, and pages without losing count", async () => {
    const { revision, open } = await build(B, all);
    const { session, stop } = open(revision.graph);
    await session.idle();
    const spent = all.filter((r) => r.kind === "expense");
    expect(out(session.input("countCard", "value"))).toBe(spent.length);
    expect(out(session.input("totalCard", "value"))).toBeCloseTo(sum(spent), 6);
    expect(out(session.input("incomeCard", "value"))).toBe(600 * 3000);
    expect(rows(session)).toHaveLength(50);

    await session.dispatch("table", "page", 3);
    await session.idle();
    const page = session.input("table", "records") as { value: { offset: number; total: number } };
    expect([page.value.offset, page.value.total]).toEqual([150, spent.length]);
    expect(out(session.input("totalCard", "value"))).toBeCloseTo(sum(spent), 6);

    await session.dispatch("category", "value", "rent");
    await session.dispatch("search", "value", "RENT 1");
    await session.idle();
    const rentOnes = spent.filter((r) => r.category === "rent" && r.description.toLowerCase().includes("rent 1"));
    expect(out(session.input("countCard", "value"))).toBe(rentOnes.length);
    expect(out(session.input("totalCard", "value"))).toBeCloseTo(sum(rentOnes), 6);
    // A new filter starts again from the first page.
    expect((session.input("table", "records") as { value: { offset?: number } }).value.offset ?? 0).toBe(0);
    stop();
  });

  it("adds a transaction typed into the form, with the amount as a number", async () => {
    const { world, revision, open } = await build(B, all.slice(0, 20));
    const { session, stop } = open(revision.graph);
    await session.idle();
    await session.dispatch("form", "values", { date: "2026-12-31", description: "Coffee", amount: "4.50", category: "fun", kind: "expense" });
    expect(await session.dispatch("form", "submit")).toMatchObject({ ok: true });
    expect(world.records("money", "transactions").at(-1)!.values).toEqual({ date: "2026-12-31", description: "Coffee", amount: 4.5, category: "fun", kind: "expense" });
    stop();
  });
});

describe("Acceptance C: a small CRM", () => {
  it("edits a picked contact in a form, refuses to overwrite a newer change, and keeps totals honest", async () => {
    const { world, revision, open } = await build(C);
    const { session, stop } = open(revision.graph);
    await session.idle();
    expect(titles(session.input("list", "records"), "name")).toEqual(["Ada Byron", "Alan Turing", "Barbara Liskov", "Edsger Dijkstra", "Grace Hopper"]);
    expect(out(session.input("pipelineCard", "value"))).toBe(1200 + 5400 + 800 + 2600);
    expect([out(session.input("progress", "value")), out(session.input("progress", "max"))]).toEqual([1, 5]);
    expect(session.input("hint", "when").status).toBe("unset");

    const grace = rows(session, "list").find((r) => r.values.name === "Grace Hopper")!;
    await pick(session, "list", grace.id);
    expect(out(session.input("hint", "when"))).toBe(false);
    await session.dispatch("edit", "values", { stage: "customer" });
    world.personUpdate("sales", "contacts", grace.id, { ...grace.values, value: 6000 });
    await session.idle();
    expect(await session.dispatch("edit", "submit")).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(world.records("sales", "contacts").find((r) => r.id === grace.id)!.values).toMatchObject({ stage: "qualified", value: 6000 });

    await session.dispatch("edit", "values", null); // discard, load the latest
    await session.dispatch("edit", "values", { stage: "customer" });
    expect(await session.dispatch("edit", "submit")).toMatchObject({ ok: true });
    await session.idle();
    expect(out(session.input("progress", "value"))).toBe(2);
    expect(out(session.input("pipelineCard", "value"))).toBe(1200 + 6000 + 800 + 2600);

    await session.dispatch("search", "value", "subst");
    await session.idle();
    expect(titles(session.input("list", "records"), "name")).toEqual(["Barbara Liskov"]);

    expect(await session.dispatch("newContact", "submit")).toMatchObject({ ok: false, code: "INVALID" });
    await session.dispatch("newContact", "values", { name: "Katherine Johnson", company: "Orbits", value: "900" });
    expect(await session.dispatch("newContact", "submit")).toMatchObject({ ok: true });
    await session.idle();
    expect(out(session.input("progress", "max"))).toBe(6);
    stop();
  });
});

describe("Acceptance D: the assignment manager evolves", () => {
  it(`"${D.ops.length} ops and one migration": ${fixture.evolution.request}`, async () => {
    const { store, world, pins, open } = await build(A);
    // The schema gains a priority with a default; the collection follows only because every record fits.
    world.addSchema(D.schema);
    const pin = `${D.schema.id}@${D.schema.version}`;
    world.migrate("assignments", "assignments", pin);
    pins.set("assignments", pin);
    expect(world.records("assignments", "assignments").every((r) => r.values.priority === "medium")).toBe(true);

    // A mistaken op is refused whole: nothing half-applies.
    const head = (await store.head("assignments"))!;
    const wrong = await previewProposal(store, packages, { proposalId: "x", appId: "assignments", baseRevision: head.graph.revision, reason: "t", ops: [{ op: "setConfig", id: "nope", config: {} }], requestedGrants: [] });
    expect(wrong.diagnostics.some((d) => d.severity === "error")).toBe(true);

    const { revision, asked } = await save(store, "assignments", D.ops);
    expect(asked.filter((g) => g.startsWith("urgent:"))).toEqual(["urgent:collection.read"]);
    const { session, stop } = open(revision.graph);
    await session.idle();
    expect(out(session.input("urgentCard", "value"))).toBe(0);

    for (const title of ["Essay on causes of WW1", "Algebra worksheet", "Source evaluation"]) {
      const r = rows(session).find((x) => x.values.title === title)!;
      await pick(session, "table", r.id);
      expect(await session.dispatch("table", "edit", { values: { priority: "high" }, base: { id: r.id, version: r.version } })).toMatchObject({ ok: true });
      await session.idle();
    }
    // Source evaluation is already done, so two are high priority and still open.
    expect(out(session.input("urgentCard", "value"))).toBe(2);

    await session.dispatch("search", "value", "math");
    await session.idle();
    expect(titles(session.input("table", "records"))).toEqual(["Algebra worksheet", "Geometry proofs"]);
    await session.dispatch("subject", "value", "high");
    await session.idle();
    expect(titles(session.input("table", "records"))).toEqual(["Algebra worksheet"]);

    await session.dispatch("form", "values", { title: "Revision plan", subject: "Science", priority: "high" });
    expect(await session.dispatch("form", "submit")).toMatchObject({ ok: true });
    await session.idle();
    expect(out(session.input("urgentCard", "value"))).toBe(3);
    stop();
  });
});
