import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { resolveBlock, type Revision, type Session } from "@matter/runtime";
import { appLibrary, createBackup, errorText, exportWorkspace, packageHost, recovery, revisionStore, scopedHost } from "./host";
import { openApp, startApp, type AppSummary, type Template } from "./apps";
import { Library } from "./Library";
import { Backups } from "./Backups";
import { applyInstalled, packages } from "./builtins";
import type { Manifest } from "@matter/protocol";
import { BlockBoundary, Panel, type BlockProps } from "./blocks/shared";
import { Sources } from "./blocks/Sources";
import { PdfViewer } from "./blocks/PdfViewer";
import { Notes } from "./blocks/Notes";
import { Tasks } from "./blocks/Tasks";
import { Citations } from "./blocks/Citations";
import { declarativeView } from "./blocks/Declarative";
import { genericViews, inspectView } from "./blocks/Generic";
import { implementations, openSession } from "./runtime";
import { Catalogue } from "./Catalogue";
import { Compose } from "./Compose";
import { History } from "./History";
import { DataManager } from "./data/DataManager";
import { Assistant } from "./Assistant";
import { gridFor, panelsByRegion, REGIONS } from "./layout";

const handlers = new Map<string, ComponentType<BlockProps>>([
  ["sources", Sources],
  ["pdfViewer", PdfViewer],
  ["notes", Notes],
  ["tasks", Tasks],
  ["citations", Citations],
]);

// Built-in handlers by name; declarative entries get one of the app's fixed views. A block the
// session runs but that has nothing to draw shows what it's doing.
const blockFor = (m: Manifest): ComponentType<BlockProps> | undefined =>
  m.entry.type === "builtin" ? handlers.get(m.entry.handler) ?? genericViews.get(m.entry.handler) ?? inspectView : declarativeView(m.entry.view);

/** One live session per revision: a new revision, or leaving the app, disposes the old one. */
const useSession = (graph: Revision["graph"]) => {
  const [live, setLive] = useState<{ session: Session } | { error: string } | null>(null);
  useEffect(() => {
    let close: (() => void) | undefined;
    let gone = false;
    setLive(null);
    openSession(graph).then(
      (s) => (gone ? s.close() : ((close = s.close), setLive({ session: s.session }))),
      (e) => !gone && setLive({ error: errorText(e) }),
    );
    return () => {
      gone = true;
      close?.();
    };
  }, [graph]);
  return live;
};

type Boot =
  | { state: "loading" }
  | { state: "damaged"; problems: string[] }
  | { state: "library"; apps: AppSummary[]; note?: string }
  | { state: "broken"; error: string }
  | { state: "ready"; app: AppSummary; revision: Revision };

const LAST_APP = "matter.lastApp";

