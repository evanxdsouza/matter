// Phase 11 §15–17: a draft runs for real in a preview, but only under what the saved app may
// do; and panels that can be titled, sized, folded and shown on a condition.
import { describe, expect, it } from "vitest";
import { validateGraph } from "@matter/protocol";
import { applyPatch } from "../src/patch.js";
import { parseProposalInput } from "../src/propose.js";
import { createWorld } from "./fake-host.js";
import { approved, assignment, deferred, graph, lib, lib11, library, start, value } from "./kit.js";

const pin = "student.assignment@1.0.0";
const saved = () =>
  graph("planner", {
    q: { package: lib11("collection-query"), config: { collectionId: "homework" } },
    n: { package: lib("count") },
  }, ["q.records -> n.records"]);

describe("a preview session", () => {
  it("runs the draft on real records, shows what it can't read yet, and writes nothing", async () => {
    const world = createWorld([assignment]);
    world.createCollection("planner", "homework", pin, [{ title: "Essay" }, { title: "Quiz" }]);
    world.createCollection("planner", "other", pin, [{ title: "Hidden" }]);
    const head = saved();
    const draft = applyPatch(head, [
      { op: "addInstance", id: "more", package: lib11("collection-query"), config: { collectionId: "other" } },
      { op: "addInstance", id: "add", package: lib11("create-record"), config: { collectionId: "homework", values: { title: "x" } } },
    ]);
    if (!draft.ok) throw new Error("patch");
    // The host still holds only the saved revision's grants.
    const { session, stop } = start(world, draft.graph, { grants: approved(head), mode: "preview" });
    await session.idle();
    expect(value(session.output("n", "count"))).toBe(2);
    expect(session.output("more", "records")).toMatchObject({ status: "failed" });
    expect(session.diagnostics().find((d) => d.instance === "more")!.log.at(-1)).toMatchObject({ level: "denied", code: "GRANT_MISSING" });
    expect(await session.invoke("add", "run")).toMatchObject({ ok: false, code: "PREVIEW" });
    expect(world.records("planner", "homework")).toHaveLength(2);
    expect(world.calls.filter((c) => c.op === "collection.write")).toEqual([]);
    stop();
  });

  it("drops a reply that lands after a newer draft replaced it", async () => {
    const world = createWorld([assignment]);
    world.createCollection("planner", "homework", pin, [{ title: "Essay" }]);
    const gate = deferred();
    const old = start(world, saved(), { mode: "preview", delay: () => gate.promise });
    old.stop(); // the person changed the draft before the read came back
    gate.release();
    await old.session.idle();
    expect(old.session.output("q", "records")).toMatchObject({ status: "loading" });
    expect(old.session.lifecycle("q")).toBe("disposed");
  });
});

describe("panels", () => {
  const base = () =>
    graph("planner", { box: { package: lib("checkbox") }, msg: { package: lib("message") }, n: { package: lib("count") } }, [], undefined);
  const placed = () => {
    const r = applyPatch(base(), [{ op: "addPanel", instance: "msg", region: "main" }, { op: "addPanel", instance: "box", region: "left" }]);
    if (!r.ok) throw new Error("patch");
    return r.graph;
  };

  it("take a title, size, fold and condition, and give them back with null", () => {
    const r = applyPatch(placed(), [
      { op: "setPanel", instance: "msg", title: "Heads up", size: "large", collapsed: true, when: "box.value" },
      { op: "setLayout", sizes: { left: 200, bottom: 40 } },
    ]);
    expect(r.ok && r.graph.layout).toEqual({
      panels: [{ instance: "msg", region: "main", title: "Heads up", size: "large", collapsed: true, when: { instance: "box", port: "value" } }, { instance: "box", region: "left" }],
      sizes: { left: 200, bottom: 40 },
    });
    expect(r.ok && validateGraph(r.graph, library).diagnostics).toEqual([]);
    const back = r.ok && applyPatch(r.graph, [{ op: "setPanel", instance: "msg", title: null, size: null, collapsed: null, when: null }]);
    expect(back && back.ok && back.graph.layout.panels[0]).toEqual({ instance: "msg", region: "main" });
  });

  it("show only on a yes/no output, and lose the condition with its block", () => {
    const r = applyPatch(placed(), [{ op: "setPanel", instance: "msg", when: "n.count" }]);
    expect(r.ok && validateGraph(r.graph, library).diagnostics.map((d) => d.code)).toEqual(["LAYOUT_BAD_CONDITION"]);
    const gone = applyPatch(placed(), [{ op: "setPanel", instance: "msg", when: "box.value" }, { op: "removeInstance", id: "box" }]);
    expect(gone.ok && gone.graph.layout.panels).toEqual([{ instance: "msg", region: "main" }]);
  });

  it("can be changed by an assistant's proposal, in the same words", () => {
    const parsed = parseProposalInput({ reason: "fold it", ops: [{ op: "setPanel", instance: "msg", collapsed: true }, { op: "setLayout", sizes: { right: 300 } }] });
    expect(parsed.ok).toBe(true);
    expect(parseProposalInput({ reason: "bad", ops: [{ op: "setLayout", sizes: { right: 9000 } }] }).ok).toBe(false);
  });
});
