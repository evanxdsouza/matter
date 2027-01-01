import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { digest, expandGraph, packageRef, validateGraph, validatePackage, type Graph, type Manifest } from "@matter/protocol";
import { loadComponent } from "../../../scripts/component-dir.js";
import { makeBundle, readBundle } from "../src/bundle.js";
import { createApp, commitProposal, previewProposal, rollback } from "../src/commit.js";
import { buildComponent, findComponent, replaceWith } from "../src/extract.js";
import { libraryImplementations } from "../src/library.js";
import { applyPatch } from "../src/patch.js";
import { MemoryRevisionStore } from "../src/store.js";
import { runComponentTests } from "../src/testing.js";
import { approved, graph, lib, library, sandbox, start } from "./kit.js";
import { createWorld } from "./fake-host.js";

const dir = new URL("../../../examples/components/", import.meta.url).pathname;
const examples = new Map(readdirSync(dir).map((name) => loadComponent(`${dir}${name}`)).map((m) => [packageRef(m), m] as const));
const all = new Map([...library, ...examples]);
const builtIn = (ref: string) => library.has(ref);
const kit = { packages: all, implementations: libraryImplementations, sandbox };
const codes = (ds: { code: string }[]) => ds.map((d) => d.code);
const ready = (value: unknown) => ({ status: "ready", value });

describe("the example components", () => {
  it.each([...examples.keys()])("%s is valid and passes its own tests", async (ref) => {
    const m = examples.get(ref)!;
    expect(validatePackage(m, all)).toEqual([]);
    expect(m.tests!.length).toBeGreaterThan(0);
    for (const r of await runComponentTests(m, kit)) expect(r).toEqual({ name: r.name, ok: true, problems: [] });
  });
});

describe("a component's own tests", () => {
  const m = examples.get("examples.text-transform@1.0.0")!;
  const one = async (test: NonNullable<Manifest["tests"]>[number], of = m) => (await runComponentTests({ ...of, tests: [test] }, kit))[0]!;

  it("fail when the answer is wrong, the error is missing, or an event didn't happen", async () => {
    expect((await one({ name: "x", inputs: { text: "a" }, expect: { outputs: { text: "b" } } })).problems[0]).toContain('"a", not "b"');
    expect((await one({ name: "x", expect: { error: "boom" } })).ok).toBe(false);
    expect((await one({ name: "x", inputs: { nope: 1 }, expect: {} })).ok).toBe(false);
    expect((await one({ name: "x", config: { way: "sideways" }, expect: {} })).ok).toBe(false);
  });

  it("get no answer they didn't record", async () => {
    const feed = examples.get("examples.feed-source@1.0.0")!;
    expect((await one({ name: "x", config: { url: "https://example.com" }, expect: {} }, feed)).problems[0]).toContain("nothing is recorded for net.fetch");
  });
});

