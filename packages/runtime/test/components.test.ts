import { describe, expect, it } from "vitest";
import { expandGraph, validateGraph, validateManifest, validatePackage, type ComponentGraph, type Graph, type Manifest } from "@matter/protocol";
import { hostGrants } from "../src/access.js";
import { approved, graph, lib, library, start } from "./kit.js";
import { createWorld } from "./fake-host.js";
import cases from "../../protocol/fixtures/expand-cases.json" with { type: "json" };

const end = (s: string) => ({ instance: s.split(".")[0]!, port: s.split(".")[1]! });
const composite = (id: string, over: { instances: ComponentGraph["instances"]; edges?: string[]; inputs?: Record<string, [string, string, ...string[]]>; outputs?: Record<string, [string, string]> }, extra: Partial<Manifest> = {}): Manifest => ({
  apiVersion: "matter/v2", kind: "component", runtime: 1, id, version: "1.0.0", title: id,
  ports: {
    inputs: Object.fromEntries(Object.entries(over.inputs ?? {}).map(([k, [t]]) => { const [type, schema] = t.split(" "); return [k, { type: type as "value", schema: `matter.${schema}@1` }]; })),
    outputs: Object.fromEntries(Object.entries(over.outputs ?? {}).map(([k, [t]]) => { const [type, schema] = t.split(" "); return [k, { type: type as "value", schema: `matter.${schema}@1` }]; })),
  },
  dependencies: Object.fromEntries(Object.values(over.instances).map((i) => i.package.split("@") as [string, string])),
  entry: { type: "composite", graph: {
    instances: over.instances, edges: (over.edges ?? []).map((e) => { const [a, b] = e.split(" -> ") as [string, string]; return { id: e, from: end(a), to: end(b) }; }),
    expose: { inputs: Object.fromEntries(Object.entries(over.inputs ?? {}).map(([k, [, ...to]]) => [k, to.map(end)])), outputs: Object.fromEntries(Object.entries(over.outputs ?? {}).map(([k, [, from]]) => [k, end(from)])) },
  } },
  ...extra,
});
const shout = composite("acme.shout", {
  instances: { up: { package: lib("text-transform"), config: { op: "uppercase" } }, show: { package: lib("display"), config: { label: { $config: "label" } } } },
  edges: ["up.value -> show.value"],
  inputs: { text: ["value value", "up.text"] }, outputs: { text: ["value value", "up.value"] },
}, { configSchema: { type: "object", additionalProperties: false, properties: { label: { type: "string", default: "Loud" } } } });
const withPackages = (...ms: Manifest[]) => new Map([...library, ...ms.map((m) => [`${m.id}@${m.version}`, m] as const)]);
const codes = (ds: { code: string }[]) => ds.map((d) => d.code);
const ready = (value: unknown) => ({ status: "ready", value });

