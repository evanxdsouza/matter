// Acceptance D: reactive and asynchronous correctness, including the adversarial cases.
import { describe, expect, it } from "vitest";
import type { Manifest } from "@matter/protocol";
import { createSession, RUNTIME_LIMITS, type BlockImplementation } from "../src/session.js";
import { libraryImplementations } from "../src/library.js";
import { createWorld } from "./fake-host.js";
import { approved, assignment, contact, deferred, graph, lib, library, start, testBlock, titles, value } from "./kit.js";

const pin = "student.assignment@1.0.0";
const planner = () => {
  const world = createWorld([assignment, contact]);
  const ids = world.createCollection("planner", "homework", pin, [
    { title: "Essay", subject: "English", deadline: "2027-01-20" },
    { title: "Lab report", subject: "Biology", deadline: "2027-01-10" },
    { title: "Reading", subject: "English", deadline: null, completed: true },
  ]);
  return { world, ids };
};
const query = (collectionId = "homework") => ({ package: lib("collection-query"), config: { collectionId } });
const withBlocks = (...ms: Manifest[]) => new Map([...library, ...ms.map((m) => [`${m.id}@${m.version}`, m] as const)]);

describe("value and query ports", () => {
  it("propagate initial values and tell unset from an explicit null", async () => {
    const { world } = planner();
    const g = graph("planner", { c: { package: lib("constant"), config: { value: null } }, show: { package: lib("display") }, q: query(), pick: { package: lib("record-selector") } },
      ["c.value -> show.value", "q.records -> pick.records"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(session.input("show", "value")).toEqual({ status: "ready", value: null });
    expect(session.output("pick", "selected")).toEqual({ status: "unset" });
    stop();
  });

  it("replay the current value to late subscribers, and fan out to every consumer", async () => {
    const { world } = planner();
    const g = graph("planner", { q: query(), n: { package: lib("count") }, open: { package: lib("filter"), config: { field: "completed", op: "eq", value: false } } },
      ["q.records -> n.records", "q.records -> open.records"]);
    const { session, stop } = start(world, g);
    await session.idle();
    const late: unknown[] = [];
    const late2: unknown[] = [];
    session.on("n", "count", (s) => late.push(value(s as { status: string })));
    session.on("n", "count", (s) => late2.push(value(s as { status: string })));
    expect(late).toEqual([3]);
    expect(late2).toEqual([3]);
    expect(titles(session.output("open", "records"))).toEqual(["Essay", "Lab report"]);
    stop();
  });

  it("show loading, then ready, and a failure as failed downstream too", async () => {
    const { world } = planner();
    const gate = deferred();
    // Phase 11: a collection that doesn't exist yet is "no data yet", not a failure; a refused read is the failure here.
    const g = graph("planner", { q: query(), n: { package: lib("count") }, bad: query(), n2: { package: lib("count") }, later: query("missing") }, ["q.records -> n.records", "bad.records -> n2.records"]);
    const grants = new Set([...approved(g)].filter((k) => !k.includes("bad:")));
    const { session, stop } = start(world, g, { delay: () => gate.promise, grants });
    expect(session.output("q", "records").status).toBe("loading");
    expect(session.lifecycle("q")).toBe("loading");
    gate.release();
    await session.idle();
    expect(session.lifecycle("q")).toBe("ready");
    expect(session.output("n2", "count")).toMatchObject({ status: "failed", error: expect.stringContaining("has not been granted") });
    expect(session.lifecycle("bad")).toBe("failed");
    expect(session.output("later", "records")).toEqual({ status: "unset" });
    expect(session.lifecycle("later")).not.toBe("failed");
    expect(session.diagnostics().find((d) => d.instance === "later")!.log.at(-1)).toMatchObject({ level: "info", code: "COLLECTION_UNINITIALIZED" });
    stop();
  });

  it("recompute each transform once per update, always in the same order", async () => {
    const { world } = planner();
    const runs: string[] = [];
    const spy = (name: string, inner: string): [string, BlockImplementation] => {
      const base = libraryImplementations.get(`builtin:${inner}`)!;
      return [`builtin:spy-${name}`, { compute: (inputs, ctx) => (runs.push(name), base.compute!(inputs, ctx)) }];
    };
    const as = (id: string, of: string) => ({ ...library.get(lib(of))!, id: `test.${id}`, entry: { type: "builtin" as const, handler: `spy-${id}` } });
    const packages = withBlocks(as("f", "filter"), as("s", "sort"), as("n", "count"));
    // One change at the source: each transform runs once, upstream first.
    const g = graph("planner", {
      q: query(), f: { package: "test.f@1.0.0", config: { field: "completed", op: "eq", value: false } },
      s: { package: "test.s@1.0.0", config: { field: "deadline" } }, n: { package: "test.n@1.0.0" },
    }, ["q.records -> f.records", "f.records -> s.records", "s.records -> n.records"]);
    const { session, world: _w, stop } = { ...start(world, g, { packages, impls: [spy("f", "filter"), spy("s", "sort"), spy("n", "count")] }), world };
    await session.idle();
    runs.length = 0;
    world.personUpdate("planner", "homework", world.records("planner", "homework")[0]!.id, { title: "Essay v2", subject: "English", deadline: "2027-01-20", completed: false });
    await session.idle();
    expect(runs).toEqual(["f", "s", "n"]);
    stop();
  });

  it("coalesce rapid updates and never let a stale reply overwrite a newer one", async () => {
    const { world, ids } = planner();
    const gates: ReturnType<typeof deferred>[] = [];
    const g = graph("planner", { q: query(), n: { package: lib("count") } }, ["q.records -> n.records"]);
    let held = false;
    const { session, stop } = start(world, g, { delay: async (op) => { if (op === "query" && held) { const d = deferred(); gates.push(d); await d.promise; } } });
    await session.idle();
    held = true;
    // Three changes in a row; their replies come back newest first, then the stale ones.
    world.personUpdate("planner", "homework", ids[0]!, { title: "A", completed: true });
    world.personUpdate("planner", "homework", ids[1]!, { title: "B", completed: true });
    world.createCollection("planner", "other", pin);
    world.changed({ owner: "planner", collection: "homework" });
    expect(gates).toHaveLength(3);
    gates[2]!.release();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const newest = titles(session.output("q", "records"));
    // The oldest reply lands last; it must not win.
    gates[1]!.release();
    await new Promise((r) => setTimeout(r, 0));
    gates[0]!.release();
    await session.idle();
    expect(titles(session.output("q", "records"))).toEqual(newest);
    expect(newest).toEqual(["A", "B", "Reading"]);
    stop();
  });
});

describe("events", () => {
  const relay = testBlock("test.relay", { inputs: { in: { type: "event", schema: "matter.trigger@1" } }, outputs: { out: { type: "event", schema: "matter.trigger@1" } } });
  const relayImpl: [string, BlockImplementation] = ["builtin:test.relay", { event: (ctx) => ctx.emit("out", {}) }];

  it("are delivered once each, in order, and never replayed to late listeners", async () => {
    const { world } = planner();
    const seen: string[] = [];
    const g = graph("planner", { b: { package: lib("table") }, sel: { package: lib("selected-record") }, q: query() }, ["q.records -> b.records", "b.selected -> sel.select", "q.records -> sel.records"]);
    const { session, stop } = start(world, g);
    await session.idle();
    const [first, second] = world.records("planner", "homework");
    session.on("b", "selected", (r) => seen.push((r as { id: string }).id));
    const rec = (r: typeof first) => ({ ...r!, collection: { owner: "planner", id: "homework", schema: pin } });
    await session.dispatch("b", "selected", rec(first));
    await session.dispatch("b", "selected", rec(second));
    await session.idle();
    expect(seen).toEqual([first!.id, second!.id]);
    expect((value(session.output("sel", "record")) as { id: string }).id).toBe(second!.id);
    const late: unknown[] = [];
    session.on("b", "selected", (r) => late.push(r));
    expect(late).toEqual([]);
    stop();
  });

  it("stop a ping-pong loop at the chain limit instead of the call stack", async () => {
    const { world } = planner();
    const g = graph("planner", { x: { package: "test.relay@1.0.0" }, y: { package: "test.relay@1.0.0" }, go: { package: lib("table") } }, ["x.out -> y.in", "y.out -> x.in"]);
    const { session, stop } = start(world, g, { packages: withBlocks(relay), impls: [relayImpl] });
    const hops: unknown[] = [];
    session.on("x", "out", (p) => hops.push(p));
    // Kick it off from outside, as a view would.
    const kick = testBlock("test.kick", { outputs: { out: { type: "event", schema: "matter.trigger@1" } } });
    const g2 = { ...g, instances: { ...g.instances, k: { package: "test.kick@1.0.0" } }, edges: [...g.edges, { id: "k", from: { instance: "k", port: "out" }, to: { instance: "x", port: "in" } }] };
    stop();
    const run = start(world, g2, { packages: withBlocks(relay, kick), impls: [relayImpl, ["builtin:test.kick", { viewOutputs: ["out"] }]] });
    let count = 0;
    run.session.on("x", "out", () => count++);
    await run.session.dispatch("k", "out", {});
    await run.session.idle();
    expect(count).toBe(RUNTIME_LIMITS.eventChain / 2);
    expect(run.session.diagnostics().flatMap((d) => d.log.map((l) => l.code))).toContain("EVENT_CHAIN_LIMIT");
    expect(hops).toEqual([]);
    run.stop();
  });
});

describe("payloads", () => {
  it("reject a malformed payload at the boundary and leave downstream untouched", async () => {
    const { world } = planner();
    const liar = testBlock("test.liar", { outputs: { records: { type: "query", schema: "matter.record@1" } } });
    const g = graph("planner", { l: { package: "test.liar@1.0.0" }, n: { package: lib("count") } }, ["l.records -> n.records"]);
    const bad = { collection: { owner: "a", id: "x", schema: pin }, records: [{ id: "r", version: 1, values: { title: 5, completed: false } }], total: 1 };
    const { session, stop } = start(world, g, { packages: withBlocks(liar), impls: [["builtin:test.liar", { start: (ctx) => void ctx.publish("records", { status: "ready", value: bad }) }]] });
    await session.idle();
    expect(session.output("l", "records")).toEqual({ status: "unset" });
    expect(session.output("n", "count")).toEqual({ status: "unset" });
    expect(session.diagnostics().find((d) => d.instance === "l")?.log[0]).toMatchObject({ code: "INVALID_PAYLOAD", message: expect.stringContaining("/records/0/values/title") });
    stop();
  });

  it("refuse records of the wrong family on a typed input, even through a generic block", async () => {
    const { world } = planner();
    const people = testBlock("test.people", { inputs: { people: { type: "query", schema: "crm.contact@1" } } });
    const g = graph("planner", { q: query(), p: { package: "test.people@1.0.0" } }, ["q.records -> p.people"]);
    const { session, stop } = start(world, g, { packages: withBlocks(people), impls: [["builtin:test.people", {}]] });
    await session.idle();
    expect(session.input("p", "people")).toMatchObject({ status: "failed", error: expect.stringContaining("takes crm.contact@1") });
    stop();
  });

  it("fail a block that names a field its records don't have, and say which", async () => {
    const { world } = planner();
    const g = graph("planner", { q: query(), s: { package: lib("sort"), config: { field: "dueDate" } } }, ["q.records -> s.records"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(session.output("s", "records")).toMatchObject({ status: "failed", error: 'student.assignment@1.0.0 has no field "dueDate"' });
    expect(session.lifecycle("s")).toBe("failed");
    stop();
  });
});

describe("lifecycle", () => {
  it("cancels pending work on dispose and refuses anything afterwards", async () => {
    const { world } = planner();
    const gate = deferred();
    let disposed = 0;
    const watch = testBlock("test.watch", {});
    const g = graph("planner", { q: query(), w: { package: "test.watch@1.0.0" } });
    const { session, stop } = start(world, g, { packages: withBlocks(watch), impls: [["builtin:test.watch", { dispose: () => void disposed++ }]], delay: () => gate.promise });
    let pings = 0;
    session.watch("q", () => pings++);
    stop();
    gate.release();
    await new Promise((r) => setTimeout(r, 5));
    expect(session.output("q", "records").status).toBe("loading");
    expect(session.lifecycle("q")).toBe("disposed");
    expect(disposed).toBe(1);
    const before = pings;
    expect(await session.invoke("w", "run")).toMatchObject({ ok: false, code: "CANCELLED" });
    expect(pings).toBe(before);
  });

  it("keeps a replaced revision's late replies out of the new session", async () => {
    const { world } = planner();
    const gate = deferred();
    const v1 = graph("planner", { q: query(), f: { package: lib("filter"), config: { field: "subject", op: "eq", value: "English" } } }, ["q.records -> f.records"]);
    const old = start(world, v1, { delay: () => gate.promise });
    const v2 = graph("planner", { q: query(), f: { package: lib("filter"), config: { field: "subject", op: "eq", value: "Biology" } } }, ["q.records -> f.records"], undefined, 2);
    old.stop();
    const fresh = start(world, v2);
    await fresh.session.idle();
    gate.release();
    await old.session.idle();
    expect(titles(fresh.session.output("f", "records"))).toEqual(["Lab report"]);
    expect(old.session.output("f", "records").status).not.toBe("ready");
    fresh.stop();
  });

  it("starts the rest of the app when one block has no trusted implementation", async () => {
    const { world } = planner();
    const ghost = testBlock("test.ghost", {});
    const g = graph("planner", { q: query(), n: { package: lib("count") }, x: { package: "test.ghost@1.0.0" } }, ["q.records -> n.records"]);
    const { session, stop } = start(world, g, { packages: withBlocks(ghost) });
    await session.idle();
    expect(session.problems.map((p) => p.code)).toEqual(["ENTRY_UNSUPPORTED"]);
    expect(session.lifecycle("x")).toBe("failed");
    expect(value(session.output("n", "count"))).toBe(3);
    stop();
  });

  it("refuses to start a graph with a reactive cycle", () => {
    const { world } = planner();
    const loop = testBlock("test.loop", { inputs: { a: { type: "value", schema: "matter.value@1" } }, outputs: { b: { type: "value", schema: "matter.value@1" } } });
    const g = graph("planner", { x: { package: "test.loop@1.0.0" }, y: { package: "test.loop@1.0.0" } }, ["x.b -> y.a", "y.b -> x.a"]);
    const { session, stop } = start(world, g, { packages: withBlocks(loop), impls: [["builtin:test.loop", { compute: ({ a }) => ({ b: a }) }]] });
    expect(session.problems.map((p) => p.code)).toContain("GRAPH_CYCLE");
    expect(session.has("x")).toBe(false);
    stop();
  });
});

describe("collections and apps", () => {
  it("refresh a query after a committed write, and only then", async () => {
    const { world } = planner();
    const g = graph("planner", { q: query(), n: { package: lib("count") }, add: { package: lib("create-record"), config: { collectionId: "homework", values: { title: "Poster" } } }, bad: { package: lib("create-record"), config: { collectionId: "homework", values: { title: "" } } } },
      ["q.records -> n.records"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(await session.invoke("bad", "run")).toMatchObject({ ok: false, code: "INVALID" });
    await session.idle();
    expect(value(session.output("n", "count"))).toBe(3);
    expect(await session.invoke("add", "run")).toMatchObject({ ok: true });
    await session.idle();
    expect(value(session.output("n", "count"))).toBe(4);
    stop();
  });

  it("refresh every app that shares a collection, and keep apps apart otherwise", async () => {
    const { world, ids } = planner();
    world.createCollection("school", "homework", pin, [{ title: "School only" }]);
    const mine = start(world, graph("planner", { q: query(), done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } }, pick: { package: lib("record-selector") } }, ["q.records -> pick.records", "pick.selected -> done.record"]));
    const shared = start(world, graph("tutor", { q: query("theirs") }, [], { theirs: { app: "planner", collection: "homework" } }));
    const other = start(world, graph("school", { q: query() }));
    await Promise.all([mine.session.idle(), shared.session.idle(), other.session.idle()]);
    await mine.session.dispatch("pick", "selected", { id: ids[0] });
    expect(await mine.session.invoke("done", "run")).toMatchObject({ ok: true });
    await Promise.all([mine.session.idle(), shared.session.idle(), other.session.idle()]);
    const essay = (s: typeof mine) => (value(s.session.output("q", "records")) as { records: { id: string; values: { completed: boolean } }[] }).records.find((r) => r.id === ids[0]);
    expect(essay(shared)?.values.completed).toBe(true);
    expect(titles(other.session.output("q", "records"))).toEqual(["School only"]);
    // Same instance ids in another app reach that app's collection, never this one.
    expect(world.calls.filter((c) => c.app === "school").every((c) => c.op === "collection.read")).toBe(true);
    for (const s of [mine, shared, other]) s.stop();
  });

  it("surface a denied write, change nothing, and stop access once a grant is gone", async () => {
    const { world, ids } = planner();
    const g = graph("planner", { q: query(), pick: { package: lib("record-selector") }, done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } } }, ["q.records -> pick.records", "pick.selected -> done.record"]);
    const grants = approved(g);
    grants.delete("done:collection.write");
    const { session, host, stop } = start(world, g, { grants });
    await session.idle();
    await session.dispatch("pick", "selected", { id: ids[0] });
    expect(await session.invoke("done", "run")).toMatchObject({ ok: false, code: "GRANT_MISSING" });
    expect(world.records("planner", "homework")[0]!.version).toBe(1);
    expect(session.diagnostics().find((d) => d.instance === "done")?.log.at(-1)?.level).toBe("denied");
    host.grants.delete([...host.grants].find((x) => x.startsWith("@scope:q:"))!);
    world.changed({ owner: "planner", collection: "homework" });
    await session.idle();
    expect(session.output("q", "records")).toMatchObject({ status: "failed" });
    stop();
  });

  it("report a failed action without retrying it or pretending it worked", async () => {
    const { world, ids } = planner();
    const g = graph("planner", { q: query(), pick: { package: lib("record-selector") }, done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } } }, ["q.records -> pick.records", "pick.selected -> done.record"]);
    const { session, stop } = start(world, g);
    await session.idle();
    await session.dispatch("pick", "selected", { id: ids[0] });
    // Someone else edits it first: the action holds an old version.
    world.personUpdate("planner", "homework", ids[0]!, { title: "Essay (edited)", completed: false });
    const results: unknown[] = [];
    session.on("done", "done", (r) => results.push(r));
    const r = await session.invoke("done", "run");
    expect(r).toMatchObject({ ok: false, code: expect.stringMatching(/VERSION_CONFLICT|^$/) });
    expect(results).toEqual([r]);
    expect(world.calls.filter((c) => c.instance === "done")).toHaveLength(1);
    expect(world.records("planner", "homework")[0]!.values.completed).toBe(false);
    stop();
  });
});