describe("bundles", () => {
  const ref = "examples.feed-source@1.0.0";

  it("carry a component with what it needs, and read back in order", async () => {
    const b = await makeBundle(ref, all, builtIn);
    expect(b.packages.map((p) => packageRef(p.manifest))).toEqual(["examples.feed-parser@1.0.0", ref]);
    const back = await readBundle(JSON.parse(JSON.stringify({ ...b, packages: [...b.packages].reverse() })), library);
    expect(back.ok && back.packages.map((p) => packageRef(p.manifest))).toEqual(["examples.feed-parser@1.0.0", ref]);
  });

  it("refuse anything changed, missing, twisted or clashing", async () => {
    const b = await makeBundle(ref, all, builtIn);
    const read = async (doc: unknown, installed = library) => { const r = await readBundle(doc, installed); return r.ok ? [] : codes(r.diagnostics); };
    const edited = structuredClone(b);
    (edited.packages[0]!.manifest.entry as { source: string }).source += "\n// hello";
    expect(await read(edited)).toEqual(["INTEGRITY"]);
    expect(await read({ ...b, packages: b.packages.slice(1) })).toEqual(["DEPENDENCY_MISSING"]);
    const other = { ...b.packages[0]!.manifest, description: "different" };
    const twin = { digest: await digest(other), manifest: other };
    expect(await read({ ...b, packages: [...b.packages, twin] })).toEqual(["VERSION_CONFLICT"]);
    expect(await read(b, new Map([...library, [packageRef(other), other]]))).toEqual(["VERSION_CONFLICT"]);
    expect(await read({ ...b, extra: 1 })).toEqual(["BUNDLE_INVALID"]);
    expect(await read("nope")).toEqual(["BUNDLE_INVALID"]);
    const wrap = (id: string, inner: string): Manifest => ({ ...examples.get(ref)!, id, capabilities: [], ui: undefined, tests: [], ports: {}, configSchema: { type: "object" }, dependencies: { [inner]: "1.0.0" }, entry: { type: "composite", graph: { instances: { x: { package: `${inner}@1.0.0` } }, edges: [], expose: {} } } });
    const loop = [JSON.parse(JSON.stringify(wrap("a.a", "b.b"))), JSON.parse(JSON.stringify(wrap("b.b", "a.a")))] as Manifest[];
    expect(await read({ format: "matter/bundle/v1", packages: await Promise.all(loop.map(async (manifest) => ({ digest: await digest(manifest), manifest }))) })).toEqual(["COMPONENT_CYCLE"]);
    expect(await read({ format: "matter/bundle/v1", packages: [{ digest: "sha256:" + "0".repeat(64), manifest: { pad: "x".repeat(4_000_001) } }] })).toEqual(["BUNDLE_TOO_LARGE"]);
  });

  it("still read the old one-package file", async () => {
    const m = { ...examples.get("examples.data-parser@1.0.0")! };
    expect((await readBundle({ digest: await digest(m), manifest: m }, library)).ok).toBe(true);
  });
});

