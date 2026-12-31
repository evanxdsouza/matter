// Acceptance A and B (Phase 10): two unrelated apps, built from a blank app with patch ops and
// run on nothing but the generic library. The same fixture drives src-tauri/src/phase10.rs.
import { describe, expect, it } from "vitest";
import type { PatchOp } from "../packages/runtime/src/index.js";
import { commitProposal, createApp, MemoryRevisionStore, previewProposal } from "../packages/runtime/src/index.js";
import type { Graph, Manifest, SchemaDefinition } from "@matter/protocol";
import { createWorld } from "../packages/runtime/test/fake-host.js";
import { approved, library, start, titles, value } from "../packages/runtime/test/kit.js";
import apps from "./fixtures/apps.json" with { type: "json" };

type Fixture = { schema: SchemaDefinition; collection: string; records: Record<string, unknown>[]; graph: Graph };
const planner = apps.planner as unknown as Fixture;
const crm = apps.crm as unknown as Fixture;

// Only the generic library is installed: nothing here knows about assignments or contacts.
const packages: ReadonlyMap<string, Manifest> = library;

/** Saves `ops` on top of the head the way Compose and the assistant do: preview, ask for the new grants, commit. */
const save = async (store: MemoryRevisionStore, appId: string, ops: PatchOp[]) => {
  const head = (await store.head(appId))!;
  const base = { proposalId: crypto.randomUUID(), appId, baseRevision: head.graph.revision, reason: "test", ops };
  const first = await previewProposal(store, packages, { ...base, requestedGrants: [] });
  const proposal = { ...base, requestedGrants: first.newGrants };
  const preview = await previewProposal(store, packages, proposal);
  expect(preview.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const done = await commitProposal(store, packages, proposal, { proposalDigest: preview.proposalDigest });
  if (!done.ok) throw new Error(JSON.stringify(done.diagnostics));
  return done.revision;
};

/** A blank app, then the fixture's blocks, links and panels added one op at a time. */
const build = async (f: Fixture) => {
  const store = new MemoryRevisionStore();
  const appId = f.graph.appId;
  const blank = await createApp(store, packages, { schemaVersion: 1, appId, revision: 1, instances: {}, edges: [], layout: { panels: [] } });
  expect(blank.ok).toBe(true);
  const ops: PatchOp[] = [
    ...Object.entries(f.graph.instances).map(([id, i]): PatchOp => ({ op: "addInstance", id, package: i.package, ...(i.config ? { config: i.config } : {}) })),
    ...f.graph.edges.map((e): PatchOp => ({ op: "connect", id: e.id, from: `${e.from.instance}.${e.from.port}`, to: `${e.to.instance}.${e.to.port}` })),
    ...f.graph.layout.panels.map((p): PatchOp => ({ op: "addPanel", instance: p.instance, region: p.region })),
  ];
  const head = await save(store, appId, ops);
  const world = createWorld([f.schema]);
  world.createCollection(appId, f.collection, `${f.schema.id}@${f.schema.version}`, f.records);
  return { store, world, head };
};

const find = (world: ReturnType<typeof createWorld>, f: Fixture, field: string, v: unknown) =>
  world.records(f.graph.appId, f.collection).find((r) => r.values[field] === v)!;

describe("Acceptance A: a student planner from generic blocks", () => {
  it("lists, filters, sorts, counts, updates through a selector, refuses without permission, and survives a restart", async () => {
    const { store, world, head } = await build(planner);
    expect(head.graph.revision).toBe(2);

    let run = start(world, head.graph, { packages: new Map(packages) });
    await run.session.idle();
    expect(titles(run.session.input("table", "records"))).toEqual(["Lab report", "Essay"]);
    expect(value(run.session.input("leftShown", "value"))).toBe(2);
    run.stop();

    // Changing the filter is a new revision and a new session; changing it back is another.
    const english = await save(store, "planner", [{ op: "setConfig", id: "incomplete", config: { field: "subject", op: "eq", value: "English" } }]);
    run = start(world, english.graph, { packages: new Map(packages) });
    await run.session.idle();
    expect(titles(run.session.input("table", "records"))).toEqual(["Reading", "Essay"]);
    run.stop();
    const back = await save(store, "planner", [{ op: "setConfig", id: "incomplete", config: planner.graph.instances.incomplete!.config! }]);

    // Without the write permission the action fails, says why, and nothing pretends it worked.
    const lab = find(world, planner, "title", "Lab report");
    const readOnly = new Set([...approved(back.graph)].filter((g) => !g.startsWith("complete:") && !g.includes(":complete:")));
    run = start(world, back.graph, { packages: new Map(packages), grants: readOnly });
    await run.session.idle();
    await run.session.dispatch("pick", "selected", { id: lab.id });
    const denied = await run.session.dispatch("markDone", "press");
    expect(denied).toMatchObject({ ok: false, code: "GRANT_MISSING" });
    await run.session.idle();
    expect(find(world, planner, "title", "Lab report").values.completed).toBe(false);
    expect(value(run.session.input("leftShown", "value"))).toBe(2);
    run.stop();

    run = start(world, back.graph, { packages: new Map(packages) });
    await run.session.idle();
    await run.session.dispatch("pick", "selected", { id: lab.id });
    expect(await run.session.dispatch("markDone", "press")).toMatchObject({ ok: true, recordId: lab.id });
    await run.session.idle();
    expect(find(world, planner, "title", "Lab report").values.completed).toBe(true);
    expect(titles(run.session.input("table", "records"))).toEqual(["Essay"]);
    expect(value(run.session.input("leftShown", "value"))).toBe(1);
    // The pick followed the record out of the list: an explicit null, not a stale record.
    expect(value(run.session.output("pick", "selected"))).toBeNull();
    run.stop();

    // Restart: the stored head and the same data give the same app.
    const reopened = (await store.head("planner"))!;
    expect(reopened.id).toBe(back.id);
    run = start(world, reopened.graph, { packages: new Map(packages) });
    await run.session.idle();
    expect(titles(run.session.input("table", "records"))).toEqual(["Essay"]);
    expect(value(run.session.input("leftShown", "value"))).toBe(1);
    run.stop();
  });
});

describe("Acceptance B: a CRM from the same blocks", () => {
  it("shows leads newest first, details the pick, and promotes it", async () => {
    const { world, head } = await build(crm);
    const used = new Set(Object.values(head.graph.instances).map((i) => i.package));
    expect([...used].every((p) => packages.has(p))).toBe(true);

    const run = start(world, head.graph, { packages: new Map(packages) });
    await run.session.idle();
    expect(titles(run.session.input("table", "records"), "name")).toEqual(["Ada", "Linus"]);

    const ada = find(world, crm, "name", "Ada");
    await run.session.dispatch("pick", "selected", { id: ada.id });
    await run.session.idle();
    expect((value(run.session.input("detail", "record")) as { values: { company: string } }).values.company).toBe("Analytical");

    expect(await run.session.dispatch("go", "press")).toMatchObject({ ok: true });
    await run.session.idle();
    expect(find(world, crm, "name", "Ada").values.stage).toBe("active");
    expect(titles(run.session.input("table", "records"), "name")).toEqual(["Linus"]);
    run.stop();
  });
});
