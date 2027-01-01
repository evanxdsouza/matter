import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Graph } from "@matter/protocol";
import { describeGrant, hostGrants } from "../src/access.js";
import { MemoryRevisionStore } from "../src/store.js";
import { createApp, previewProposal } from "../src/commit.js";
import { packages, researchGraph, researchGrants } from "../../../tests/fixtures/research.js";

const cases: { name: string; graph: Graph; grants: string[]; expected: string[] }[] = JSON.parse(readFileSync(new URL("../../protocol/fixtures/grant-cases.json", import.meta.url), "utf8")).cases;

describe("host grant derivation", () => {
  it("matches the shared cases the Rust host runs", () => {
    for (const c of cases) expect(hostGrants(c.graph, c.grants), c.name).toEqual(c.expected);
  });

  it("describes scopes the way the native dialog does", () => {
    expect(describeGrant("planner", "@scope:q:collection.read=matter.collection-query@1.0.0>planner/homework")).toBe(
      'q (matter.collection-query@1.0.0): read records in "homework" in this app (read-only)',
    );
    expect(describeGrant("planner", "@scope:done:collection.write=matter.update-record@1.0.0>school/assignments", (id) => (id === "school" ? "School" : id))).toBe(
      'done (matter.update-record@1.0.0): add, change and delete records in "assignments" from School',
    );
    expect(describeGrant("planner", "@bind:shared=school/assignments")).toBe('share "assignments" from school into this app as shared');
    expect(describeGrant("planner", "q:collection.read")).toBeUndefined();
  });
});

describe("proposal previews", () => {
  it("surface a change of collection even when no new block grant is needed", async () => {
    const store = new MemoryRevisionStore();
    const graph = researchGraph();
    const made = await createApp(store, packages, graph, researchGrants);
    expect(made.ok).toBe(true);
    // What the host would hold after that first commit: block grants and their scope twins.
    await store.commit({ ...(await store.head(graph.appId))!, id: "seeded" }, (await store.head(graph.appId))!.id, new Set(hostGrants(graph, researchGrants)));
    const base = { proposalId: "p", appId: graph.appId, baseRevision: 1, reason: "re-point", requestedGrants: [] };
    const same = await previewProposal(store, packages, { ...base, ops: [{ op: "removePanel", instance: "notes" }] });
    expect(same.newGrants).toEqual([]);
    expect(same.newAccess).toEqual([]);
    const moved = await previewProposal(store, packages, { ...base, ops: [{ op: "setConfig", id: "sources", config: { collectionId: "secrets" } }] });
    expect(moved.ok).toBe(true);
    expect(moved.newGrants).toEqual([]);
    expect(moved.newAccess).toEqual(expect.arrayContaining([expect.stringMatching(/^@scope:sources:collection\.write=.*>research-01\/secrets$/)]));
  });
});
