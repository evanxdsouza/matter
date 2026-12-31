import { beforeEach, describe, expect, it } from "vitest";
import { digest } from "@matter/protocol";
import { applyPatch, commitProposal, createApp, MemoryRevisionStore, previewProposal, rollback, type Proposal } from "../src/index.js";
import { packages, researchGraph, researchGrants } from "../../../tests/fixtures/research.js";

// The proposal from blueprint section 20, adapted to this fixture.
const citationProposal = (baseRevision = 1): Proposal => ({
  proposalId: "pr-017",
  appId: "research-01",
  baseRevision,
  reason: "Create references from existing sources",
  ops: [
    { op: "addInstance", id: "cite", package: "matter.citations@1.0.0", config: { style: "apa" } },
    { op: "connect", from: "sources.records", to: "cite.sources" },
    { op: "addPanel", instance: "cite", region: "main" },
  ],
  requestedGrants: ["cite:collection.read"],
});

const approve = async (p: Proposal) => ({ proposalDigest: await digest(p) });
const codes = (r: { ok: boolean; diagnostics?: { code: string }[] }) => (r.ok ? [] : r.diagnostics!.map((d) => d.code));

let store: MemoryRevisionStore;
beforeEach(async () => {
  store = new MemoryRevisionStore();
  const created = await createApp(store, packages, researchGraph(), researchGrants);
  expect(created.ok).toBe(true);
});

describe("commitProposal", () => {
  it("applies an approved citation proposal as revision 2", async () => {
    const p = citationProposal();
    const preview = await previewProposal(store, packages, p);
    expect(preview).toMatchObject({ ok: true, newGrants: ["cite:collection.read"] });
    expect((await store.head("research-01"))!.graph.revision).toBe(1); // preview never mutates

    const r = await commitProposal(store, packages, p, await approve(p));
    expect(r.ok).toBe(true);
    const head = (await store.head("research-01"))!;
    expect(head.graph.revision).toBe(2);
    expect(head.graph.instances.cite).toBeDefined();
    expect((await store.grants("research-01")).has("cite:collection.read")).toBe(true);
  });

  it("rejects a stale proposal and leaves the app unchanged", async () => {
    const before = (await store.head("research-01"));
    const r = await commitProposal(store, packages, citationProposal(7), await approve(citationProposal(7)));
    expect(codes(r)).toEqual(["REVISION_CONFLICT"]);
    expect((await store.head("research-01"))).toEqual(before);
  });

  it("lets only the first of two proposals on the same base win", async () => {
    const a = citationProposal();
    const b: Proposal = { ...citationProposal(), proposalId: "pr-018", ops: [{ op: "removePanel", instance: "notes" }], requestedGrants: [] };
    expect((await commitProposal(store, packages, a, await approve(a))).ok).toBe(true);
    expect(codes(await commitProposal(store, packages, b, await approve(b)))).toEqual(["REVISION_CONFLICT"]);
  });

  it("refuses a proposal edited after approval", async () => {
    const p = citationProposal();
    const approval = await approve(p);
    p.requestedGrants.push("cite:collection.write");
    expect(codes(await commitProposal(store, packages, p, approval))).toEqual(["APPROVAL_MISMATCH"]);
  });

  it("blocks a permission escalation the proposal didn't declare", async () => {
    const p = { ...citationProposal(), requestedGrants: [] };
    expect(codes(await commitProposal(store, packages, p, await approve(p)))).toContain("GRANT_MISSING");
  });

  it("blocks grant requests nothing needs", async () => {
    const p = { ...citationProposal(), requestedGrants: ["cite:collection.read", "cite:network.fetch"] };
    expect(codes(await commitProposal(store, packages, p, await approve(p)))).toContain("GRANT_EXCESS");
  });

  it("rejects a patch that produces an invalid graph, with no partial change", async () => {
    const p: Proposal = { ...citationProposal(), ops: [{ op: "connect", from: "sources.selected", to: "notes.nope" }], requestedGrants: [] };
    expect(codes(await commitProposal(store, packages, p, await approve(p)))).toContain("PORT_UNKNOWN");
    expect((await store.head("research-01"))!.graph.revision).toBe(1);
  });
});

describe("rollback", () => {
  it("restores an old graph as a new revision and drops grants for removed blocks", async () => {
    const first = (await store.head("research-01"))!;
    const p = citationProposal();
    await commitProposal(store, packages, p, await approve(p));

    const r = await rollback(store, packages, "research-01", first.id);
    expect(r.ok).toBe(true);
    const head = (await store.head("research-01"))!;
    expect(head.graph.revision).toBe(3);
    expect(head.graph.instances.cite).toBeUndefined();
    expect((await store.grants("research-01")).has("cite:collection.read")).toBe(false);
    expect(store.history("research-01").map((x) => x.graph.revision)).toEqual([3, 2, 1]);
  });
});

describe("applyPatch", () => {
  it("removing an instance drops its edges and panels and leaves the input untouched", () => {
    const g = researchGraph();
    const r = applyPatch(g, [{ op: "removeInstance", id: "notes" }]);
    expect(r.ok && r.graph.edges).toEqual([]);
    expect(r.ok && r.graph.layout.panels.map((x) => x.instance)).toEqual(["sources"]);
    expect(g.instances.notes).toBeDefined();
  });

  it("rejects duplicate instances", () => {
    const r = applyPatch(researchGraph(), [{ op: "addInstance", id: "notes", package: "matter.notes@1.0.0" }]);
    expect(r.ok).toBe(false);
  });
});

describe("sharing ops", () => {
  it("bind adds a binding the graph validator accepts; unbind removes it and the empty map", () => {
    const bound = applyPatch(researchGraph(), [{ op: "bind", local: "shared", app: "other", collection: "notes" }]);
    expect(bound.ok && bound.graph.bindings).toEqual({ shared: { app: "other", collection: "notes" } });
    const again = bound.ok ? applyPatch(bound.graph, [{ op: "bind", local: "shared", app: "x", collection: "y" }]) : bound;
    expect(again.ok).toBe(false);
    const gone = bound.ok ? applyPatch(bound.graph, [{ op: "unbind", local: "shared" }]) : bound;
    expect(gone.ok && "bindings" in gone.graph).toBe(false);
    expect(applyPatch(researchGraph(), [{ op: "unbind", local: "nope" }]).ok).toBe(false);
  });
});
