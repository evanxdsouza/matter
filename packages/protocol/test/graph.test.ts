import { describe, expect, it } from "vitest";
import { digest, validateGraph, validateManifest, type Manifest } from "@matter/protocol";
import { citations, packages, researchGraph } from "../../../tests/fixtures/research.js";

const codes = (g: unknown) => validateGraph(g, packages).diagnostics.map((d) => d.code);

describe("validateGraph", () => {
  it("accepts the research kit and lists the capabilities it needs", () => {
    const v = validateGraph(researchGraph(), packages);
    expect(v.diagnostics).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.required).toContainEqual({ instance: "sources", capability: "collection.read" });
  });

  it("rejects a connection across schema major versions", () => {
    const g = researchGraph();
    g.instances.cite = { package: "matter.citations@2.0.0" };
    g.edges.push({ id: "e2", from: { instance: "sources", port: "records" }, to: { instance: "cite", port: "sources" } });
    expect(codes(g)).toContain("PORT_SCHEMA_MISMATCH");
  });

  it("rejects mismatched port kinds", () => {
    const g = researchGraph();
    g.instances.cite = { package: "matter.citations@1.0.0" };
    // selected is a value port; cite.sources is a query port
    g.edges.push({ id: "e2", from: { instance: "sources", port: "selected" }, to: { instance: "cite", port: "sources" } });
    expect(codes(g)).toContain("PORT_KIND_MISMATCH");
  });

  it("rejects two producers on one reactive input", () => {
    const g = researchGraph();
    g.instances.sources2 = { package: "matter.sources@1.0.0", config: { collectionId: "b" } };
    g.edges.push({ id: "e2", from: { instance: "sources2", port: "selected" }, to: { instance: "notes", port: "source" } });
    expect(codes(g)).toContain("PORT_FAN_IN");
  });

  it("rejects reactive cycles", () => {
    const loop = { ...citations, id: "test.loop", ports: {
      inputs: { a: { type: "value" as const, schema: "test.x@1" } },
      outputs: { b: { type: "value" as const, schema: "test.x@1" } },
    } };
    const pkgs = new Map<string, Manifest>([...packages, ["test.loop@1.0.0", loop]]);
    const g = researchGraph();
    g.instances.x = { package: "test.loop@1.0.0" };
    g.instances.y = { package: "test.loop@1.0.0" };
    g.edges.push(
      { id: "xy", from: { instance: "x", port: "b" }, to: { instance: "y", port: "a" } },
      { id: "yx", from: { instance: "y", port: "b" }, to: { instance: "x", port: "a" } },
    );
    expect(validateGraph(g, pkgs).diagnostics.map((d) => d.code)).toContain("GRAPH_CYCLE");
  });

  it("rejects invalid instance config", () => {
    const g = researchGraph();
    g.instances.cite = { package: "matter.citations@1.0.0", config: { style: "harvard" } };
    expect(codes(g)).toContain("CONFIG_INVALID");
  });

  it("treats an unresolved package as an inert placeholder, not a failure", () => {
    const g = researchGraph();
    g.instances.ghost = { package: "matter.ghost@1.0.0" };
    const v = validateGraph(g, packages);
    expect(v.ok).toBe(true);
    expect(v.diagnostics).toMatchObject([{ code: "PACKAGE_UNRESOLVED", severity: "warning" }]);
  });

  it("rejects unknown fields and layout pointing at missing instances", () => {
    expect(codes({ ...researchGraph(), sneaky: true })).toContain("GRAPH_INVALID");
    const g = researchGraph();
    g.layout.panels.push({ instance: "nobody", region: "right" });
    expect(codes(g)).toContain("LAYOUT_UNKNOWN_INSTANCE");
  });
});

describe("validateManifest", () => {
  it("accepts a well-formed manifest", () => {
    expect(validateManifest(citations)).toEqual([]);
  });

  it("rejects executable entry types (ADR 004)", () => {
    const bad = { ...citations, entry: { type: "wasm", url: "https://example.invalid/x.wasm" } };
    expect(validateManifest(bad).length).toBeGreaterThan(0);
  });
});

describe("digest", () => {
  it("is stable across key order", async () => {
    expect(await digest({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(await digest({ b: [{ d: 3, c: 2 }], a: 1 }));
    expect(await digest({ a: 1 })).not.toBe(await digest({ a: 2 }));
  });
});

describe("bindings", () => {
  const base = { schemaVersion: 1, appId: "writing", revision: 1, instances: {}, edges: [], layout: { panels: [] } } as const;
  it("accept a named link to another app's collection", () => {
    const v = validateGraph({ ...base, bindings: { readingNotes: { app: "reading", collection: "notes" } } }, new Map());
    expect(v.diagnostics).toEqual([]);
  });
  it("reject a binding without an app or with extra fields", () => {
    expect(validateGraph({ ...base, bindings: { x: { collection: "notes" } } }, new Map()).ok).toBe(false);
    expect(validateGraph({ ...base, bindings: { x: { app: "a", collection: "n", owner: "me" } } }, new Map()).ok).toBe(false);
  });
});
