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
  head(appId: string): Promise<Revision | undefined>;
  get(id: string): Promise<Revision | undefined>;
  grants(appId: string): Promise<ReadonlySet<Grant>>;
  // Atomic compare-and-set: rejects with RevisionConflict unless the head is still `expectedHeadId`.
  // The store may also refuse new grants (the desktop host asks the user natively).
  commit(revision: Revision, expectedHeadId: string | null, grants: ReadonlySet<Grant>): Promise<void>;
}

// shortcut: in-memory only; the SQLite store behind Tauri IPC replaces it in Phase 2.
export class MemoryRevisionStore implements RevisionStore {
  private revisions = new Map<string, Revision>();
  private heads = new Map<string, string>();
  private grantSets = new Map<string, ReadonlySet<Grant>>();

  async head(appId: string) {
    const id = this.heads.get(appId);
    return id ? this.get(id) : undefined;
  }

  // Clones so callers can't mutate committed history.
  async get(id: string) {
    const r = this.revisions.get(id);
    return r && structuredClone(r);
  }

  async grants(appId: string) {
    return this.grantSets.get(appId) ?? new Set<Grant>();
  }

  history(appId: string): Revision[] {
    const out: Revision[] = [];
    const id = this.heads.get(appId);
    for (let r = id ? this.revisions.get(id) : undefined; r; r = r.parentId ? this.revisions.get(r.parentId) : undefined) {
      out.push(structuredClone(r));
    }
    return out;
  }

  async commit(revision: Revision, expectedHeadId: string | null, grants: ReadonlySet<Grant>) {
    if ((this.heads.get(revision.appId) ?? null) !== expectedHeadId) {
      throw new RevisionConflict(`head of ${revision.appId} moved; expected ${expectedHeadId}`);
    }
    this.revisions.set(revision.id, structuredClone(revision));
    this.heads.set(revision.appId, revision.id);
    this.grantSets.set(revision.appId, new Set(grants));
  }
}