describe("actions and authority", () => {
  const chain = testBlock("test.chain", { inputs: { run: { type: "action", schema: "matter.trigger@1" } }, outputs: { next: { type: "action", schema: "matter.trigger@1" } } });
  const chainImpl: [string, BlockImplementation] = ["builtin:test.chain", { perform: async (ctx, _p, _x, meta) => { const r = await ctx.request("next", {}, meta); return r.ok ? { ok: true } : r; } }];

  it("stop actions that set each other off", async () => {
    const { world } = planner();
    const g = graph("planner", { a: { package: "test.chain@1.0.0" }, b: { package: "test.chain@1.0.0" }, c: { package: "test.chain@1.0.0" } }, ["a.next -> b.run", "b.next -> c.run", "c.next -> a.run"]);
    const { session, stop } = start(world, g, { packages: withBlocks(chain), impls: [chainImpl] });
    // a is already busy when the loop comes back round to it, so it's refused before any limit.
    expect(await session.invoke("a", "run")).toMatchObject({ ok: false, code: "BUSY" });
    // Without the busy guard in the way, the chain limit is what stops it.
    const line = graph("planner", Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((id) => [id, { package: "test.chain@1.0.0" }])), ["a.next -> b.run", "b.next -> c.run", "c.next -> d.run", "d.next -> e.run", "e.next -> f.run", "f.next -> g.run"]);
    stop();
    const run = start(world, line, { packages: withBlocks(chain), impls: [chainImpl] });
    expect(await run.session.invoke("a", "run")).toMatchObject({ ok: false, code: "ACTION_CHAIN_LIMIT" });
    run.stop();
  });

  it("let a connection carry data but not authority", async () => {
    const { world } = planner();
    world.createCollection("planner", "private", pin, [{ title: "Diary" }]);
    // The reader holds read access to "private"; the writer may write only "homework".
    const g = graph("planner", {
      secret: query("private"), pick: { package: lib("record-selector") },
      done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } },
    }, ["secret.records -> pick.records", "pick.selected -> done.record"]);
    const { session, stop } = start(world, g);
    await session.idle();
    await session.dispatch("pick", "selected", { id: world.records("planner", "private")[0]!.id });
    expect(await session.invoke("done", "run")).toMatchObject({ ok: false, code: "WRONG_COLLECTION" });
    expect(world.calls.some((c) => c.instance === "done")).toBe(false);
    expect(world.records("planner", "private")[0]!.version).toBe(1);
    stop();
  });

  it("never delete because another block asked; only a person's confirm in the block does", async () => {
    const { world, ids } = planner();
    const g = graph("planner", { q: query(), pick: { package: lib("record-selector") }, go: { package: lib("button") }, del: { package: lib("delete-record"), config: { collectionId: "homework" } } },
      ["q.records -> pick.records", "pick.selected -> del.record", "go.press -> del.run"]);
    const { session, stop } = start(world, g);
    await session.idle();
    await session.dispatch("pick", "selected", { id: ids[1] });
    expect(await session.dispatch("go", "press")).toMatchObject({ ok: false, code: "CONFIRMATION_REQUIRED" });
    expect(world.records("planner", "homework")).toHaveLength(3);
    expect(await session.invoke("del", "run")).toMatchObject({ ok: true, recordId: ids[1] });
    expect(world.records("planner", "homework")).toHaveLength(2);
    stop();
  });

  it("never run an action or write in a preview, even when asked to", async () => {
    const { world } = planner();
    const g = graph("planner", { q: query(), go: { package: lib("button") }, add: { package: lib("create-record"), config: { collectionId: "homework", values: { title: "x" } } } }, ["go.press -> add.run"]);
    const { session, stop } = start(world, g, { mode: "preview" });
    await session.idle();
    expect(await session.dispatch("go", "press")).toMatchObject({ ok: false, code: "PREVIEW" });
    expect(await session.invoke("add", "run")).toMatchObject({ ok: false, code: "PREVIEW" });
    expect(world.calls.filter((c) => c.op !== "collection.read")).toEqual([]);
    expect(world.records("planner", "homework")).toHaveLength(3);
    // Reads still work, so a preview can show what the graph would display.
    expect(value(session.output("q", "records"))).toMatchObject({ total: 3 });
    stop();
  });

  it("refuse a second request while one is running, without queueing it", async () => {
    const { world } = planner();
    const gate = deferred();
    const g = graph("planner", { add: { package: lib("create-record"), config: { collectionId: "homework", values: { title: "Once" } } } });
    const { session, stop } = start(world, g, { delay: (op) => (op === "create" ? gate.promise : Promise.resolve()) });
    const first = session.invoke("add", "run");
    expect(session.lifecycle("add")).toBe("running");
    expect(await session.invoke("add", "run")).toMatchObject({ ok: false, code: "BUSY" });
    gate.release();
    expect(await first).toMatchObject({ ok: true });
    await session.idle();
    expect(world.records("planner", "homework").filter((r) => r.values.title === "Once")).toHaveLength(1);
    stop();
  });

  it("don't run anything just because the app opened", async () => {
    const { world } = planner();
    const g = graph("planner", { go: { package: lib("button") }, add: { package: lib("create-record"), config: { collectionId: "homework", values: { title: "x" } } } }, ["go.press -> add.run"]);
    const s = createSession({ graph: g, packages: library, implementations: libraryImplementations, host: world.hostFor(() => g, approved(g)) });
    await s.idle();
    expect(world.calls).toEqual([]);
    s.dispose();
  });
});
