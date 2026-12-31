import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { validateGraph } from "@matter/protocol";
import { MemoryRevisionStore, type Revision, type RevisionStore } from "@matter/runtime";
import { blankGraph, createAppFromGraph, grantsFor, graphFromTemplate, openApp, startApp, type AppSummary, type Template } from "./apps";
import { packages } from "./builtins";
import { approve, prepareProposal } from "./draft";
import research from "./templates/research.json";

const template = research as Template;
const summary = (id: string): AppSummary => ({ id, name: id, headRevisionId: null, revision: 1, updatedAt: null });

// Wraps a store and remembers every graph committed through it.
const recording = () => {
  const inner = new MemoryRevisionStore();
  const committed: Revision[] = [];
  const store: RevisionStore = {
    head: (a) => inner.head(a),
    get: (id) => inner.get(id),
    grants: (a) => inner.grants(a),
    commit: async (rev, expected, grants) => {
      await inner.commit(rev, expected, grants);
      committed.push(rev);
    },
  };
  return { store, committed };
};

describe("booting without the research kit", () => {
  it("opens a blank app and never instantiates a template", async () => {
    const { store, committed } = recording();
    const id = await createAppFromGraph(store, packages, blankGraph("app-blank"));

    expect(startApp([summary(id)], null)).toBe(id);
    const opened = await openApp(store, packages, id);
    expect(opened.ok && opened.revision.graph.instances).toEqual({});
    expect(await store.grants(id)).toEqual(new Set());

    const everyPackage = committed.flatMap((r) => Object.values(r.graph.instances).map((i) => i.package));
    expect(everyPackage).toEqual([]);
  });

  it("chooses the last opened app, else the only app, else the library", () => {
    const apps = [summary("a"), summary("b")];
    expect(startApp(apps, "b")).toBe("b");
    expect(startApp(apps, "gone")).toBeNull();
    expect(startApp([], null)).toBeNull();
  });
});

describe("independent apps", () => {
  it("a blank app and a template app each keep and reopen their own graph", async () => {
    const store = new MemoryRevisionStore();
    const blank = await createAppFromGraph(store, packages, blankGraph("app-one"));
    const fromTemplate = await createAppFromGraph(store, packages, graphFromTemplate(template, "app-two"));

    // Change the blank one; the template app must not move.
    const head = (await store.head(blank))!;
    const add = [{ op: "addInstance" as const, id: "todo", package: "matter.tasks@1.0.0", config: { collectionId: "tasks" } }];
    const { proposal, preview } = await prepareProposal(store, packages, head, add, "add tasks");
    expect((await approve(store, packages, proposal, preview)).ok).toBe(true);

    const one = await openApp(store, packages, blank);
    const two = await openApp(store, packages, fromTemplate);
    expect(one.ok && Object.keys(one.revision.graph.instances)).toEqual(["todo"]);
    expect(one.ok && one.revision.graph.revision).toBe(2);
    expect(two.ok && Object.keys(two.revision.graph.instances).sort()).toEqual(["notes", "reader", "sources", "tasks"]);
    expect(two.ok && two.revision.graph.revision).toBe(1);
  });

  it("refuses to open an app that doesn't exist", async () => {
    expect(await openApp(new MemoryRevisionStore(), packages, "nope")).toEqual({ ok: false, error: "there's no app nope" });
  });
});

describe("the research template", () => {
  it("is data with no identity of its own, and validates once given one", () => {
    expect("appId" in template.graph).toBe(false);
    const g = graphFromTemplate(template, "app-r");
    expect(validateGraph(g, packages).diagnostics).toEqual([]);
    expect(grantsFor(g, packages)).toContain("sources:asset.import");
  });

  it("gives every instance a fresh copy, so editing one app can't touch the template", () => {
    const g = graphFromTemplate(template, "app-r");
    g.instances.notes!.config!.collectionId = "changed";
    expect(template.graph.instances.notes!.config!.collectionId).toBe("notes");
  });
});

describe("kits depend on Matter, never the reverse", () => {
  const root = join(__dirname, "..", "..", "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  const src = join(root, "apps/desktop/src");
  // The composition root and the test fixtures may name templates; nothing else may.
  const allowed = (f: string) => f.startsWith(join(src, "templates")) || /\.test\.ts$/.test(f) || ["main.tsx", "testing.ts"].includes(relative(src, f));

  it("no shell or core file imports a template", () => {
    const offenders = files(src).filter((f) => !allowed(f) && /from ["'][^"']*templates/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });

  it("protocol, runtime and the shell never mention the research app", () => {
    const core = [...files(join(root, "packages/protocol/src")), ...files(join(root, "packages/runtime/src")), ...files(src).filter((f) => !allowed(f))];
    const offenders = core.filter((f) => /research/i.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });
});
