import { describe, expect, it } from "vitest";
import { compatible, effectiveContracts, RECORD, validateGraph, validatePayload, type Graph, type Manifest, type SchemaDefinition } from "@matter/protocol";

const assignment: SchemaDefinition = {
  apiVersion: "matter/schema/v1",
  id: "student.assignment",
  version: "1.0.0",
  title: "Assignment",
  definition: { type: "object", required: ["title"], properties: { title: { type: "string", minLength: 1 }, done: { type: "boolean" }, due: { type: ["string", "null"], format: "date" } } },
};
const lookup = (ref: string) => (ref === "student.assignment@1.0.0" ? assignment : undefined);
const col = { owner: "app-a", id: "assignments", schema: "student.assignment@1.0.0" };
const dataset = (values: Record<string, unknown>[]) => ({ collection: col, records: values.map((v, i) => ({ id: `r${i}`, version: 1, values: v })), total: values.length });

describe("payload contracts", () => {
  it("accepts a dataset whose records fit their exact schema", () => {
    expect(validatePayload("query", RECORD, dataset([{ title: "Essay", done: false }]), lookup)).toEqual([]);
    expect(validatePayload("query", "student.assignment@1", dataset([{ title: "Essay" }]), lookup)).toEqual([]);
  });

  it("rejects a record that breaks its schema, naming where", () => {
    const problems = validatePayload("query", RECORD, dataset([{ title: "ok" }, { title: "" }]), lookup);
    expect(problems[0]?.path).toBe("/records/1/values/title");
  });

  it("refuses another family on a family-specific port, and unknown schemas anywhere", () => {
    expect(validatePayload("query", "crm.contact@1", dataset([{ title: "x" }]), lookup)[0]?.message).toContain("takes crm.contact@1");
    const ghost = { ...dataset([]), collection: { ...col, schema: "ghost.thing@1.0.0" } };
    expect(validatePayload("query", RECORD, ghost, lookup)[0]?.message).toContain("isn't a registered schema");
  });

  it("tells a single record from a dataset by port kind", () => {
    const one = { id: "r1", version: 2, values: { title: "Essay" }, collection: col };
    expect(validatePayload("value", RECORD, one, lookup)).toEqual([]);
    expect(validatePayload("query", RECORD, one, lookup).length).toBeGreaterThan(0);
    expect(validatePayload("value", RECORD, dataset([{ title: "x" }]), lookup).length).toBeGreaterThan(0);
  });

  it("checks only the kept fields of a projection", () => {
    const projected = { ...dataset([{ done: true }]), fields: ["done"] };
    expect(validatePayload("query", RECORD, projected, lookup)).toEqual([]);
    expect(validatePayload("query", RECORD, { ...projected, fields: ["nope"] }, lookup)[0]?.path).toBe("/fields");
  });

  it("holds built-in contracts to their shapes without coercing", () => {
    expect(validatePayload("value", "matter.number@1", 3, lookup)).toEqual([]);
    expect(validatePayload("value", "matter.number@1", null, lookup)).toEqual([]);
    expect(validatePayload("value", "matter.number@1", "3", lookup).length).toBe(1);
    expect(validatePayload("value", "matter.passage@1", { assetId: "a", page: 0, text: "" }, lookup).length).toBe(1);
    expect(validatePayload("event", "matter.trigger@1", {}, lookup)).toEqual([]);
    expect(validatePayload("event", "matter.result@1", { ok: false, code: "GRANT_MISSING", message: "no" }, lookup)).toEqual([]);
    expect(validatePayload("event", "matter.result@1", { ok: true, code: "x" }, lookup).length).toBeGreaterThan(0);
  });

  it("refuses payloads that aren't plain data or are too large", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(validatePayload("value", "matter.value@1", loop, lookup)[0]?.message).toBe("isn't plain data");
    expect(validatePayload("value", "matter.value@1", "x".repeat(1_000_001), lookup)[0]?.message).toContain("larger");
  });
});

describe("compatibility", () => {
  const q = (schema: string) => ({ type: "query" as const, schema });
  it("widens only where documented", () => {
    expect(compatible(q("student.assignment@1"), "student.assignment@1", q(RECORD), RECORD).ok).toBe(true);
    expect(compatible({ type: "value", schema: "matter.number@1" }, "matter.number@1", { type: "value", schema: "matter.value@1" }, "matter.value@1").ok).toBe(true);
    expect(compatible({ type: "value", schema: "matter.value@1" }, "matter.value@1", { type: "value", schema: "matter.number@1" }, "matter.number@1").ok).toBe(false);
    expect(compatible(q(RECORD), RECORD, q("student.assignment@1"), "student.assignment@1").ok).toBe("unproven");
    expect(compatible(q("matter.number@1"), "matter.number@1", q(RECORD), RECORD).ok).toBe(false);
    expect(compatible({ type: "event", schema: RECORD }, RECORD, q(RECORD), RECORD)).toMatchObject({ code: "PORT_KIND_MISMATCH" });
  });
});

