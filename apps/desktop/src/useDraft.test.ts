// The real hook over the real store. A draft lives outside the component, so drawing it again reads what it is now.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRevisionStore, type PatchOp, type Revision } from "@matter/runtime";

const mac = vi.hoisted(() => ({
  store: undefined as MemoryRevisionStore | undefined,
  before: Promise.resolve(),
  drafts: new Map<string, { baseId: string; steps: string }>(),
  full: false,
}));
vi.mock("./AppView", () => ({ useSession: () => null }));
vi.mock("./host", async (real) => ({
  ...(await real<typeof import("./host")>()),
  appDraftHost: {
    get: async (id: string) => mac.drafts.get(id) ?? null,
    save: async (id: string, baseId: string, steps: PatchOp[][]) => {
      if (mac.full) throw new Error("the disk is full");
      mac.drafts.set(id, { baseId, steps: JSON.stringify(steps) });
    },
    remove: async (id: string) => void mac.drafts.delete(id),
  },
  revisionStore: {
    head: (id: string) => mac.store!.head(id),
    get: (id: string) => mac.store!.get(id),
    grants: (id: string) => mac.store!.grants(id),
    commit: async (...args: Parameters<MemoryRevisionStore["commit"]>) => {
      await mac.before;
      return mac.store!.commit(...args);
    },
  },
}));
import { blankGraph, createAppFromGraph, newAppId } from "./apps";
import { packages } from "./builtins";
import { restoreRevision, saveDraft } from "./draft";
import { Behind } from "./settings";
import { useDraft, type DraftTools } from "./useDraft";

const open = (head: Revision) => {
  let tools: DraftTools | undefined;
  renderToStaticMarkup(createElement(() => ((tools = useDraft(head)), null)));
  return tools!;
};
const add = (id: string): PatchOp[] => [{ op: "addInstance", id, package: "matter.text-transform@1.0.0" }];
const blocks = ({ graph }: Pick<Revision, "graph">) => Object.keys(graph.instances).sort();

let first: Revision;
beforeEach(async () => {
  mac.store = new MemoryRevisionStore();
  mac.before = Promise.resolve();
  mac.drafts.clear();
  mac.full = false;
  const id = newAppId();
  await createAppFromGraph(mac.store, packages, blankGraph(id));
  first = (await mac.store.head(id))!;
});
const saved = async (head: Revision, ops: PatchOp[]) => {
  const r = await saveDraft(mac.store!, packages, head, ops, "elsewhere");
  if (!r.ok) throw new Error(r.error);
  return r.revision;
};

describe("saving while someone carries on", () => {
  it("keeps what was done during the save, on the version it made", async () => {
    let finish = () => {};
    mac.before = new Promise((done) => (finish = done));
    open(first).push(add("sent"));
    const saving = open(first).save();
    open(first).push(add("late"));
    finish();
    const second = (await saving)!;
    expect(blocks(second)).toEqual(["sent"]);
    expect(open(second)).toMatchObject({ count: 1, behind: false });
    expect(blocks(open(second))).toEqual(["late", "sent"]);
    expect(blocks((await open(second).save())!)).toEqual(["late", "sent"]);
  });

  it("leaves nothing unsaved when nothing else was done", async () => {
    open(first).push(add("sent"));
    const second = (await open(first).save())!;
    expect(open(second)).toMatchObject({ count: 0, canRedo: false, behind: false });
  });

  it("keeps everything when the save fails", async () => {
    open(first).push(add("mine"));
    await saved(first, add("theirs"));
    expect(await open(first).save()).toBeNull();
    expect(blocks(open(first))).toEqual(["mine"]);
  });
});

describe("a draft when the app moves on", () => {
  const restored = async () => {
    const second = await saved(first, add("old"));
    open(second).push(add("unsaved"));
    const r = await restoreRevision(mac.store!, packages, first.appId, first);
    if (!r.ok) throw new Error(r.error);
    return r.revision;
  };

  it("stays on the version it was made on, and can't be saved over a restored one", async () => {
    const third = await restored();
    const d = open(third);
    expect([d.behind, d.head.graph.revision, d.latest.graph.revision]).toEqual([true, 2, 3]);
    expect(blocks(d)).toEqual(["old", "unsaved"]);
    expect(renderToStaticMarkup(createElement(Behind, { draft: d }))).toContain("on version 2, and the app is now at version 3");
    expect(await d.save()).toBeNull();
    expect(blocks((await mac.store!.head(first.appId))!)).toEqual([]);
  });

  it("goes onto the new version only when asked", async () => {
    const third = await restored();
    open(third).moveUp();
    expect(open(third).behind).toBe(false);
    expect(blocks((await open(third).save())!)).toEqual(["unsaved"]);
  });

  it("can be thrown away, which leaves the restored version", async () => {
    const third = await restored();
    open(third).discard();
    expect(open(third)).toMatchObject({ count: 0, behind: false });
    expect(blocks(open(third))).toEqual([]);
  });

  it("follows the app when there's nothing in it", async () => {
    open(first);
    const second = await saved(first, add("old"));
    expect(open(second)).toMatchObject({ count: 0, behind: false });
    expect(blocks(open(second))).toEqual(["old"]);
  });
});