// Matter's shell knows apps, not any particular app: templates arrive as data from main.tsx.
export const App = ({ templates }: { templates: Template[] }) => {
  const [boot, setBoot] = useState<Boot>({ state: "loading" });

  const showLibrary = useCallback(async (note?: string) => {
    setBoot({ state: "library", apps: await appLibrary.list(), note });
  }, []);

  const open = useCallback(async (appId: string) => {
    setBoot({ state: "loading" });
    try {
      const opened = await openApp(revisionStore, packages, appId);
      if (!opened.ok) return setBoot({ state: "broken", error: opened.error });
      const app = (await appLibrary.list()).find((a) => a.id === appId);
      if (!app) return setBoot({ state: "broken", error: `there's no app ${appId}` });
      localStorage.setItem(LAST_APP, appId);
      setBoot({ state: "ready", app, revision: opened.revision });
    } catch (e) {
      setBoot({ state: "broken", error: errorText(e) });
    }
  }, []);

  const start = useCallback(async () => {
    setBoot({ state: "loading" });
    try {
      const health = await recovery.health();
      if (!health.ok) return setBoot({ state: "damaged", problems: health.problems });
      const skipped = applyInstalled(await packageHost.list());
      if (skipped.length) console.warn("skipped invalid installed packages:", skipped);
      const apps = await appLibrary.list();
      const first = startApp(apps, localStorage.getItem(LAST_APP));
      if (first) await open(first);
      else setBoot({ state: "library", apps });
    } catch (e) {
      setBoot({ state: "broken", error: errorText(e) });
    }
  }, [open]);

  // StrictMode runs effects twice in dev; start once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  if (boot.state === "loading") return <main className="splash"><p className="muted">Opening…</p></main>;
  if (boot.state === "damaged") {
    return (
      <main className="splash wide">
        <h1>Matter needs repair</h1>
        <ul className="error" role="alert">{boot.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        <p>Pick a backup to restore. Matter keeps the damaged copy as a backup too, so nothing is thrown away.</p>
        <Backups intro="Newest first." />
      </main>
    );
  }
  if (boot.state === "broken") {
    return (
      <main className="splash">
        <h1>Something's wrong</h1>
        <p className="error" role="alert">{boot.error}</p>
        <p className="muted">Your records haven't been changed.</p>
        <div className="row">
          <button onClick={start}>Try again</button>
          <button onClick={() => void showLibrary()}>All apps</button>
        </div>
      </main>
    );
  }
  if (boot.state === "library") {
    return <Library apps={boot.apps} templates={templates} note={boot.note} onOpen={open} onChanged={showLibrary} />;
  }
  return (
    <Workspace
      key={boot.app.id}
      name={boot.app.name}
      revision={boot.revision}
      onChanged={(revision) => setBoot({ ...boot, revision })}
      onLibrary={() => {
        localStorage.removeItem(LAST_APP);
        void showLibrary();
      }}
    />
  );
};

type Mode = "app" | "data" | "compose" | "history" | "catalogue";

type WorkspaceProps = { name: string; revision: Revision; onChanged: (r: Revision) => void; onLibrary: () => void };

const Workspace = ({ name, revision, onChanged, onLibrary }: WorkspaceProps) => {
  const { graph } = revision;
  const live = useSession(graph);
  const session = live && "session" in live ? live.session : null;
  const hosts = useMemo(
    () => new Map(Object.keys(graph.instances).map((id) => [id, scopedHost(graph.appId, id)] as const)),
    [graph],
  );
  const regions = useMemo(() => panelsByRegion(graph), [graph]);
  const [mode, setMode] = useState<Mode>("app");
  const [helping, setHelping] = useState(false);
  // Bumped after an install so views re-read the package index.
  const [, setInstalls] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (label: string, job: () => Promise<string | null>) => {
    setBusy(label);
    try {
      const said = await job();
      if (said) setStatus(said);
    } catch (e) {
      setStatus(`${label} failed: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const backup = () => run("Backup", async () => {
    const r = await createBackup();
    return `Backed up ${r.records} records and ${r.assets} files, and checked the copy.`;
  });
  const exportAll = () => run("Export", async () => {
    const r = await exportWorkspace(graph.appId);
    return r && `Exported ${r.records} records and ${r.assets} files to ${r.path}`;
  });
  const saved = (r: Revision) => {
    onChanged(r);
    setMode("app");
    setStatus(`Saved revision ${r.graph.revision}.`);
  };

  const tab = (m: Mode, label: string) => (
    <button className={`tab${mode === m ? " on" : ""}`} aria-pressed={mode === m} onClick={() => setMode(m)}>{label}</button>
  );

  return (
    <div className={`shell${helping ? " with-assistant" : ""}`}>
      <nav className="rail" aria-label="Workspace">
        <p className="brand">matter.</p>
        <button className="link app-switch" onClick={onLibrary}>← All apps</button>
        <p className="app-name">{name}</p>
        <p className="muted small">Revision {graph.revision}</p>
        <div className="tabs">
          {tab("app", "Workspace")}
          {tab("data", "Data")}
          {tab("compose", "Compose")}
          {tab("history", "History")}
          {tab("catalogue", "Catalogue")}
          <button className={`tab${helping ? " on" : ""}`} aria-pressed={helping} onClick={() => setHelping((h) => !h)}>Assistant</button>
        </div>
        <div className="rail-foot">
          <button onClick={exportAll} disabled={busy !== null}>{busy === "Export" ? "Exporting…" : "Export"}</button>
          <button onClick={backup} disabled={busy !== null}>{busy === "Backup" ? "Backing up…" : "Back up"}</button>
          {status && <p className="small" role="status">{status}</p>}
        </div>
      </nav>
      {mode === "data" ? (
        <DataManager head={revision} onSaved={(r) => { onChanged(r); setStatus(`Saved revision ${r.graph.revision}.`); }} />
      ) : mode === "compose" ? (
        <Compose head={revision} session={session} onSaved={saved} />
      ) : mode === "catalogue" ? (
        <Catalogue head={revision} onChanged={() => setInstalls((n) => n + 1)} />
      ) : mode === "history" ? (
        <History head={revision} onRestored={saved} />
      ) : regions.size === 0 ? (
        <div className="splash">
          <h2>This app is empty</h2>
          <p className="muted">Add blocks in Compose, or install more from the Catalogue.</p>
          <button className="primary" onClick={() => setMode("compose")}>Open Compose</button>
        </div>
      ) : live === null ? (
        <div className="splash"><p className="muted">Starting…</p></div>
      ) : "error" in live ? (
        <div className="splash"><p className="error" role="alert">This app couldn't start: {live.error}</p></div>
      ) : (
        <div className="workspace" style={gridFor(new Set(regions.keys()))}>
          {session!.problems.length > 0 && (
            <p className="error banner" role="alert">{session!.problems.map((p) => p.message).join(" ")}</p>
          )}
          {REGIONS.filter((r) => regions.has(r)).map((region) => (
            <div key={region} className={`region region-${region}`}>
              {regions.get(region)!.map((id) => {
                const instance = graph.instances[id];
                const manifest = instance && packages.get(instance.package);
                const Block = manifest && blockFor(manifest);
                const host = hosts.get(id);
                const resolved = instance ? resolveBlock(packages, implementations, instance.package) : undefined;
                return (
                  <div key={id} className="slot">
                    {manifest && Block && host && session!.has(id) ? (
                      <BlockBoundary title={manifest.title}>
                        <Block instanceId={id} title={manifest.title} manifestId={manifest.id} config={instance.config ?? {}} session={session!} host={host} />
                      </BlockBoundary>
                    ) : (
                      <Panel title={id}>
                        <div className="empty">
                          <p>{resolved && !resolved.ok ? resolved.message : `${instance?.package ?? id} can't run here.`}</p>
                          <p className="muted">Its settings and data are kept until it's back.</p>
                        </div>
                      </Panel>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {helping && <Assistant head={revision} onSaved={saved} onClose={() => setHelping(false)} />}
    </div>
  );
};
