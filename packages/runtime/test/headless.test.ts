// Acceptance C: the whole functional path with no React, no Tauri and no desktop code. This file
// imports only the runtime, the protocol and an injected in-memory host.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createWorld } from "./fake-host.js";
import { assignment, graph, lib, start, titles, value } from "./kit.js";

describe("headless execution", () => {
  it("runs provider -> transform -> dependent transform -> subscriber, then an action, end to end", async () => {
    const world = createWorld([assignment]);
    world.createCollection("planner", "homework", "student.assignment@1.0.0", [
      { title: "Essay", deadline: "2027-01-20" },
      { title: "Lab report", deadline: "2027-01-10" },
      { title: "Reading", deadline: "2027-01-15", completed: true },
    ]);
    const g = graph("planner", {
      q: { package: lib("collection-query"), config: { collectionId: "homework" } },
      open: { package: lib("filter"), config: { field: "completed", op: "eq", value: false } },
      soon: { package: lib("sort"), config: { field: "deadline" } },
      n: { package: lib("count") },
      pick: { package: lib("record-selector") },
      finish: { package: lib("update-record"), config: { collectionId: "homework", set: { completed: true } } },
    }, ["q.records -> open.records", "open.records -> soon.records", "soon.records -> n.records", "soon.records -> pick.records", "pick.selected -> finish.record"]);

    const { session, stop } = start(world, g);
    const seen: unknown[] = [];
    session.on("n", "count", (s) => seen.push(value(s as { status: string })));
    await session.idle();

    expect(titles(session.output("soon", "records"))).toEqual(["Lab report", "Essay"]);
    expect(value(session.output("n", "count"))).toBe(2);

    const lab = world.records("planner", "homework").find((r) => r.values.title === "Lab report")!;
    await session.dispatch("pick", "selected", { id: lab.id });
    const result = await session.invoke("finish", "run");
    expect(result).toMatchObject({ ok: true, recordId: lab.id });
    await session.idle();

    expect(world.records("planner", "homework").find((r) => r.id === lab.id)?.values.completed).toBe(true);
    expect(titles(session.output("soon", "records"))).toEqual(["Essay"]);
    expect(value(session.output("n", "count"))).toBe(1);
    // The record left the list, so the selection is now an explicit nothing, not a stale record.
    expect(value(session.output("pick", "selected"))).toBeNull();
    expect(seen.at(-1)).toBe(1);
    stop();
  });

  it("doesn't depend on React, Tauri or the desktop app", () => {
    const sources = ["session.ts", "library.ts", "access.ts"].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"));
    for (const src of [...sources, readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("import")).join("\n")]) {
      expect(src).not.toMatch(/from ["'](react|@tauri-apps|.*apps\/desktop)/);
    }
  });
});
