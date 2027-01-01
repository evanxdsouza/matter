import { useEffect, useState } from "react";
import { changesBetween, undoChange, type HostChange, type HostReport, type Revision } from "@matter/runtime";
import { errorText, evolutionHost, isHostError, revisionHistory, revisionStore, type PastEvolution } from "./host";
import { packages } from "./builtins";
import { restoreRevision } from "./draft";
import { Backups } from "./Backups";
import { Cover } from "./bricks";

export const History = ({ head, onRestored }: { head: Revision; onRestored: (r: Revision) => void }) => {
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [evolutions, setEvolutions] = useState<PastEvolution[]>([]);
  const [undoing, setUndoing] = useState<{ id: string; change: HostChange; report: HostReport; lines: string[] } | null>(null);

  useEffect(() => {
    setUndoing(null);
    Promise.all([revisionHistory(head.appId), evolutionHost.history(head.appId)]).then(
      ([r, e]) => (setEvolutions(e), setRevisions(r)),
      (e) => setError(errorText(e)),
    );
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

  const attempt = async (id: string, job: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not undone: going back needs access you said no to." : errorText(e));
    } finally {
      setBusy(null);
    }
  };
  // Works out the way back and has the host check it; nothing is saved until the person says so.
  const look = (e: PastEvolution) =>
    attempt(e.id, async () => {
      const [before, after] = await Promise.all([revisionStore.get(e.beforeId), revisionStore.get(e.afterId)]);
      if (!before || !after) throw new Error("the versions on either side of that change are gone");
      const back = undoChange(head, before.graph, after.graph, packages, e);
      if (!back.ok) throw new Error(`This can't be undone by itself, because later changes build on it: ${back.inTheWay.join("; ")}. You can still restore the version before it, which also takes back everything since.`);
      setUndoing({ id: e.id, change: back.change, report: await evolutionHost.check(back.change), lines: changesBetween(head.graph, back.change.graph, packages).changes.map((c) => c.text) });
    });
  const undo = () => undoing && attempt(undoing.id, async () => onRestored(await evolutionHost.apply(undoing.change, undoing.report.seal)));

  return (
    <div className="page">
      <h2>History</h2>
      <p className="muted">Each saved layout change. Restoring adds a new revision, so you can always come back. The records in your blocks aren't affected.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!revisions ? (
        <p className="muted">Loading…</p>
      ) : (
        <ol className="revisions">
          {revisions.map((r) => {
            const e = evolutions.find((x) => x.afterId === r.id);
            return (
            <li key={r.id}>
              <Cover graph={r.graph} />
              <div>
                <strong>Revision {r.graph.revision}</strong> <span className="muted">· {r.reason}</span>
                <p className="muted small">
                  {new Date(r.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · by {r.author} · {Object.keys(r.graph.instances).length} blocks, {r.graph.edges.length} links
                </p>
                {e && (
                  <details>
                    <summary className="small">{e.undoes ? "Took back an earlier change" : e.undone ? "Evolved, then undone" : "Evolved"}</summary>
                    <p className="small"><b>Asked:</b> {e.request}</p>
                    {e.installs.length > 0 && <p className="small"><b>Brought:</b> {e.installs.join(", ")}</p>}
                    {e.lists.length > 0 && <p className="small"><b>New lists:</b> {e.lists.join(", ")}</p>}
                    {e.access.length > 0 && <p className="small"><b>New access:</b> {e.access.join("; ")}</p>}
                    {e.drops.length > 0 && <p className="small"><b>Access given up:</b> {e.drops.join("; ")}</p>}
                    {e.tests.length > 0 && <p className="small"><b>Checks passed then:</b> {e.tests.filter((t) => t.ok).length} of {e.tests.length}</p>}
                    {!e.undone && undoing?.id !== e.id && <button onClick={() => void look(e)} disabled={busy !== null}>{busy === e.id ? "Looking…" : "Undo just this"}</button>}
                    {undoing?.id === e.id && (
                      <div className="review">
                        <p>Everything else you've changed since stays, and so do your entries.</p>
                        <ul className="small">{[...undoing.lines, ...undoing.report.access.map((a) => `It will ask to ${a}.`)].map((l, i) => <li key={i}>{l}</li>)}</ul>
                        <div className="review-actions"><button className="primary" onClick={() => void undo()} disabled={busy !== null}>Undo it</button><button onClick={() => setUndoing(null)}>Keep it</button></div>
                      </div>
                    )}
                  </details>
                )}
              </div>
              {r.id === head.id ? (
                <span className="badge">Current</span>
              ) : (
                <button onClick={() => restore(r)} disabled={busy !== null}>{busy === r.id ? "Restoring…" : "Restore"}</button>
              )}
            </li>
            );
          })}
        </ol>
      )}
      <Backups />
    </div>
  );
};