// A miniature generic kit: query (family from config), filter (family from input), a typed consumer.
const m = (id: string, ports: Manifest["ports"], extra: Partial<Manifest> = {}): Manifest => ({
  apiVersion: "matter/v1", id, version: "1.0.0", kind: "transform", title: id, ports, entry: { type: "builtin", handler: id }, ...extra,
  configSchema: { type: "object", properties: { collectionId: { type: "string" } } },
});
const kit = new Map<string, Manifest>([
  ["t.query@1.0.0", m("t.query", { outputs: { records: { type: "query", schema: RECORD, from: "config:collectionId" } } })],
  ["t.filter@1.0.0", m("t.filter", { inputs: { records: { type: "query", schema: RECORD } }, outputs: { records: { type: "query", schema: RECORD, from: "input:records" } } })],
  ["t.contacts@1.0.0", m("t.contacts", { inputs: { people: { type: "query", schema: "crm.contact@1" } } })],
  ["t.needs@1.0.0", m("t.needs", {}, { data: { collections: { collectionId: "crm.contact@1" } } })],
  ["t.needs-other@1.0.0", m("t.needs-other", {}, { data: { collections: { collectionId: "student.assignment@1" } } })],
]);
const graph = (instances: Graph["instances"], edges: [string, string][] = [], bindings?: Graph["bindings"]): Graph => ({
  schemaVersion: 1, appId: "app-a", revision: 1, instances, layout: { panels: [] }, ...(bindings ? { bindings } : {}),
  edges: edges.map(([f, t], i) => { const [fi, fp] = f.split("."); const [ti, tp] = t.split("."); return { id: `e${i}`, from: { instance: fi!, port: fp! }, to: { instance: ti!, port: tp! } }; }),
});

describe("effective contracts", () => {
  const g = graph(
    { q: { package: "t.query@1.0.0", config: { collectionId: "assignments" } }, f: { package: "t.filter@1.0.0" }, c: { package: "t.contacts@1.0.0" } },
    [["q.records", "f.records"], ["f.records", "c.people"]],
  );

  it("derive a generic query's family from its collection and carry it through a filter", () => {
    const pins = new Map([["assignments", "student.assignment@1.2.0"]]);
    const eff = effectiveContracts(g, kit, { pins });
    expect(eff.output("q", "records")).toBe("student.assignment@1");
    expect(eff.output("f", "records")).toBe("student.assignment@1");
  });

  it("reject a proven mismatch and leave an unknown collection unproven", () => {
    const pins = new Map([["assignments", "student.assignment@1.2.0"]]);
    expect(validateGraph(g, kit, { pins }).diagnostics.map((d) => d.code)).toContain("PORT_SCHEMA_MISMATCH");
    const loose = validateGraph(g, kit);
    expect(loose.ok).toBe(true);
    expect(loose.diagnostics.map((d) => d.code)).toEqual(["PORT_SCHEMA_UNPROVEN"]);
  });

  it("refuse blocks that disagree about a collection that doesn't exist yet, through a binding too", () => {
    const clash = graph({ a: { package: "t.needs@1.0.0", config: { collectionId: "people" } }, b: { package: "t.needs-other@1.0.0", config: { collectionId: "people" } } });
    expect(validateGraph(clash, kit).diagnostics.map((d) => d.code)).toEqual(["COLLECTION_FAMILY_CONFLICT"]);
    const viaBinding = graph(
      { a: { package: "t.needs@1.0.0", config: { collectionId: "crm" } }, b: { package: "t.needs-other@1.0.0", config: { collectionId: "theirs" } } },
      [],
      { crm: { app: "app-b", collection: "people" }, theirs: { app: "app-b", collection: "people" } },
    );
    expect(validateGraph(viaBinding, kit).diagnostics.map((d) => d.code)).toEqual(["COLLECTION_FAMILY_CONFLICT"]);
    const apart = graph({ a: { package: "t.needs@1.0.0", config: { collectionId: "people" } }, b: { package: "t.needs-other@1.0.0", config: { collectionId: "homework" } } });
    expect(validateGraph(apart, kit).ok).toBe(true);
  });

  it("refuse a block pointed at a collection pinned to another family", () => {
    const g2 = graph({ a: { package: "t.needs@1.0.0", config: { collectionId: "homework" } } });
    expect(validateGraph(g2, kit, { pins: new Map([["homework", "student.assignment@1.0.0"]]) }).diagnostics.map((d) => d.code)).toEqual(["COLLECTION_FAMILY_MISMATCH"]);
  });
});
