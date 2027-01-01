// Phase 11 §9–11: inputs that send typed values, a form checked against its collection's schema,
// and writes whose values come from connections but whose authority never does.
import { describe, expect, it } from "vitest";
import { checkEntry } from "../src/library.js";
import { createWorld } from "./fake-host.js";
import { assignment, contact, deferred, graph, lib, lib11, library, start, testBlock, value } from "./kit.js";

const pin = "student.assignment@1.0.0";
const pins = { pins: new Map([["homework", pin]]) };
const planner = () => {
  const world = createWorld([assignment, contact]);
  const [essay, lab] = world.createCollection("planner", "homework", pin, [{ title: "Essay", subject: "English" }, { title: "Lab report", subject: "Chemistry" }]);
  world.createCollection("planner", "people", "crm.contact@1.0.0", [{ name: "Ada", stage: "lead" }]);
  return { world, essay: essay!, lab: lab! };
};
const shown = (session: { shown(id: string): { status: string; value?: unknown } }, id: string) => value(session.shown(id)) as Record<string, unknown>;

describe("an entry, as each input reads it", () => {
  it.each([
    ["matter.number-input", { min: 0, max: 10 }, "7", { value: 7, error: null }],
    ["matter.number-input", { min: 0, max: 10 }, "eleven", { value: null, error: "must be a number" }],
    ["matter.number-input", { max: 10 }, 12, { value: null, error: "must be at most 10" }],
    ["matter.number-input", { integer: true }, 1.5, { value: null, error: "must be a whole number" }],
    ["matter.number-input", { required: true }, "", { value: null, error: "is required" }],
    ["matter.text-input", { maxLength: 3 }, "ruby", { value: null, error: "must be at most 3 characters" }],
    ["matter.text-input", {}, "", { value: null, error: null }],
    ["matter.search-input", {}, "  lab  ", { value: "lab", error: null }],
    ["matter.search-input", {}, "   ", { value: null, error: null }],
    ["matter.checkbox", { required: true }, false, { value: false, error: "must be ticked" }],
    ["matter.checkbox", {}, true, { value: true, error: null }],
    ["matter.select", { options: [{ value: "high" }, { value: "low" }] }, "medium", { value: null, error: "isn't one of the choices" }],
    ["matter.multi-select", { options: [{ value: "a" }, { value: "b" }], maxItems: 1 }, ["a", "b"], { value: [], error: "pick at most 1" }],
    ["matter.multi-select", { options: [{ value: "a" }, { value: "b" }] }, ["a", "a"], { value: ["a"], error: null }],
    ["matter.date-input", {}, "2027-02-30", { value: null, error: "must be a date like 2027-01-31" }],
    ["matter.date-input", { min: "2027-01-01" }, "2026-12-31", { value: null, error: "must be on or after 2027-01-01" }],
    ["matter.date-input", {}, "2027-02-28", { value: "2027-02-28", error: null }],
  ])("%s %j given %j", (id, config, raw, want) => expect(checkEntry(id, config, raw)).toEqual(want));
});

describe("inputs in a session", () => {
  it("start at their initial value, send what's typed, and reset when told", async () => {
    const { world } = planner();
    const kick = testBlock("test.kick", { outputs: { go: { type: "event", schema: "matter.trigger@1" } } });
    const g = graph("planner", { n: { package: lib("number-input"), config: { initial: 3, max: 5 } }, k: { package: "test.kick@1.0.0" } }, ["k.go -> n.reset"]);
    const { session, stop } = start(world, g, { packages: new Map([...library, ["test.kick@1.0.0", kick]]), impls: [["builtin:test.kick", { viewOutputs: ["go"] }]] });
    await session.idle();
    expect(value(session.output("n", "value"))).toBe(3);
    await session.dispatch("n", "value", "9");
    expect([value(session.output("n", "value")), value(session.output("n", "valid"))]).toEqual([null, false]);
    expect(shown(session, "n")).toEqual({ raw: "9", error: "must be at most 5" });
    await session.dispatch("k", "go", {});
    await session.idle();
    expect([value(session.output("n", "value")), value(session.output("n", "valid"))]).toEqual([3, true]);
    stop();
  });
});

const formApp = () =>
  graph("planner", {
    f: { package: lib("form"), config: { collectionId: "homework", fields: ["title", "subject", "deadline"] } },
    add: { package: lib11("create-record"), config: { collectionId: "homework" } },
  }, ["f.submit -> add.submit"]);

