// What someone does in Edit, from an empty app to a saved one, over the real draft, patch and revision code.
import { describe, expect, it } from "vitest";
import type { Graph, Manifest } from "@matter/protocol";
import { MAX_OPS, MemoryRevisionStore, type PatchOp, type Revision } from "@matter/runtime";
import { createWorld } from "../../../packages/runtime/test/fake-host.js";
import { approved, start, value } from "../../../packages/runtime/test/kit.js";
import { blankGraph, createAppFromGraph, graphFromTemplate, openApp } from "./apps";
import { packages as builtIn } from "./builtins";
import { addOps, copyOps, placeOps } from "./connect";
import { draftOf, prepareProposal, NO_STEPS, restoreRevision, saveDraft, stepBack, stepForward, stepOn, type Steps } from "./draft";
import { shelf } from "./install";
import { removeOps } from "./simple";
import { templates } from "./templates";

const packages = new Map<string, Manifest>([...builtIn, ...shelf]);
const block = (name: string) => packages.get(`matter.${name}@1.0.0`)!;

const made = async (graph: Graph) => {
  const store = new MemoryRevisionStore();
  await createAppFromGraph(store, packages, graph);
  return { store, head: (await store.head(graph.appId))! };
};
/** One person at the editor: each `does` is one thing they did. */
const editor = (head: Revision) => {
  let steps: Steps = NO_STEPS;
  const graph = () => draftOf(head.graph, steps.done.flat(), packages).graph;
  return {
    graph,
    ops: () => steps.done.flat(),
    does: (what: (g: Graph) => PatchOp[]) => void (steps = stepOn(steps, what(graph()))!),
    undo: () => void (steps = stepBack(steps)),
    redo: () => void (steps = stepForward(steps)),
  };
};
const add = (name: string, near?: string) => (g: Graph) => addOps(g, packages, block(name), { region: "main", ...(near ? { near } : {}) }).ops;
const ids = (g: Graph) => Object.keys(g.instances).sort();

describe("editing an app", () => {
  it("adds, sets, copies, moves and removes, then saves one revision that opens again", async () => {
    const { store, head } = await made(blankGraph("a"));
    const e = editor(head);
    e.does(add("text-editor"));
    e.does(add("text-stats", "textEditor"));
    e.does((g) => copyOps(g, packages, "textStats").ops);
    e.does((g) => [{ op: "setConfig", id: "textEditor", config: { ...g.instances.textEditor!.config, initial: "one two three" } }]);
    e.does((g) => placeOps(g, "textStats", "right"));
    const copy = ids(e.graph()).find((id) => id !== "textStats" && id !== "textEditor")!;
    e.does((g) => removeOps(g, copy));

    const saved = await saveDraft(store, packages, head, e.ops(), "changed things");
    expect(saved).toMatchObject({ ok: true });
    const again = await openApp(store, packages, "a");
    if (!again.ok) throw new Error(again.error);
    expect(again.revision.graph.revision).toBe(2);
    expect(ids(again.revision.graph)).toEqual(["textEditor", "textStats"]);
    expect(again.revision.graph.layout.panels.find((p) => p.instance === "textStats")!.region).toBe("right");
    const { session, stop } = start(createWorld([]), again.revision.graph, { packages });
    await session.idle();
    expect(value(session.output("textStats", "words"))).toBe(3);
    stop();
  });

  it("leaves the running app alone until it's saved, and for good if it's thrown away", async () => {
    const { store, head } = await made(graphFromTemplate(templates.find((t) => t.id === "handy-sums")!, "a"));
    const before = structuredClone(head);
    const e = editor(head);
    for (const id of ids(head.graph)) e.does((g) => removeOps(g, id));
    expect(ids(e.graph())).toEqual([]);
    await prepareProposal(store, packages, head, e.ops(), "a look at what it would allow");
    expect(head).toEqual(before);
    expect(await store.head("a")).toEqual(before);
  });

  it("goes back a step at a time and forward again, until something new is done", async () => {
    const { head } = await made(blankGraph("a"));
    const e = editor(head);
    e.undo();
    e.redo();
    expect(ids(e.graph())).toEqual([]);
    e.does(add("text-editor"));
    e.does(add("text-stats", "textEditor"));
    const full = e.graph();
    e.undo();
    expect(ids(e.graph())).toEqual(["textEditor"]);
    e.redo();
    expect(e.graph()).toEqual(full);
    e.undo();
    e.does(add("calculate"));
    e.redo(); // nothing left to bring back
    expect(ids(e.graph())).toEqual(["calculate", "textEditor"]);
  });

  it("holds as many changes as one save can, and no more", () => {
    const op: PatchOp = { op: "disconnect", id: "a.x-b.y" };
    const full = stepOn(NO_STEPS, Array<PatchOp>(MAX_OPS).fill(op))!;
    expect(full.done.flat()).toHaveLength(MAX_OPS);
    expect(stepOn(full, [op])).toBeNull();
  });

  it("won't save a broken draft, or one started from an app that has since moved on", async () => {
    const { store, head } = await made(blankGraph("a"));
    const broken = await saveDraft(store, packages, head, [{ op: "connect", from: "ghost.text", to: "nobody.text" }], "no");
    expect(broken.ok).toBe(false);
    const e = editor(head);
    e.does(add("text-editor"));
    expect(await saveDraft(store, packages, head, e.ops(), "first")).toMatchObject({ ok: true });
    expect((await saveDraft(store, packages, head, e.ops(), "second")).ok).toBe(false);
    expect((await store.head("a"))!.graph.revision).toBe(2);
  });

  it("names access a new block brings before it's saved, and grants nothing by adding it", async () => {
    const { store, head } = await made(blankGraph("a"));
    const e = editor(head);
    e.does(add("file-picker"));
    const { preview } = await prepareProposal(store, packages, head, e.ops(), "look");
    expect(preview.newAccess.length).toBeGreaterThan(0);
    expect((await store.head("a"))!.graph.instances).toEqual({});
  });

  it("brings back an earlier version as a new one, with the history whole", async () => {
    const { store, head } = await made(blankGraph("a"));
    const e = editor(head);
    e.does(add("text-editor"));
    await saveDraft(store, packages, head, e.ops(), "added");
    expect(await restoreRevision(store, packages, "a", head)).toMatchObject({ ok: true });
    const now = (await store.head("a"))!;
    expect(now.graph.revision).toBe(3);
    expect(now.graph.instances).toEqual({});
  });
});

describe("the preview", () => {
  // Live too, or this would pass with a button that isn't wired to anything.
  it.each([["preview", []], ["live", ["ai.generate"]]] as const)("run %s, pressing Ask reaches %j", async (mode, reached) => {
    const g = graphFromTemplate(templates.find((t) => t.id === "extraction-workbench")!, "a");
    const called: string[] = [];
    const { session, stop } = start(createWorld([]), g, { packages, grants: approved(g, packages), mode, outside: (c) => void called.push(c.operation) });
    await session.idle();
    await session.invoke("ask/ask", "ask");
    await session.idle();
    expect([...new Set(called)]).toEqual(reached);
    stop();
  });
});
