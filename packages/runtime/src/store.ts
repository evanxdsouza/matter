import type { Graph } from "@matter/protocol";

export type Revision = {
  id: string;
  appId: string;
  parentId: string | null;
  graph: Graph; // graph.revision is the human-facing number
  digest: string;
  author: "user" | "agent" | "system";
  reason: string;
  createdAt: string;
};

// A grant is "instanceId:capability" for now; resource scoping arrives with collections (Phase 2).
export type Grant = string;

export class RevisionConflict extends Error {
  readonly code = "REVISION_CONFLICT";
}

export interface RevisionStore {
  head(appId: string): Revision | undefined;
  get(id: string): Revision | undefined;
  grants(appId: string): ReadonlySet<Grant>;
  // Atomic compare-and-set: throws RevisionConflict unless the head is still `expectedHeadId`.
  commit(revision: Revision, expectedHeadId: string | null, grants: ReadonlySet<Grant>): void;
}

// shortcut: in-memory only; the SQLite store behind Tauri IPC replaces it in Phase 2.
export class MemoryRevisionStore implements RevisionStore {
  private revisions = new Map<string, Revision>();
  private heads = new Map<string, string>();
  private grantSets = new Map<string, ReadonlySet<Grant>>();

  head(appId: string) {
    const id = this.heads.get(appId);
    return id ? this.get(id) : undefined;
  }

  // Clones so callers can't mutate committed history.
  get(id: string) {
    const r = this.revisions.get(id);
    return r && structuredClone(r);
  }

  grants(appId: string) {
    return this.grantSets.get(appId) ?? new Set<Grant>();
  }

  history(appId: string): Revision[] {
    const out: Revision[] = [];
    for (let r = this.head(appId); r; r = r.parentId ? this.revisions.get(r.parentId) : undefined) out.push(r);
    return out;
  }

  commit(revision: Revision, expectedHeadId: string | null, grants: ReadonlySet<Grant>) {
    if ((this.heads.get(revision.appId) ?? null) !== expectedHeadId) {
      throw new RevisionConflict(`head of ${revision.appId} moved; expected ${expectedHeadId}`);
    }
    this.revisions.set(revision.id, structuredClone(revision));
    this.heads.set(revision.appId, revision.id);
    this.grantSets.set(revision.appId, new Set(grants));
  }
}