describe("a form for creating", () => {
  it("names the broken field, writes nothing, and keeps what was typed", async () => {
    const { world } = planner();
    const { session, stop } = start(world, formApp(), { context: pins });
    await session.idle();
    await session.dispatch("f", "values", { subject: "History", deadline: "2027-13-01" });
    expect(shown(session, "f").errors).toEqual({ title: "is required", deadline: "must be a valid date" });
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: false, code: "INVALID" });
    // Refused by the form itself: the write block was never asked.
    expect(session.diagnostics().find((d) => d.instance === "add")!.lastRun).toBeNull();
    expect(shown(session, "f").draft).toEqual({ subject: "History", deadline: "2027-13-01" });
    stop();
  });

  it("creates the record with the schema's defaults, then clears for the next one", async () => {
    const { world } = planner();
    const { session, stop } = start(world, formApp(), { context: pins });
    await session.idle();
    await session.dispatch("f", "values", { title: "Map quiz", subject: "", deadline: "2027-03-01" });
    expect(value(session.output("f", "valid"))).toBe(true);
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: true });
    expect(world.records("planner", "homework").at(-1)!.values).toEqual({ title: "Map quiz", deadline: "2027-03-01", completed: false });
    expect(shown(session, "f")).toMatchObject({ draft: {}, dirty: false, result: { ok: true } });
    stop();
  });

  it("writes once when pressed twice, and keeps what's typed while it saves", async () => {
    const { world } = planner();
    const gate = deferred();
    const { session, stop } = start(world, formApp(), { context: pins, delay: (op) => (op === "create" ? gate.promise : Promise.resolve()) });
    await session.idle();
    await session.dispatch("f", "values", { title: "Map quiz", subject: "Geography" });
    const presses = [session.dispatch("f", "submit"), session.dispatch("f", "submit")];
    await session.dispatch("f", "values", { title: "Next one" });
    gate.release();
    const [first, second] = await Promise.all(presses);
    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual(first);
    expect(world.records("planner", "homework").map((r) => r.values.title)).toEqual(["Essay", "Lab report", "Map quiz"]);
    expect(shown(session, "f")).toMatchObject({ draft: { title: "Next one" }, dirty: true });
    stop();
  });

  it("doesn't write in a preview", async () => {
    const { world } = planner();
    const { session, stop } = start(world, formApp(), { context: pins, mode: "preview" });
    await session.idle();
    await session.dispatch("f", "values", { title: "Map quiz" });
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: false, code: "PREVIEW" });
    expect(world.records("planner", "homework")).toHaveLength(2);
    expect(shown(session, "f").draft).toEqual({ title: "Map quiz" });
    stop();
  });
});

const editApp = () =>
  graph("planner", {
    q: { package: lib("collection-query"), config: { collectionId: "homework" } },
    pick: { package: lib("record-selector") },
    f: { package: lib("form"), config: { collectionId: "homework", mode: "edit", fields: ["title", "subject"] } },
    save: { package: lib11("update-record"), config: { collectionId: "homework" } },
  }, ["q.records -> pick.records", "pick.selected -> f.record", "pick.selected -> save.record", "f.submit -> save.save"]);

describe("a form for editing", () => {
  it("saves over the version it started from", async () => {
    const { world, essay } = planner();
    const { session, stop } = start(world, editApp(), { context: pins });
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    await session.idle();
    expect(shown(session, "f").draft).toEqual({ title: "Essay", subject: "English" });
    await session.dispatch("f", "values", { subject: "" });
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: true, version: 2 });
    await session.idle();
    expect(world.records("planner", "homework").find((r) => r.id === essay)!.values).toEqual({ title: "Essay", subject: "", completed: false });
    stop();
  });

  it("refuses to overwrite a change someone made meanwhile, and keeps the person's edits", async () => {
    const { world, essay } = planner();
    const { session, stop } = start(world, editApp(), { context: pins });
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    await session.idle();
    await session.dispatch("f", "values", { title: "Essay draft 2" });
    world.personUpdate("planner", "homework", essay, { title: "Essay (final)", subject: "English", completed: true });
    await session.idle();
    expect(shown(session, "f")).toMatchObject({ stale: true, draft: { title: "Essay draft 2" } });
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: false, code: "VERSION_CONFLICT" });
    expect(world.records("planner", "homework").find((r) => r.id === essay)!.values).toMatchObject({ title: "Essay (final)", completed: true });
    expect(shown(session, "f").draft).toEqual({ title: "Essay draft 2", subject: "English" });
    stop();
  });

  it("doesn't put one record's answer on the next one picked", async () => {
    for (const lost of [false, true]) {
      const { world, essay, lab } = planner();
      const gate = deferred();
      const { session, stop } = start(world, editApp(), { context: pins, delay: (op) => (op === "update" ? gate.promise : Promise.resolve()) });
      await session.idle();
      await session.dispatch("pick", "selected", { id: essay });
      await session.idle();
      await session.dispatch("f", "values", { title: "Essay 2" });
      const saving = session.dispatch("f", "submit");
      if (lost) world.personUpdate("planner", "homework", essay, { title: "Theirs", completed: false });
      await session.dispatch("pick", "selected", { id: lab });
      await session.dispatch("f", "values", { title: "Lab 2" });
      gate.release();
      expect(await saving).toMatchObject({ ok: !lost });
      await session.idle();
      expect(shown(session, "f")).toMatchObject({ draft: { title: "Lab 2" }, dirty: true, stale: false });
      const { result } = shown(session, "f");
      if (lost) expect(result).toMatchObject({ ok: false, message: expect.stringContaining("open before wasn't saved") });
      else expect(result).toBeNull();
      // Still the version the lab report started from, so its own save goes through.
      expect(await session.dispatch("f", "submit")).toMatchObject({ ok: true });
      expect(world.records("planner", "homework").find((r) => r.id === lab)!.values.title).toBe("Lab 2");
      stop();
    }
  });

  it("still counts what's typed during a save as unsaved", async () => {
    const { world, essay } = planner();
    const gate = deferred();
    const { session, stop } = start(world, editApp(), { context: pins, delay: (op) => (op === "update" ? gate.promise : Promise.resolve()) });
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    await session.idle();
    await session.dispatch("f", "values", { title: "Essay 2" });
    const saving = session.dispatch("f", "submit");
    await session.dispatch("f", "values", { subject: "Latin" });
    gate.release();
    await saving;
    await session.idle();
    expect(shown(session, "f")).toMatchObject({ draft: { title: "Essay 2", subject: "Latin" }, dirty: true, stale: false });
    expect(await session.dispatch("f", "submit")).toMatchObject({ ok: true });
    expect(world.records("planner", "homework").find((r) => r.id === essay)!.values).toMatchObject({ title: "Essay 2", subject: "Latin" });
    stop();
  });

  it("can't be pointed at another record or another collection by what it sends", async () => {
    const { world, essay, lab } = planner();
    const g = editApp();
    const { session, stop } = start(world, g, { context: pins });
    await session.idle();
    await session.dispatch("pick", "selected", { id: essay });
    await session.idle();
    expect(await session.invoke("save", "save", { values: { title: "x" }, base: { id: lab, version: 1 } })).toMatchObject({ ok: false, code: "STALE_RECORD" });
    expect(world.records("planner", "homework").map((r) => r.values.title)).toEqual(["Essay", "Lab report"]);
    stop();
  });
});