describe("when Matter quits", () => {
  const settle = () => new Promise((done) => setTimeout(done));
  /** Everything the page remembered is gone, and only what the host kept is left. */
  const restart = async () => {
    await settle();
    vi.resetModules();
    const fresh = await import("./useDraft");
    const draw = (head: Revision) => {
      let tools: DraftTools | undefined;
      renderToStaticMarkup(createElement(() => ((tools = fresh.useDraft(head, { lasting: true })), null)));
      return tools!;
    };
    return { trouble: await fresh.bringBack(first.appId), draw };
  };

  it("brings back every step, and each can still be undone", async () => {
    let { draw } = await restart();
    draw(first).push(add("one"));
    draw(first).push(add("two"));
    const again = await restart();
    draw = again.draw;
    expect(again.trouble).toBeNull();
    expect(draw(first)).toMatchObject({ count: 2, behind: false });
    draw(first).undo();
    expect(blocks(draw(first))).toEqual(["one"]);
    expect(blocks((await draw(first).save())!)).toEqual(["one"]);
  });

  it.each(["discard", "undo", "save"] as const)("brings back nothing after %s", async (way) => {
    const { draw } = await restart();
    draw(first).push(add("one"));
    await settle();
    expect(mac.drafts.size).toBe(1);
    await draw(first)[way]();
    const head = (await mac.store!.head(first.appId))!;
    expect((await restart()).draw(head)).toMatchObject({ count: 0, behind: false });
    expect(mac.drafts.size).toBe(0);
  });

  it("keeps what was done during a save, on the version it made", async () => {
    const { draw } = await restart();
    draw(first).push(add("sent"));
    const saving = draw(first).save();
    draw(first).push(add("late"));
    const second = (await saving)!;
    const d = (await restart()).draw(second);
    expect(d).toMatchObject({ count: 1, behind: false });
    expect(blocks(d)).toEqual(["late", "sent"]);
  });

  it("still knows which version a draft was made on", async () => {
    const { draw } = await restart();
    draw(first).push(add("mine"));
    const second = await saved(first, add("theirs"));
    const d = (await restart()).draw(second);
    expect(d.behind).toBe(true);
    expect(blocks(d)).toEqual(["mine"]);
  });

  it.each([
    ["isn't JSON", "[[{"],
    ["isn't steps", '{"done":1}'],
    ["has changes that aren't in steps", JSON.stringify(add("one"))],
    ["has a step that can't be done", '[[{"op":"removeInstance","id":"nobody"}]]'],
    ["has a step with parts missing", '[[{"op":"connect"}]]'],
  ])("opens the app, says so and leaves the draft alone when it %s", async (_what, steps) => {
    mac.drafts.set(first.appId, { baseId: first.id, steps });
    const { trouble, draw } = await restart();
    expect(trouble).toContain("can't be read");
    expect(draw(first)).toMatchObject({ count: 0, behind: false });
    await settle();
    expect(mac.drafts.get(first.appId)?.steps).toBe(steps);
  });

  it("says so when the version a draft was made on is gone", async () => {
    mac.drafts.set(first.appId, { baseId: "gone", steps: JSON.stringify([add("one")]) });
    expect((await restart()).trouble).toContain("can't be read");
  });

  it("never keeps a draft for an app that isn't made yet", async () => {
    open(first).push(add("one"));
    await settle();
    expect(mac.drafts.size).toBe(0);
  });

  it("carries on after a write fails, and the next one has everything", async () => {
    const { draw } = await restart();
    mac.full = true;
    draw(first).push(add("one"));
    await settle();
    mac.full = false;
    draw(first).push(add("two"));
    expect((await restart()).draw(first).count).toBe(2);
  });
});
