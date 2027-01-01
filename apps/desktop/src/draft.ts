// The editor's model: a draft is the live head plus a list of patch ops. Saving goes through
// the same preview → approve → commit path an AI proposal will (blueprint sections 19–20).
import { configDefaults, validateGraph, type Diagnostic, type Graph, type Manifest, type PackageIndex } from "@matter/protocol";
import { applyPatch, commitProposal, previewProposal, rollback, type PatchOp, type Preview, type Proposal, type Revision, type RevisionStore } from "@matter/runtime";

export const draftOf = (head: Graph, ops: readonly PatchOp[], packages: PackageIndex) => {
  const patched = applyPatch(head, ops);
  if (!patched.ok) return { graph: head, diagnostics: patched.diagnostics, badEdges: new Set<number>() };
  const v = validateGraph(patched.graph, packages);
  const badEdges = new Set(
    v.diagnostics.flatMap((d) => {
      const m = d.severity === "error" && d.path?.match(/^\/edges\/(\d+)/);
      return m ? [Number(m[1])] : [];
    }),
  );
  return { graph: patched.graph, diagnostics: v.diagnostics, badEdges };
};

// Links that close a loop, such as a saved form resetting itself.
const loopsIn = (graph: Graph) => {
  const loops = new Set<string>();
  const seen = new Map<string, "open" | "done">();
  const walk = (id: string) => {
    seen.set(id, "open");
    for (const e of graph.edges) {
      if (e.from.instance !== id) continue;
      const to = seen.get(e.to.instance);
      if (to === "open") loops.add(e.id);
      else if (!to) walk(e.to.instance);
    }
    seen.set(id, "done");
  };
  const fed = new Set(graph.edges.map((e) => e.to.instance));
  const ids = Object.keys(graph.instances);
  for (const id of [...ids.filter((i) => !fed.has(i)), ...ids]) if (!seen.has(id)) walk(id);
  return loops;
};

// Columns by longest path from a source, so data flows left to right. Loops don't push blocks along.
export const autoLayout = (graph: Graph) => {
  const ids = Object.keys(graph.instances);
  const loops = loopsIn(graph);
  const onward = graph.edges.filter((e) => !loops.has(e.id));
  const depth = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    for (const e of onward) {
      const d = (depth.get(e.from.instance) ?? 0) + 1;
      if (depth.has(e.to.instance) && d > depth.get(e.to.instance)!) depth.set(e.to.instance, d);
    }
  }
  const rows = new Map<number, number>();
  return new Map(
    ids.map((id) => {
      const col = depth.get(id)!;
      const row = rows.get(col) ?? 0;
      rows.set(col, row + 1);
      return [id, { x: col * 300, y: row * 190 }] as const;
    }),
  );
};

export const freshId = (graph: Graph, base: string) => {
  if (!graph.instances[base]) return base;
  let n = 2;
  while (graph.instances[`${base}${n}`]) n++;
  return `${base}${n}`;
};

export const plain = (ds: Diagnostic[]) => ds.filter((d) => d.severity === "error").map((d) => d.message).join("; ");

export type SaveResult = { ok: true; revision: Revision } | { ok: false; error: string };

// Asks only for grants the new graph needs and doesn't hold; the host's native dialog does the asking.
export const prepareProposal = async (store: RevisionStore, packages: PackageIndex, head: Revision, ops: PatchOp[], reason: string) => {
  const base = { proposalId: crypto.randomUUID(), appId: head.appId, baseRevision: head.graph.revision, reason, ops };
  const first = await previewProposal(store, packages, { ...base, requestedGrants: [] });
  const proposal: Proposal = { ...base, requestedGrants: first.newGrants };
  return { proposal, preview: await previewProposal(store, packages, proposal) };
};

export const approve = async (store: RevisionStore, packages: PackageIndex, proposal: Proposal, preview: Preview): Promise<SaveResult> => {
  const done = await commitProposal(store, packages, proposal, { proposalDigest: preview.proposalDigest });
  return done.ok ? done : { ok: false, error: plain(done.diagnostics) };
};

export const saveDraft = async (store: RevisionStore, packages: PackageIndex, head: Revision, ops: PatchOp[], reason: string): Promise<SaveResult> => {
  const { proposal, preview } = await prepareProposal(store, packages, head, ops, reason);
  if (!preview.ok) return { ok: false, error: plain(preview.diagnostics) };
  return approve(store, packages, proposal, preview);
};

export const restoreRevision = async (store: RevisionStore, packages: PackageIndex, appId: string, target: Revision): Promise<SaveResult> => {
  const needed = validateGraph(target.graph, packages).required.map((r) => `${r.instance}:${r.capability}`);
  const done = await rollback(store, packages, appId, target.id, needed);
  return done.ok ? done : { ok: false, error: plain(done.diagnostics) };
};

// A new block starts with its package's declared defaults, nothing borrowed from a template.
export const defaultConfig = (manifest: Manifest | undefined) => (manifest ? configDefaults(manifest) : undefined);

/** Newer versions of a block's own package, newest first. Contracts never change in place, so moving is a choice. */
export const upgradesFor = (packageKey: string, packages: PackageIndex) => {
  const [id, version] = packageKey.split("@") as [string, string];
  const parts = (v: string) => v.split(".").map(Number);
  const newer = (a: string, b: string) => { const [x, y] = [parts(a), parts(b)]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!; return false; };
  return [...packages.values()].filter((m) => m.id === id && newer(m.version, version)).map((m) => m.version).sort((a, b) => (newer(a, b) ? -1 : 1));
};

/** Moves one block to another version of its package, keeping its id, settings, panel and links. */
export const upgradeOps = (graph: Graph, id: string, version: string): PatchOp[] => {
  const inst = graph.instances[id]!;
  const panel = graph.layout.panels.find((p) => p.instance === id);
  const links = graph.edges.filter((e) => e.from.instance === id || e.to.instance === id);
  return [
    { op: "removeInstance", id },
    { op: "addInstance", id, package: `${inst.package.split("@")[0]}@${version}`, ...(inst.config ? { config: inst.config } : {}) },
    ...(panel ? [{ op: "addPanel", instance: id, region: panel.region } as const] : []),
    ...links.map((e): PatchOp => ({ op: "connect", id: e.id, from: `${e.from.instance}.${e.from.port}`, to: `${e.to.instance}.${e.to.port}` })),
  ];
};
