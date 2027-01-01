import { useEffect, useState } from "react";
import type { Revision } from "@matter/runtime";
import { errorText, revisionHistory, revisionStore } from "./host";
import { packages } from "./builtins";
import { restoreRevision } from "./draft";
import { Backups } from "./Backups";
import { Cover } from "./bricks";

export const History = ({ head, onRestored }: { head: Revision; onRestored: (r: Revision) => void }) => {
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    revisionHistory(head.appId).then(setRevisions, (e) => setError(errorText(e)));
  }, [head]);

  const restore = async (r: Revision) => {
    setBusy(r.id);
    setError(null);
    try {
      const done = await restoreRevision(revisionStore, packages, head.appId, r);
      if (done.ok) onRestored(done.revision);
      else setError(done.error);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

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
