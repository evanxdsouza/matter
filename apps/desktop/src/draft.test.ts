import { describe, expect, it } from "vitest";
import { MemoryRevisionStore, createApp } from "@matter/runtime";
import { autoLayout, defaultConfig, draftOf, freshId, restoreRevision, saveDraft, upgradeOps, upgradesFor } from "./draft";
import { packages } from "./builtins";
import { researchGrants, researchKit } from "./testing";

const setup = async () => {
  const store = new MemoryRevisionStore();
  const made = await createApp(store, packages, researchKit(), researchGrants);
  if (!made.ok) throw new Error("kit should create");
  return { store, head: made.revision };
};

describe("draftOf", () => {
  it("flags an incompatible edge before anything is saved", () => {
    const d = draftOf(researchKit(), [{ op: "connect", from: "sources.file", to: "notes.passage" }], packages);
    expect(d.diagnostics.map((x) => x.code)).toContain("PORT_SCHEMA_MISMATCH");
    expect([...d.badEdges]).toEqual([3]);
  });

  it("keeps the head when an op can't apply", () => {
    const d = draftOf(researchKit(), [{ op: "removeInstance", id: "ghost" }], packages);
    expect(d.graph.instances.sources).toBeDefined();
    expect(d.diagnostics[0]?.code).toBe("INVALID_PATCH");
  });
});

describe("upgrading a block", () => {
  it("moves to the newer contract and keeps id, settings, panel and links", () => {
    const old = researchKit();
    old.instances.notes!.package = "matter.notes@1.0.0";
    // Phase 11 added notes@1.2.0 (its output follows the selected source), so both older versions can move.
    expect(upgradesFor("matter.notes@1.0.0", packages)).toEqual(["1.2.0", "1.1.0"]); // newest first
    expect(upgradesFor("matter.notes@1.1.0", packages)).toEqual(["1.2.0"]);
    expect(upgradesFor("matter.notes@1.2.0", packages)).toEqual([]);
    const d = draftOf(old, upgradeOps(old, "notes", "1.2.0"), packages);
    expect(d.diagnostics.filter((x) => x.severity === "error")).toEqual([]);
    const kit = researchKit();
    expect(d.graph.instances.notes).toEqual(kit.instances.notes);
    expect(new Set(d.graph.edges.map((e) => e.id))).toEqual(new Set(kit.edges.map((e) => e.id)));
    expect(d.graph.layout.panels.find((p) => p.instance === "notes")).toEqual(kit.layout.panels.find((p) => p.instance === "notes"));
  });
});

describe("saveDraft", () => {
  it("asks for exactly the new block's grants and commits as the user", async () => {
    const { store, head } = await setup();
    const asked: string[][] = [];
    const commit = store.commit.bind(store);
    store.commit = async (rev, expected, grants) => {
      asked.push([...grants].filter((g) => !researchGrants.includes(g)));
      return commit(rev, expected, grants);
    };
    const ops = [
      { op: "addInstance" as const, id: "notes2", package: "matter.notes@1.0.0", config: defaultConfig(packages.get("matter.notes@1.0.0")) },
      { op: "addPanel" as const, instance: "notes2", region: "right" as const },
    ];
    const r = await saveDraft(store, packages, head, ops, "second notes");
    expect(r.ok && r.revision.author).toBe("user");
    expect(asked).toEqual([["notes2:collection.read", "notes2:collection.write"]]);
  });

  it("refuses a draft with a bad edge and changes nothing", async () => {
    const { store, head } = await setup();
    const r = await saveDraft(store, packages, head, [{ op: "connect", from: "sources.file", to: "notes.passage" }], "oops");
    expect(r.ok).toBe(false);
    expect((await store.head("research"))?.id).toBe(head.id);
  });

  it("loses cleanly to a newer head", async () => {
    const { store, head } = await setup();
    await saveDraft(store, packages, head, [{ op: "removePanel", instance: "tasks" }], "a");
    const r = await saveDraft(store, packages, head, [{ op: "removePanel", instance: "notes" }], "b");
    expect(r.ok).toBe(false);
  });
});

describe("restoreRevision", () => {
  it("brings back a removed block and re-asks for its grants", async () => {
    const { store, head } = await setup();
    const cut = await saveDraft(store, packages, head, [{ op: "removeInstance", id: "tasks" }], "cut");
    expect(cut.ok).toBe(true);
    expect([...(await store.grants("research"))].some((g) => g.startsWith("tasks:"))).toBe(false);
    const back = await restoreRevision(store, packages, "research", head);
    expect(back.ok && back.revision.graph.instances.tasks).toBeTruthy();
    expect(back.ok && back.revision.graph.revision).toBe(3);
    expect([...(await store.grants("research"))].filter((g) => g.startsWith("tasks:"))).toHaveLength(2);
  });
});

describe("helpers", () => {
  it("lays out data flowing left to right", () => {
    const pos = autoLayout(researchKit());
    expect(pos.get("sources")!.x).toBeLessThan(pos.get("reader")!.x);
    expect(pos.get("reader")!.x).toBeLessThan(pos.get("notes")!.x);
  });

  it("a link back to the start doesn't fling the blocks apart", () => {
    const g = researchKit();
    const straight = autoLayout(g);
    g.edges.push({ id: "again", from: { instance: "notes", port: "notes" }, to: { instance: "sources", port: "reset" } });
    expect(autoLayout(g)).toEqual(straight);
  });

  it("picks an unused id", () => {
    expect(freshId(researchKit(), "notes")).toBe("notes2");
    expect(freshId(researchKit(), "citations")).toBe("citations");
  });
});