describe("writes from connected values", () => {
  const app = () =>
    graph("planner", {
      t: { package: lib("text-input"), config: { required: true } },
      s: { package: lib("select"), config: { options: [{ value: "Maths" }, { value: "Art" }] } },
      vals: { package: lib("record-values"), config: { fields: { a: "title", b: "subject" } } },
      ok: { package: lib("checkbox") },
      go: { package: lib11("button") },
      add: { package: lib11("create-record"), config: { collectionId: "homework", values: { completed: false } } },
    }, ["t.value -> vals.a", "s.value -> vals.b", "vals.values -> add.values", "ok.value -> go.enabled", "go.press -> add.run"]);

  it("gather inputs into one record, and a switched-off button runs nothing", async () => {
    const { world } = planner();
    const { session, stop } = start(world, app(), { context: pins });
    await session.idle();
    await session.dispatch("t", "value", "Still life");
    await session.dispatch("s", "value", "Art");
    await session.idle();
    expect(value(session.output("vals", "values"))).toEqual({ title: "Still life", subject: "Art" });
    expect(await session.dispatch("go", "press")).toMatchObject({ ok: false, code: "DISABLED" });
    expect(world.records("planner", "homework")).toHaveLength(2);
    await session.dispatch("ok", "value", true);
    await session.idle();
    expect(await session.dispatch("go", "press")).toMatchObject({ ok: true });
    expect(world.records("planner", "homework").at(-1)!.values).toEqual({ title: "Still life", subject: "Art", completed: false });
    stop();
  });

  it("are checked against the schema before anything is written", async () => {
    const { world } = planner();
    const { session, stop } = start(world, app(), { context: pins });
    await session.idle();
    await session.dispatch("ok", "value", true);
    await session.idle();
    // Nothing typed: the input sends null for the title, which the schema won't take.
    expect(await session.dispatch("go", "press")).toMatchObject({ ok: false, code: "INVALID", message: expect.stringContaining("title must not be empty") });
    expect(world.calls.filter((c) => c.op === "collection.write")).toEqual([]);
    stop();
  });

  it("announce failure on its own event, and are never retried", async () => {
    const { world } = planner();
    const seen: unknown[] = [];
    const sink = testBlock("test.sink", { inputs: { r: { type: "event", schema: "matter.result@1" } } });
    const g = graph("planner", {
      go: { package: lib11("button") },
      add: { package: lib11("create-record"), config: { collectionId: "homework" } },
      bad: { package: "test.sink@1.0.0" },
    }, ["go.press -> add.run", "add.failed -> bad.r"]);
    const { session, stop } = start(world, g, { context: pins, packages: new Map([...library, ["test.sink@1.0.0", sink]]), impls: [["builtin:test.sink", { event: (_c, _p, payload) => void seen.push(payload) }]] });
    await session.idle();
    await session.dispatch("go", "press");
    await session.idle();
    expect(seen).toEqual([expect.objectContaining({ ok: false, code: "INVALID" })]);
    expect(seen).toHaveLength(1);
    expect(world.calls.filter((c) => c.op === "collection.write")).toEqual([]);
    stop();
  });
});