describe("making a component out of part of an app", () => {
  // A document workspace: pick → read → change → view and save. The middle two are worth reusing.
  const app: Graph = {
    ...graph("docs", {
      pick: { package: lib("file-picker") }, read: { package: lib("document-text") },
      change: { package: "examples.text-transform@1.0.0", config: { way: "UPPER CASE" } },
      view: { package: lib("text-view") }, save: { package: lib("save-file") },
    }, ["pick.file -> read.file", "read.text -> change.text", "change.text -> view.text", "change.text -> save.text"]),
    layout: { panels: [{ instance: "pick", region: "left" }, { instance: "change", region: "left" }, { instance: "save", region: "left" }, { instance: "view", region: "main" }] },
  };
  const file = { assetId: "res:1", mime: "text/plain", name: "a.txt" };
  const outside = (c: { operation: string }) => (c.operation === "file.pick" ? file : c.operation === "document.extract" ? { text: "hello", info: { pages: 1 } } : { name: "x" });
  const naming = { id: "local.reader", version: "1.0.0", title: "Reader", outputs: { text: "result" }, settings: { way: "way" } };
  const x = findComponent(app, all, ["read", "change"]);
  const made = buildComponent(app, all, x, naming);
  const ops = replaceWith(app, x, made, naming, "reader");
  const after = applyPatch(app, ops);
  const packages = new Map([...all, [packageRef(made), made] as const]);

  it("finds the edge of the selection", () => {
    expect(x.problems).toEqual([]);
    expect(x.inputs.map((o) => [o.name, o.port.schema])).toEqual([["file", "matter.fileRef@1"]]);
    expect(x.outputs.map((o) => [o.name, o.outside.length])).toEqual([["text", 2]]);
    expect(validatePackage(made, all)).toEqual([]);
    expect(made.capabilities).toEqual(["asset.read"]);
  });

  it("does the same thing afterwards", async () => {
    if (!after.ok) throw new Error(after.diagnostics[0]!.message);
    expect(after.graph.layout.panels.map((p) => p.instance)).toEqual(["pick", "reader", "save", "view"]);
    const see = async (g: Graph) => {
      const { session } = start(createWorld([]), g, { packages, outside });
      await session.send("pick", "pick");
      await session.idle();
      return [session.input("view", "text"), session.input("save", "text")];
    };
    expect(await see(after.graph)).toEqual([ready("HELLO"), ready("HELLO")]);
    expect(await see(after.graph)).toEqual(await see(app));
  });

  it("works in an unrelated app after a trip through a file, with its own settings and state", async () => {
    const there = new Map(library);
    const back = await readBundle(JSON.parse(JSON.stringify(await makeBundle("local.reader@1.0.0", packages, builtIn))), there);
    if (!back.ok) throw new Error(back.diagnostics[0]!.message);
    for (const p of back.packages) there.set(packageRef(p.manifest), p.manifest);
    const other = graph("recipes", {
      pick: { package: lib("file-picker") },
      a: { package: "local.reader@1.0.0", config: { way: "lower case" } }, b: { package: "local.reader@1.0.0", config: { way: "Number the lines" } },
    }, ["pick.file -> a.file", "pick.file -> b.file"]);
    const { session } = start(createWorld([]), other, { packages: there, outside: (c) => (c.operation === "document.extract" ? { text: "Eggs", info: {} } : file) });
    await session.send("pick", "pick");
    await session.idle();
    expect([session.output("a", "result"), session.output("b", "result")]).toEqual([ready("eggs"), ready("1. Eggs")]);
    session.change("a/change", "way", "UPPER CASE");
    await session.idle();
    expect([session.output("a", "result"), session.output("b", "result")]).toEqual([ready("EGGS"), ready("1. Eggs")]);
    // Without a yes for the block inside, the component gets nothing.
    const denied = start(createWorld([]), other, { packages: there, grants: new Set([...approved(other, there)].filter((g) => !g.includes("a/read"))), outside: (c) => (c.operation === "document.extract" ? { text: "Eggs", info: {} } : file) });
    await denied.session.send("pick", "pick");
    await denied.session.idle();
    expect(denied.session.output("a", "result").status).toBe("failed");
    expect(denied.session.output("b", "result")).toEqual(ready("1. Eggs"));
  });

  it("is upgraded on purpose, keeping its connections, and put back", async () => {
    if (!after.ok) throw new Error("no graph");
    const next: Manifest = structuredClone({ ...made, version: "1.1.0" });
    if (next.entry.type !== "composite") throw new Error("not a composite");
    next.entry.graph.instances.change!.config = { way: "Number the lines" };
    const index = new Map([...packages, [packageRef(next), next] as const]);
    const store = new MemoryRevisionStore();
    const first = { ...after.graph, revision: 1 };
    const grants = (g: Graph) => validateGraph(g, index).required.map((r) => `${r.instance}:${r.capability}`);
    const created = await createApp(store, index, first, grants(first));
    if (!created.ok) throw new Error(created.diagnostics[0]!.message);
    const p = { proposalId: "p", appId: "docs", baseRevision: 1, reason: "upgrade", ops: [{ op: "setPackage" as const, id: "reader", package: "local.reader@1.1.0" }], requestedGrants: [] };
    const preview = await previewProposal(store, index, p);
    expect(preview.ok).toBe(true);
    expect(preview.graph!.edges).toEqual(first.edges);
    expect((await commitProposal(store, index, p, { proposalDigest: preview.proposalDigest })).ok).toBe(true);
    const shown = async () => {
      const { session } = start(createWorld([]), (await store.head("docs"))!.graph, { packages: index, outside });
      await session.send("pick", "pick");
      await session.idle();
      return session.input("view", "text");
    };
    expect(await shown()).toEqual(ready("1. hello"));
    expect((await rollback(store, index, "docs", created.revision.id)).ok).toBe(true);
    expect(await shown()).toEqual(ready("HELLO"));
    // A version that isn't installed can't be switched to.
    const ghost = await previewProposal(store, index, { ...p, baseRevision: 3, ops: [{ op: "setPackage", id: "reader", package: "local.reader@9.0.0" }] });
    expect(codes(ghost.diagnostics)).toContain("PACKAGE_UNRESOLVED");
  });

  it("says what has to come along, and keeps conditions working", () => {
    const g = applyPatch({ ...app, instances: { ...app.instances, tick: { package: lib("checkbox") } } }, [{ op: "setPanel", instance: "view", when: "tick.value" }]);
    if (!g.ok) throw new Error("bad patch");
    expect(findComponent(g.graph, all, ["view"]).problems[0]).toContain("pick tick too");
    const t = findComponent(g.graph, all, ["tick"]);
    expect(t.conditions).toEqual([{ instance: "view", output: "value" }]);
    const c = buildComponent(g.graph, all, t, { id: "local.tick", version: "1.0.0", title: "Tick" });
    const swapped = applyPatch(g.graph, replaceWith(g.graph, t, c, { id: "local.tick", version: "1.0.0", title: "Tick" }, "ticker"));
    expect(swapped.ok && validateGraph(swapped.graph, new Map([...all, [packageRef(c), c]])).diagnostics).toEqual([]);
    expect(findComponent(app, all, []).problems).toHaveLength(1);
  });

  it("asks the next app which list to use instead of remembering this one's", () => {
    const g = graph("a", { q: { package: lib("collection-query"), config: { collectionId: "secret-diary", limit: 10 } }, n: { package: lib("count") } }, ["q.records -> n.records"]);
    const found = findComponent(g, all, ["q", "n"]);
    const settings = Object.fromEntries(found.settings.filter((s) => s.suggested).map((s) => [s.name, s.name]));
    const c = buildComponent(g, all, found, { id: "local.tally", version: "1.0.0", title: "Tally", settings });
    expect(validatePackage(c, all)).toEqual([]);
    expect(JSON.stringify(c)).not.toContain("secret-diary");
    expect(c.configSchema!.required).toEqual(["collectionId"]);
    const op = replaceWith(g, found, c, { id: "local.tally", version: "1.0.0", title: "Tally", settings }, "tally")[0]!;
    expect(op).toMatchObject({ config: { collectionId: "secret-diary" } });
    expect(expandGraph({ ...g, instances: { tally: { package: "local.tally@1.0.0", config: { collectionId: "x" } } }, edges: [] }, new Map([...all, [packageRef(c), c]])).graph.instances["tally/q"]!.config).toEqual({ collectionId: "x", limit: 10 });
  });
});

describe("replacing how something computes, not what it promises", () => {
  it("changes the answer and nothing else", async () => {
    const v1 = examples.get("examples.text-transform@1.0.0")!;
    const v2: Manifest = { ...v1, version: "1.1.0", entry: { type: "sandboxed", language: "javascript", source: "const run = ({ inputs }) => ({ outputs: { text: [...(inputs.text ?? '')].reverse().join(''), words: 1 } });" }, tests: [] };
    expect(v2.ports).toEqual(v1.ports);
    const packages = new Map([...all, [packageRef(v2), v2] as const]);
    const g = (v: string) => graph("a", { t: { package: lib("text-editor"), config: { initial: "a  b" } }, c: { package: `examples.text-transform@${v}` }, v: { package: lib("text-view") } }, ["t.text -> c.text", "c.text -> v.text"]);
    const shown = async (v: string) => { const { session } = start(createWorld([]), g(v), { packages }); await session.idle(); return session.input("v", "text"); };
    expect(await shown("1.0.0")).toEqual(ready("a b"));
    expect(await shown("1.1.0")).toEqual(ready("b  a"));
  });
});