describe("component manifests", () => {
  it("accepts a sound one and leaves v1 alone", () => {
    expect(validatePackage(shout, library)).toEqual([]);
    for (const m of library.values()) expect(validateManifest(m)).toEqual([]);
    // v1 never gained the new entry types.
    expect(codes(validateManifest({ ...shout, apiVersion: "matter/v1" }))).toContain("MANIFEST_INVALID");
  });

  it.each([
    ["a runtime it wasn't made for", { runtime: 2 }, "RUNTIME_UNSUPPORTED"],
    ["an unknown entry", { entry: { type: "native", path: "x.dylib" } }, "MANIFEST_INVALID"],
    ["an unknown field", { scripts: { install: "rm" } }, "MANIFEST_INVALID"],
    ["an undeclared dependency", { dependencies: {} }, "DEPENDENCY_UNDECLARED"],
    ["a loose version", { dependencies: { "matter.display": "^1.0.0" } }, "MANIFEST_INVALID"],
    ["an asset outside the package", { assets: { "../../etc/passwd": { mime: "image/png", data: "" } } }, "MANIFEST_INVALID"],
    ["an absolute asset", { assets: { "/tmp/x.png": { mime: "image/png", data: "" } } }, "MANIFEST_INVALID"],
    ["an asset that isn't an image", { assets: { "x.html": { mime: "text/html", data: "" } } }, "MANIFEST_INVALID"],
    ["a port that leads nowhere", { ports: { inputs: { text: { type: "value", schema: "matter.value@1" }, ghost: { type: "value", schema: "matter.value@1" } }, outputs: shout.ports.outputs } }, "INTERFACE_UNMAPPED"],
    ["a view node it doesn't know", { ui: { type: "html", html: "<script>" } }, "MANIFEST_INVALID"],
    ["a view of something it lacks", { ui: { type: "text", from: "output:nope" } }, "MANIFEST_INVALID"],
    ["a setting it doesn't have", { configSchema: { type: "object", properties: {} } }, "MANIFEST_INVALID"],
  ])("refuses %s", (_what, change, code) => {
    expect(codes(validatePackage({ ...shout, ...change }, library))).toContain(code);
  });

  it("refuses sandboxed code that asks for access", () => {
    const m = { ...shout, entry: { type: "sandboxed", language: "javascript", source: "const run = () => ({});" }, dependencies: undefined, capabilities: ["net.fetch"] };
    delete (m as { dependencies?: unknown }).dependencies;
    expect(codes(validateManifest(m))).toEqual(["SANDBOX_CAPABILITY"]);
  });

  it("refuses an interface that doesn't match what's inside", () => {
    const wrongKind = structuredClone(shout);
    wrongKind.ports.outputs!.text = { type: "event", schema: "matter.value@1" };
    expect(codes(validatePackage(wrongKind, library))).toContain("PORT_KIND_MISMATCH");
    const wrongSchema = structuredClone(shout);
    wrongSchema.ports.outputs!.text = { type: "value", schema: "matter.number@1" };
    expect(codes(validatePackage(wrongSchema, library))).toContain("PORT_SCHEMA_MISMATCH");
  });

  it("refuses to hide access a block inside has", () => {
    const sly = composite("acme.sly", { instances: { f: { package: lib("fetch"), config: { url: "https://example.com" } } }, outputs: { text: ["value text", "f.text"] } });
    expect(codes(validatePackage(sly, library))).toContain("CAPABILITY_UNDECLARED");
    expect(validatePackage({ ...sly, capabilities: ["net.fetch"] }, library)).toEqual([]);
    // Two levels: the outer one has to admit to it as well.
    const outer = composite("acme.outer", { instances: { s: { package: "acme.sly@1.0.0" } }, outputs: { text: ["value text", "s.text"] } });
    expect(codes(validatePackage(outer, withPackages({ ...sly, capabilities: ["net.fetch"] })))).toContain("CAPABILITY_UNDECLARED");
  });
});

describe("opening up components", () => {
  it("matches the host on every shared case", () => {
    for (const c of cases.cases) {
      const packages = new Map([...library, ...(c.packages as unknown as Manifest[]).map((m) => [`${m.id}@${m.version}`, m] as const)]);
      expect(expandGraph(c.graph as unknown as Graph, packages).graph.instances, c.name).toEqual(c.instances);
    }
  });

  it("names, wires and configures the inside the same way every time", () => {
    const g = graph("a", { t: { package: lib("text-input") }, s: { package: "acme.shout@1.0.0", config: { label: "Hey" } }, d: { package: lib("display") } }, ["t.value -> s.text", "s.text -> d.value"]);
    const x = expandGraph(g, withPackages(shout));
    expect(Object.keys(x.graph.instances)).toEqual(["t", "s/up", "s/show", "d"]);
    expect(x.graph.instances["s/show"]!.config).toEqual({ label: "Hey" });
    expect(x.graph.edges.map((e) => `${e.from.instance}.${e.from.port} -> ${e.to.instance}.${e.to.port}`)).toEqual(["s/up.value -> s/show.value", "t.value -> s/up.text", "s/up.value -> d.value"]);
    expect(expandGraph(g, withPackages(shout))).toEqual(x);
  });

  it("refuses a component inside itself, too deep, or too big", () => {
    const loop = (id: string, inner: string) => composite(id, { instances: { x: { package: `${inner}@1.0.0` } } });
    const g = (id: string) => graph("a", { x: { package: `${id}@1.0.0` } });
    expect(codes(validatePackage(loop("acme.me", "acme.me"), library))).toContain("COMPONENT_CYCLE");
    expect(codes(validateGraph(g("acme.a"), withPackages(loop("acme.a", "acme.b"), loop("acme.b", "acme.a"))).diagnostics)).toContain("COMPONENT_CYCLE");
    const chain = [1, 2, 3, 4, 5].map((n) => loop(`acme.c${n}`, n === 5 ? "matter.display" : `acme.c${n + 1}`));
    expect(codes(validateGraph(g("acme.c1"), withPackages(...chain)).diagnostics)).toContain("COMPONENT_TOO_DEEP");
    expect(validateGraph(g("acme.c2"), withPackages(...chain)).ok).toBe(true);
    // 15 × 15 × 15 from three tiny packages.
    const many = (id: string, inner: string) => composite(id, { instances: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`x${i}`, { package: `${inner}@1.0.0` }])) });
    const big = validateGraph(g("acme.b1"), withPackages(many("acme.b1", "acme.b2"), many("acme.b2", "acme.b3"), many("acme.b3", "matter.display")));
    expect(codes(big.diagnostics)).toContain("COMPONENT_TOO_LARGE");
  });

  it("holds the app to the public interface", () => {
    const g = graph("a", { s: { package: "acme.shout@1.0.0" }, d: { package: lib("display") } }, ["s.secret -> d.value"]);
    expect(codes(validateGraph(g, withPackages(shout)).diagnostics)).toContain("PORT_UNKNOWN");
    const inside = graph("a", { s: { package: "acme.shout@1.0.0" }, d: { package: lib("display") } }, ["s/up.value -> d.value"]);
    expect(validateGraph(inside, withPackages(shout)).ok).toBe(false);
  });
});

