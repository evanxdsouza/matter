// Phase 11 §12–13: fixed logic over plain values, and a table that edits only the row it shows.
import { describe, expect, it } from "vitest";
import { createWorld } from "./fake-host.js";
import { assignment, graph, lib, lib11, start, value } from "./kit.js";

const pin = "student.assignment@1.0.0";
const world3 = () => {
  const world = createWorld([assignment]);
  const ids = world.createCollection("planner", "homework", pin, [
    { title: "Essay", subject: "English" },
    { title: "Lab report", subject: "Chemistry", completed: true },
    { title: "Map quiz", subject: "Geography" },
  ]);
  return { world, ids };
};
const c = (v: unknown) => ({ package: lib("constant"), config: { value: v } });
const box = () => ({ package: lib("checkbox") });

describe("logic blocks", () => {
  it("compare, combine and choose", async () => {
    const { world } = world3();
    const g = graph("planner", {
      n: c(7), cmp: { package: lib("compare"), config: { op: "gt", value: 5 } },
      x: box(), y: box(), all: { package: lib("all-of") }, any: { package: lib("any-of") }, neg: { package: lib("not") },
      pick: { package: lib("condition"), config: { thenValue: "both", otherwiseValue: "not both" } },
      blank: c(""), word: c("  Hello "), first: { package: lib("coalesce"), config: { fallback: "none" } },
      shout: { package: lib("text-transform"), config: { op: "uppercase" } }, tidy: { package: lib("text-transform") },
    }, ["n.value -> cmp.a", "x.value -> all.a", "y.value -> all.b", "x.value -> any.a", "y.value -> any.b", "all.result -> neg.a",
        "all.result -> pick.when", "blank.value -> first.a", "word.value -> first.b", "first.value -> shout.text", "word.value -> tidy.text"]);
    const { session, stop } = start(world, g);
    await session.idle();
    const out = (id: string, port = "result") => value(session.output(id, port));
    expect([out("cmp"), out("all"), out("any"), out("neg"), out("pick", "value")]).toEqual([true, false, false, true, "not both"]);
    await session.dispatch("x", "value", true);
    await session.idle();
    expect([out("all"), out("any")]).toEqual([false, true]);
    await session.dispatch("y", "value", true);
    await session.idle();
    expect([out("all"), out("neg"), out("pick", "value")]).toEqual([true, false, "both"]);
    expect([out("first", "value"), out("shout", "value"), out("tidy", "value")]).toEqual(["  Hello ", "  HELLO ", "Hello"]);
    stop();
  });

  it.each([
    ["trim", "Hello"], ["lowercase", "  hello "], ["uppercase", "  HELLO "], ["prefix", "+   Hello "], ["suffix", "  Hello + "], ["join", "  Hello + 7"],
  ])("changes text by %s", async (op, expected) => {
    const { world } = world3();
    const g = graph("planner", { word: c("  Hello "), n: c(7), change: { package: lib("text-transform"), config: { op, text: "+ " } } }, ["word.value -> change.text", "n.value -> change.other"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(value(session.output("change", "value"))).toBe(expected);
    stop();
  });

  it("joins to nothing without leaving the separator behind", async () => {
    const { world } = world3();
    const g = graph("planner", { word: c("Hello"), change: { package: lib("text-transform"), config: { op: "join", text: ", " } } }, ["word.value -> change.text"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(value(session.output("change", "value"))).toBe("Hello");
    stop();
  });

  it("an All Of with nothing connected is no answer, which keeps a button off", async () => {
    const { world } = world3();
    const g = graph("planner", { all: { package: lib("all-of") }, go: { package: lib11("button") }, add: { package: lib11("create-record"), config: { collectionId: "homework", values: { title: "x" } } } },
      ["all.result -> go.enabled", "go.press -> add.run"]);
    const { session, stop } = start(world, g);
    await session.idle();
    expect(value(session.output("all", "result"))).toBeNull();
    expect(await session.dispatch("go", "press")).toMatchObject({ code: "DISABLED" });
    stop();
  });

  it("look up a record and read one field, refusing to guess from a page", async () => {
    const { world } = world3();
    const g = (pageSize: number) => graph("planner", {
      q: { package: lib11("collection-query"), config: { collectionId: "homework", pageSize, sort: [{ field: "title" }] } },
      key: c("Map quiz"), find: { package: lib("collection-lookup"), config: { field: "title" } },
      subject: { package: lib("record-field"), config: { field: "subject" } },
    }, ["q.records -> find.records", "key.value -> find.key", "find.record -> subject.record"]);
    const all = start(world, g(100));
    await all.session.idle();
    expect(value(all.session.output("subject", "value"))).toBe("Geography");
    all.stop();
    // Map quiz sorts last, off a page of two: the lookup says it can't tell rather than "no record".
    const paged = start(world, g(2));
    await paged.session.idle();
    expect(paged.session.output("find", "record")).toMatchObject({ status: "failed", error: expect.stringContaining("only the 2 of 3 records") });
    paged.stop();
  });
});

describe("an editable table", () => {
  it("saves the picked row through Update Record, and nothing else", async () => {
    const { world, ids } = world3();
    const g = graph("planner", {
      q: { package: lib11("collection-query"), config: { collectionId: "homework" } },
      t: { package: lib11("table"), config: { editable: true } },
      save: { package: lib11("update-record"), config: { collectionId: "homework" } },
    }, ["q.records -> t.records", "t.current -> save.record", "t.edit -> save.save"]);
    const { session, stop } = start(world, g);
    await session.idle();
    const [essay, lab] = ids as [string, string];
    await session.dispatch("t", "current", { id: essay });
    await session.idle();
    expect(await session.dispatch("t", "edit", { values: { title: "Lab" }, base: { id: lab, version: 1 } })).toMatchObject({ code: "STALE_RECORD" });
    expect(await session.dispatch("t", "edit", { values: { title: "Lab" } })).toMatchObject({ code: "NO_BASE" });
    expect(await session.dispatch("t", "edit", { values: { subject: "Literature" }, base: { id: essay, version: 1 } })).toMatchObject({ ok: true, version: 2 });
    expect(world.records("planner", "homework").map((r) => r.values.subject)).toEqual(["Literature", "Chemistry", "Geography"]);
    stop();
  });
});
