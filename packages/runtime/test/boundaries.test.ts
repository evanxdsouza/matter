// Phase 11 §4: each port kind checked on the side that receives, sizes in bytes, and selections
// and projections that can't outlive or outgrow the data they came from.
import { describe, expect, it } from "vitest";
import { validatePayload, type Manifest } from "@matter/protocol";
import { MemoryRevisionStore, createApp, previewProposal } from "../src/index.js";
import { createWorld } from "./fake-host.js";
import { approved, assignment, contact, graph, lib, library, start, testBlock, value } from "./kit.js";

const pin = "student.assignment@1.0.0";
const planner = () => {
  const world = createWorld([assignment, contact]);
  const [essay] = world.createCollection("planner", "homework", pin, [{ title: "Essay", subject: "English" }, { title: "Lab report" }]);
  return { world, essay: essay! };
};
const withBlocks = (...ms: Manifest[]) => new Map([...library, ...ms.map((m) => [`${m.id}@${m.version}`, m] as const)]);
const logOf = (session: { diagnostics(): { instance: string; log: { code: string; message: string }[] }[] }, id: string) => session.diagnostics().find((d) => d.instance === id)!.log;

describe("events, checked where they land", () => {
  it("don't hand assignments to a handler that takes contacts, even when the sender only promised generic records", async () => {
    const { world, essay } = planner();
    const people = testBlock("test.people", { inputs: { person: { type: "event", schema: "crm.contact@1" } } });
    const got: unknown[] = [];
    const g = graph("planner", { q: { package: lib("collection-query"), config: { collectionId: "homework" } }, t: { package: lib("table") }, p: { package: "test.people@1.0.0" } }, ["q.records -> t.records", "t.selected -> p.person"]);
    const { session, stop } = start(world, g, { packages: withBlocks(people), impls: [["builtin:test.people", { event: (_ctx, _port, payload) => void got.push(payload) }]] });
    await session.idle();
    const rec = (session.input("t", "records") as { value: { records: { id: string }[]; collection: unknown } }).value;
    await session.dispatch("t", "selected", { ...rec.records.find((r) => r.id === essay)!, collection: rec.collection });
    await session.idle();
    expect(got).toEqual([]);
    expect(logOf(session, "p").at(-1)).toMatchObject({ code: "CONNECTION_REJECTED", message: expect.stringContaining("takes crm.contact@1") });
    stop();
  });
});

describe("payload size", () => {
  it("is measured in UTF-8 bytes, so 600 000 accented letters (1.2 MB) don't pass as 600 KB", () => {
    expect(validatePayload("value", "matter.value@1", "é".repeat(600_000), () => undefined)).toEqual([{ path: "", message: "is larger than 1000000 bytes" }]);
    expect(validatePayload("value", "matter.value@1", "e".repeat(600_000), () => undefined)).toEqual([]);
  });
});

describe("selections", () => {
  it("fail with their records, so a revoked read can't leave a record to write to", async () => {
    const { world, essay } = planner();
    const g = graph("planner", {
      q: { package: lib("collection-query"), config: { collectionId: "homework" } },
      pick: { package: lib("record-selector") },
      done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } },
    }, ["q.records -> pick.records", "pick.selected -> done.record"]);
    const grants = approved(g);
    const { session, host, stop } = start(world, g, { grants });
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    expect(session.output("pick", "selected").status).toBe("ready");
    // The read is revoked; the next change notice reloads and is refused.
    for (const k of [...host.grants]) if (k.includes("q:collection.read")) host.grants.delete(k);
    world.changed({ owner: "planner", collection: "homework" });
    await session.idle();
    expect(session.output("pick", "selected")).toMatchObject({ status: "failed", error: expect.stringContaining("records this pick came from failed") });
    expect(await session.invoke("done", "run")).toMatchObject({ ok: false, code: "NO_RECORD" });
    expect(world.records("planner", "homework").find((r) => r.id === essay)!.values.completed).toBe(false);
    stop();
  });

  it("keep a pick that's merely on another page, and drop it once a complete list shows it's gone", async () => {
    const world = createWorld([assignment]);
    const ids = world.createCollection("planner", "homework", pin, Array.from({ length: 30 }, (_, i) => ({ title: `A${i}` })));
    const pager = testBlock("test.pager", { outputs: { go: { type: "event", schema: "matter.number@1" } } });
    const g = graph("planner", {
      q: { package: "matter.collection-query@1.1.0", config: { collectionId: "homework", pageSize: 10 } },
      pick: { package: lib("record-selector") }, t: { package: "test.pager@1.0.0" },
    }, ["q.records -> pick.records", "t.go -> q.page"]);
    const { session, stop } = start(world, g, { packages: withBlocks(pager), impls: [["builtin:test.pager", { viewOutputs: ["go"] }]] });
    await session.idle();
    await session.dispatch("pick", "selected", { id: ids[3] });
    await session.dispatch("t", "go", 2);
    await session.idle();
    expect((value(session.output("pick", "selected")) as { id: string }).id).toBe(ids[3]);
    // Gone, but a partial page can't tell gone from elsewhere: kept (a write would still be refused by its version).
    world.personDelete("planner", "homework", ids[3]!);
    await session.idle();
    expect((value(session.output("pick", "selected")) as { id: string }).id).toBe(ids[3]);
    // Down to 9 records, the one page is the whole collection, and it isn't there.
    for (const id of ids.slice(10)) world.personDelete("planner", "homework", id);
    await session.idle();
    expect(value(session.output("pick", "selected"))).toBeNull();
    stop();
  });
});

describe("projections", () => {
  it("may only hold the fields they name", () => {
    const lookup = (ref: string) => (ref === pin ? assignment : undefined);
    const base = { id: "r1", version: 1, collection: { owner: "planner", id: "homework", schema: pin }, fields: ["title"] };
    expect(validatePayload("value", "matter.record@1", { ...base, values: { title: "Essay" } }, lookup)).toEqual([]);
    expect(validatePayload("value", "matter.record@1", { ...base, values: { title: "Essay", completed: true } }, lookup)).toEqual([{ path: "/values/completed", message: "is a field this projection left out" }]);
  });

  it("can't be written back as whole records", async () => {
    const { world, essay } = planner();
    const g = graph("planner", {
      q: { package: lib("collection-query"), config: { collectionId: "homework" } },
      cut: { package: lib("project"), config: { fields: ["title"] } },
      pick: { package: lib("record-selector") },
      done: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } },
    }, ["q.records -> cut.records", "cut.records -> pick.records", "pick.selected -> done.record"]);
    const { session, stop } = start(world, g);
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    expect(await session.invoke("done", "run")).toMatchObject({ ok: false, code: "PROJECTED" });
    stop();
  });
});

describe("proposals", () => {
  it("can't add a block that isn't installed, however plausible its name", async () => {
    const store = new MemoryRevisionStore();
    await createApp(store, library, { schemaVersion: 1, appId: "a", revision: 1, instances: {}, edges: [], layout: { panels: [] } });
    const p = await previewProposal(store, library, { proposalId: "p", appId: "a", baseRevision: 1, reason: "t", requestedGrants: [], ops: [{ op: "addInstance", id: "magic", package: "matter.smart-form@1.0.0" }] });
    expect(p.ok).toBe(false);
    expect(p.diagnostics[0]).toMatchObject({ code: "PACKAGE_UNRESOLVED", severity: "error" });
  });
});