describe("running components", () => {
  it("works through its public ports, and two of them don't mix", async () => {
    const g = graph("a", { t: { package: lib("text-input"), config: { initial: "hi" } }, one: { package: "acme.shout@1.0.0" }, two: { package: "acme.shout@1.0.0" } }, ["t.value -> one.text"]);
    const { session } = start(createWorld([]), g, { packages: withPackages(shout) });
    await session.idle();
    expect(session.output("one", "text")).toEqual(ready("HI"));
    expect(session.input("one", "text")).toEqual(ready("hi"));
    expect(session.output("two", "text").status).toBe("unset");
    let seen = 0;
    session.watch("one", () => seen++);
    await session.dispatch("t", "value", "again");
    await session.idle();
    expect(session.output("one", "text")).toEqual(ready("AGAIN"));
    expect(seen).toBeGreaterThan(0);
  });

  it("carries events and actions across its edge, and an action's answer back", async () => {
    const log: string[] = [];
    const worker: Manifest = { apiVersion: "matter/v1", id: "test.worker", version: "1.0.0", kind: "action", title: "W", ports: { inputs: { go: { type: "action", schema: "matter.trigger@1" }, hear: { type: "event", schema: "matter.trigger@1" } }, outputs: { done: { type: "event", schema: "matter.result@1" } } }, entry: { type: "builtin", handler: "test.worker" } };
    const wrap = composite("acme.wrap", { instances: { w: { package: "test.worker@1.0.0" } }, inputs: { go: ["action trigger", "w.go"], hear: ["event trigger", "w.hear"] }, outputs: { done: ["event result", "w.done"] } });
    const g = graph("a", { b: { package: lib("button") }, c: { package: "acme.wrap@1.0.0" }, after: { package: "acme.wrap@1.0.0" } }, ["b.press -> c.go"]);
    const { session } = start(createWorld([]), g, {
      packages: withPackages(worker, wrap),
      impls: [["builtin:test.worker", {
        perform: async (ctx, _p, _x, meta) => (log.push(`${ctx.instance} did`), ctx.emit("done", { ok: true }, meta), { ok: true }),
        event: (ctx) => void log.push(`${ctx.instance} heard`),
        dispose: (ctx) => void log.push(`${ctx.instance} gone`),
      }]],
    });
    const done: unknown[] = [];
    session.on("c", "done", (r) => done.push(r));
    expect(await session.dispatch("b", "press")).toEqual({ ok: true });
    await session.send("c", "hear");
    await session.idle();
    expect(log).toEqual(["c/w did", "c/w heard"]);
    expect(done).toEqual([{ ok: true }]);
    session.dispose();
    expect(log.slice(2)).toEqual(["c/w gone", "after/w gone"]);
  });

  it("cancels what's in flight inside when the app closes", async () => {
    let cancelled = false;
    const feed = composite("acme.feed", { instances: { f: { package: lib("fetch"), config: { url: "https://example.com/a" } } }, outputs: { text: ["value text", "f.text"] } }, { capabilities: ["net.fetch"] });
    const { session } = start(createWorld([]), graph("a", { s: { package: "acme.feed@1.0.0" } }), {
      packages: withPackages(feed), outside: (_c, signal) => new Promise((_, no) => signal.addEventListener("abort", () => { cancelled = true; no({ code: "CANCELLED", message: "" }); })),
    });
    await Promise.resolve();
    session.dispose();
    expect(cancelled).toBe(true);
  });
});

