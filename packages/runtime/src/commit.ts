// Preview and commit of change proposals (blueprint section 20). The agent can build and
// preview proposals; only `commitProposal` with a user approval changes the live graph.
import { digest, validateGraph, type Diagnostic, type Graph, type PackageIndex } from "@matter/protocol";
import { applyPatch, type PatchOp } from "./patch.js";
import { RevisionConflict, type Grant, type Revision, type RevisionStore } from "./store.js";
import { hostGrants } from "./access.js";

export type Proposal = {
  proposalId: string;
  appId: string;
  baseRevision: number;
  reason: string;
  ops: PatchOp[];
  requestedGrants: Grant[];
};

export type Approval = { proposalDigest: string };

export type Preview = {
  ok: boolean;
  diagnostics: Diagnostic[];
  proposalDigest: string;
  graph?: Graph;
  newGrants: Grant[]; // what the user is being asked to allow
  // The same, as the host will key and describe it: which package reaches which collection, and
  // which bindings. Includes access that changes scope without a new block grant.
  newAccess: Grant[];
};

export type CommitResult = { ok: true; revision: Revision } | { ok: false; diagnostics: Diagnostic[] };

const error = (code: string, message: string): Diagnostic => ({ code, severity: "error", message });

// Grants survive only for instances still in the graph; re-adding a block asks again.
const checkGrants = (graph: Graph, required: { instance: string; capability: string }[], held: ReadonlySet<Grant>, requested: readonly Grant[]) => {
  const needed = new Set(required.map((r) => `${r.instance}:${r.capability}`));
  const kept = new Set([...held].filter((g) => needed.has(g) && graph.instances[g.split(":")[0]!]));
  const missing = [...needed].filter((g) => !kept.has(g));
  const diagnostics: Diagnostic[] = [];
  for (const g of missing) {
    if (!requested.includes(g)) diagnostics.push(error("GRANT_MISSING", `${g} is required but was not requested`));
  }
  // Permission minimization: a proposal may not ask for more than the graph needs.
  for (const g of requested) {
    if (!needed.has(g)) diagnostics.push(error("GRANT_EXCESS", `${g} was requested but nothing needs it`));
  }
  return { diagnostics, missing, grants: new Set([...kept, ...missing]) };
};

const build = async (store: RevisionStore, packages: PackageIndex, p: Proposal) => {
  const head = await store.head(p.appId);
  if (!head) return { diagnostics: [error("APP_NOT_FOUND", `no app ${p.appId}`)] };
  if (head.graph.revision !== p.baseRevision) {
    return {
      head,
      diagnostics: [error("REVISION_CONFLICT", `proposal is based on revision ${p.baseRevision}; head is ${head.graph.revision}`)],
    };
  }
  // An installed graph may hold a block whose package went away; a change may not add one.
  const unknown = p.ops.flatMap((op) => (op.op === "addInstance" && !packages.has(op.package) ? [error("PACKAGE_UNRESOLVED", `can't add ${op.id}: no block ${op.package} is installed`)] : []));
  if (unknown.length) return { head, diagnostics: unknown };
  const patched = applyPatch(head.graph, p.ops);
  if (!patched.ok) return { head, diagnostics: patched.diagnostics };
  const graph = { ...patched.graph, revision: head.graph.revision + 1 };
  const v = validateGraph(graph, packages);
  const held = await store.grants(p.appId);
  const grants = checkGrants(graph, v.required, held, p.requestedGrants);
  const newAccess = hostGrants(graph, [...grants.grants]).filter((g) => g.startsWith("@") && !held.has(g));
  return { head, graph, grants, newAccess, diagnostics: [...v.diagnostics, ...grants.diagnostics] };
};

const hasErrors = (ds: Diagnostic[]) => ds.some((d) => d.severity === "error");

