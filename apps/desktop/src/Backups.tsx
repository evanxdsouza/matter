import { useEffect, useState } from "react";
import { errorText, recovery, type BackupInfo } from "./host";

const when = (b: BackupInfo) => new Date(b.createdAt * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const kind = (b: BackupInfo) => (b.automatic ? "automatic" : b.name.endsWith("-before-restore") ? "saved before a restore" : "manual");

// After a restore the whole renderer reloads: every view's state is from the old store.
export const Backups = ({ intro }: { intro?: string }) => {
  const [list, setList] = useState<BackupInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    recovery.backups().then(setList, (e) => setError(errorText(e)));
  }, []);

  const restore = async (b: BackupInfo) => {
    setBusy(true);
    setError(null);
    try {
      if (await recovery.restore(b.name)) window.location.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="backups">
      <h3>Backups</h3>
      <p className="muted small">{intro ?? "Matter backs up once a day and keeps the last seven automatic backups. Restoring saves your current workspace first, so you can undo it."}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!list ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="muted small">No backups yet.</p>
      ) : (
        <ol className="revisions">
          {list.map((b) => (
            <li key={b.name}>
              <div>
                <strong>{when(b)}</strong> <span className="muted small">· {kind(b)}</span>
                <p className="muted small">{b.records ?? "?"} records</p>
              </div>
              <button onClick={() => restore(b)} disabled={busy}>Restore</button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
};