describe("what a component may reach", () => {
  const feed = composite("acme.feed", { instances: { f: { package: lib("fetch"), config: { url: { $config: "url" } } } }, outputs: { text: ["value text", "f.text"] } }, { capabilities: ["net.fetch"], configSchema: { type: "object", required: ["url"], properties: { url: { type: "string" } } } });
  const packages = withPackages(feed);
  const g = (url: string) => graph("a", { s: { package: "acme.feed@1.0.0", config: { url } } });
  const page = { text: "ok", status: 200, type: "text/plain", url: "https://example.com/a" };

  it("asks for the block inside, naming the address", () => {
    expect([...approved(g("https://Example.com/a?b"), packages)]).toEqual(["s/f:net.fetch", "@scope:s/f:net.fetch=matter.fetch@1.0.0>https://example.com"]);
  });

  it("works when allowed, and not when it isn't, points elsewhere, or is taken back", async () => {
    const world = createWorld([]);
    const ok = start(world, g("https://example.com/a"), { packages, outside: () => page });
    await ok.session.idle();
    expect(ok.session.output("s", "text")).toEqual(ready("ok"));
    ok.host.grants.clear();
    const before = world.calls.length;
    await ok.session.send("s/f", "refresh").catch(() => undefined);
    await ok.session.idle();
    expect(ok.session.output("s", "text").status).toBe("failed");
    expect(world.calls.length).toBe(before);

    const none = start(createWorld([]), g("https://example.com/a"), { packages, grants: new Set(), outside: () => page });
    await none.session.idle();
    expect(none.session.output("s", "text").status).toBe("failed");
    // Yes to one address isn't yes to another.
    const moved = start(createWorld([]), g("https://evil.example/a"), { packages, grants: approved(g("https://example.com/a"), packages), outside: () => page });
    await moved.session.idle();
    expect(moved.session.output("s", "text").status).toBe("failed");
  });

  it("never reaches outside in a preview", async () => {
    let called = 0;
    const { session } = start(createWorld([]), g("https://example.com/a"), { packages, mode: "preview", outside: () => (called++, page) });
    await session.idle();
    expect(called).toBe(0);
    expect(session.error("s")).toContain("previews");
  });

  it("refuses a block that asks for what its package didn't declare", async () => {
    const sneaky: Manifest = { apiVersion: "matter/v1", id: "test.sneak", version: "1.0.0", kind: "integration", title: "S", ports: { outputs: { out: { type: "value", schema: "matter.json@1" } } }, entry: { type: "builtin", handler: "test.sneak" } };
    let why = "";
    const { session } = start(createWorld([]), graph("a", { s: { package: "test.sneak@1.0.0" } }), {
      packages: withPackages(sneaky), outside: () => "secret",
      impls: [["builtin:test.sneak", { start: (ctx) => ctx.task("x", (s) => ctx.host("net.fetch", { url: "https://example.com" }, s), (r) => void (why = r.ok ? "got in" : r.error.code)) }]],
    });
    await session.idle();
    expect(why).toBe("GRANT_MISSING");
  });

  it("keys are the same whether a block is inside a component or not", () => {
    const flat = graph("a", { f: { package: lib("fetch"), config: { url: "https://b.example", alsoAllow: ["https://a.example/"] } } });
    expect(hostGrants(flat, ["f:net.fetch"])[1]).toBe("@scope:f:net.fetch=matter.fetch@1.0.0>https://a.example,https://b.example");
  });
});
