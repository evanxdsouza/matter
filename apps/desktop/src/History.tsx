import { useEffect, useState } from "react";
import type { Revision } from "@matter/runtime";
import { errorText, revisionHistory, revisionStore } from "./host";
import { packages } from "./builtins";
import { restoreRevision } from "./draft";
import { Backups } from "./Backups";
import { Cover } from "./bricks";
import { useEdition } from "./edition";

export const History = ({ head, onRestored }: { head: Revision; onRestored: (r: Revision) => void }) => {
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    revisionHistory(head.appId).then(setRevisions, (e) => setError(errorText(e)));
  }, [head]);

  const run = async (id: string, job: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const restore = (r: Revision) =>
    run(r.id, async () => {
      const done = await restoreRevision(revisionStore, packages, head.appId, r);
      if (!done.ok) throw new Error(done.error);
      onRestored(done.revision);
    });
  const notes = useEdition().useHistory({ head, busy, run, fail: (e) => setError(errorText(e)), onRestored });

  return (
    <div className="page">
      <h2>History</h2>
      <p className="muted">Each saved layout change. Restoring adds a new revision, so you can always come back. The records in your blocks aren't affected.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!revisions ? (
        <p className="muted">Loading…</p>
      ) : (
        <ol className="revisions">
          {revisions.map((r) => (
            <li key={r.id}>
              <Cover graph={r.graph} />
              <div>
                <strong>Revision {r.graph.revision}</strong> <span className="muted">· {r.reason}</span>
                <p className="muted small">
                  {new Date(r.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · by {r.author} · {Object.keys(r.graph.instances).length} blocks, {r.graph.edges.length} links
                </p>
                {notes(r)}
              </div>
              {r.id === head.id ? (
                <span className="badge">Current</span>
              ) : (
                <button onClick={() => restore(r)} disabled={busy !== null}>{busy === r.id ? "Restoring…" : "Restore"}</button>
              )}
            </li>
          ))}
        </ol>
      )}
      <Backups />
    </div>
  );
};
