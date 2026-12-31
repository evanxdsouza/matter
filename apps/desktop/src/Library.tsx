import { useState } from "react";
import { blankGraph, createAppFromGraph, graphFromTemplate, newAppId, type AppSummary, type Template } from "./apps";
import { packages } from "./builtins";
import { appLibrary, errorText, isHostError, revisionStore } from "./host";

type Props = {
  apps: AppSummary[];
  templates: Template[];
  note?: string;
  onOpen: (appId: string) => void;
  onChanged: (note?: string) => Promise<void>;
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "never saved");

export const Library = ({ apps, templates, note, onOpen, onChanged }: Props) => {
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not created: its blocks need the access you declined." : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // The host asks natively for any access the new app's blocks declare; a blank app asks for none.
  const create = (fallbackName: string, template?: Template) =>
    run(async () => {
      const id = newAppId();
      await createAppFromGraph(revisionStore, packages, template ? graphFromTemplate(template, id) : blankGraph(id));
      await appLibrary.rename(id, name.trim() || fallbackName);
      setName("");
      onOpen(id);
    });

  const rename = (id: string, to: string) =>
    run(async () => {
      await appLibrary.rename(id, to);
      setRenaming(null);
      await onChanged();
    });

  const remove = (app: AppSummary) =>
    run(async () => {
      if (await appLibrary.remove(app.id)) await onChanged(`Deleted ${app.name}. A backup was made first.`);
    });

  return (
    <main className="library">
      <header>
        <p className="brand">matter.</p>
        <h1>Your apps</h1>
      </header>
      {note && <p className="small" role="status">{note}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {apps.length === 0 ? (
        <p className="muted">No apps yet. Start one below: empty, or from a template.</p>
      ) : (
        <ul className="revisions app-list">
          {apps.map((app) => (
            <li key={app.id}>
              {renaming?.id === app.id ? (
                <form
                  className="rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void rename(app.id, renaming.name);
                  }}
                >
                  <input aria-label={`New name for ${app.name}`} value={renaming.name} autoFocus maxLength={80} onChange={(e) => setRenaming({ id: app.id, name: e.target.value })} />
                  <button className="primary" disabled={busy || !renaming.name.trim()}>Save</button>
                  <button type="button" onClick={() => setRenaming(null)}>Cancel</button>
                </form>
              ) : (
                <>
                  <button className="app-open" onClick={() => onOpen(app.id)} disabled={busy}>
                    <strong>{app.name}</strong>
                    <span className="muted small">Revision {app.revision ?? 0} · {when(app.updatedAt)}</span>
                  </button>
                  <div className="row">
                    <button onClick={() => setRenaming({ id: app.id, name: app.name })} disabled={busy}>Rename</button>
                    <button onClick={() => remove(app)} disabled={busy}>Delete</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="new-app">
        <h2>New app</h2>
        <input aria-label="Name for the new app" placeholder="Name (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <ul className="templates">
          <li>
            <button onClick={() => create("Untitled app")} disabled={busy}>
              <strong>Blank</strong>
              <span className="muted small">No blocks. Build it in Compose.</span>
            </button>
          </li>
          {templates.map((t) => (
            <li key={t.id}>
              <button onClick={() => create(t.name, t)} disabled={busy}>
                <strong>{t.name}</strong>
                <span className="muted small">{t.description}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
};