export const previewProposal = async (store: RevisionStore, packages: PackageIndex, p: Proposal): Promise<Preview> => {
  const b = await build(store, packages, p);
  return {
    ok: !hasErrors(b.diagnostics),
    diagnostics: b.diagnostics,
    proposalDigest: await digest(p),
    graph: b.graph,
    newGrants: b.grants?.missing ?? [],
    newAccess: b.newAccess ?? [],
  };
};

const writeRevision = async (
  store: RevisionStore,
  head: Revision,
  graph: Graph,
  grants: ReadonlySet<Grant>,
  author: Revision["author"],
  reason: string,
): Promise<CommitResult> => {
  const revision: Revision = {
    id: crypto.randomUUID(),
    appId: head.appId,
    parentId: head.id,
    graph,
    digest: await digest(graph),
    author,
    reason,
    createdAt: new Date().toISOString(),
  };
  try {
    await store.commit(revision, head.id, grants);
  } catch (e) {
    if (e instanceof RevisionConflict) return { ok: false, diagnostics: [error(e.code, e.message)] };
    throw e;
  }
  return { ok: true, revision };
};

export const commitProposal = async (
  store: RevisionStore,
  packages: PackageIndex,
  p: Proposal,
  approval: Approval,
): Promise<CommitResult> => {
  // Approval binds to the exact proposal: any edit after approval invalidates it.
  if ((await digest(p)) !== approval.proposalDigest) {
    return { ok: false, diagnostics: [error("APPROVAL_MISMATCH", "proposal changed after approval")] };
  }
  const b = await build(store, packages, p);
  if (hasErrors(b.diagnostics) || !b.head || !b.graph || !b.grants) return { ok: false, diagnostics: b.diagnostics };
  return writeRevision(store, b.head, b.graph, b.grants.grants, "user", p.reason);
};

export const createApp = async (store: RevisionStore, packages: PackageIndex, graph: Graph, approvedGrants: Grant[] = []) => {
  const v = validateGraph(graph, packages);
  const grants = checkGrants(graph, v.required, new Set(), approvedGrants);
  const diagnostics = [...v.diagnostics, ...grants.diagnostics];
  if (hasErrors(diagnostics) || graph.revision !== 1) {
    if (graph.revision !== 1) diagnostics.push(error("GRAPH_INVALID", "a new app starts at revision 1"));
    return { ok: false as const, diagnostics };
  }
  const revision: Revision = {
    id: crypto.randomUUID(),
    appId: graph.appId,
    parentId: null,
    graph,
    digest: await digest(graph),
    author: "system",
    reason: "create app",
    createdAt: new Date().toISOString(),
  };
  try {
    await store.commit(revision, null, grants.grants);
  } catch (e) {
    if (e instanceof RevisionConflict) return { ok: false as const, diagnostics: [error("APP_EXISTS", `${graph.appId} already exists`)] };
    throw e;
  }
  return { ok: true as const, revision };
};

// Rollback writes a new revision with the old graph, so history is never rewritten.
// Graph rollback never touches records: they live in collections, not in the graph.
export const rollback = async (
  store: RevisionStore,
  packages: PackageIndex,
  appId: string,
  toRevisionId: string,
  approvedGrants: Grant[] = [],
): Promise<CommitResult> => {
  const head = await store.head(appId);
  const target = await store.get(toRevisionId);
  if (!head || !target || target.appId !== appId) {
    return { ok: false, diagnostics: [error("REVISION_NOT_FOUND", `no revision ${toRevisionId} for ${appId}`)] };
  }
  const graph = { ...target.graph, revision: head.graph.revision + 1 };
  const v = validateGraph(graph, packages);
  const grants = checkGrants(graph, v.required, await store.grants(appId), approvedGrants);
  const diagnostics = [...v.diagnostics, ...grants.diagnostics];
  if (hasErrors(diagnostics)) return { ok: false, diagnostics };
  return writeRevision(store, head, graph, grants.grants, "user", `rollback to revision ${target.graph.revision}`);
};
