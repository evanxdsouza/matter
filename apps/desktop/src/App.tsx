import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { troubles, type Revision, type Trouble } from "@matter/runtime";
import { appLibrary, createBackup, dataHost, errorText, exportWorkspace, packageHost, recovery, revisionStore } from "./host";
import { openApp, startApp, type AppSummary, type Template } from "./apps";
import { Library } from "./Library";
import { Backups } from "./Backups";
import { applyInstalled, packages } from "./builtins";
import { AppView, useSession } from "./AppView";
import { Catalogue } from "./Catalogue";
import { usesData } from "./apps";
import { Workshop } from "./studio/Workshop";
import { Change } from "./Change";
import { Compose } from "./Compose";
import { Evolve, EvolveTab, type Running } from "./Evolve";
import { History } from "./History";
import { DataManager } from "./data/DataManager";
import { Assistant } from "./Assistant";
import { Cover } from "./bricks";
import { Icon } from "./icons";
import { Tour, STEPS, type Mode } from "./Tour";
import { Welcome, type Profile } from "./Welcome";

type Boot =
  | { state: "loading" }
  | { state: "damaged"; problems: string[] }
  | { state: "library"; apps: AppSummary[]; note?: string }
  | { state: "workshop" }
  | { state: "broken"; error: string }
  | { state: "ready"; app: AppSummary; revision: Revision; way?: "blocks" | "describe" };

const LAST_APP = "matter.lastApp";
const PROFILE = "matter.profile";
// Set at sign-up, cleared when the tutorial is finished or closed.
const TOUR_DUE = "matter.tourDue";

const savedProfile = (): Profile | null => JSON.parse(localStorage.getItem(PROFILE) ?? "null");

// Matter's shell knows apps, not any particular app: templates arrive as data from main.tsx.
export const App = ({ templates }: { templates: Template[] }) => {
  const [boot, setBoot] = useState<Boot>({ state: "loading" });
  const [profile, setProfile] = useState(savedProfile);
  const saveProfile = (p: Profile) => {
    localStorage.setItem(PROFILE, JSON.stringify(p));
    setProfile(p);
  };

  const showLibrary = useCallback(async (note?: string) => {
    setBoot({ state: "library", apps: await appLibrary.list(), note });
  }, []);

  const open = useCallback(async (appId: string, way?: "blocks" | "describe") => {
    setBoot({ state: "loading" });
    try {
      const opened = await openApp(revisionStore, packages, appId);
      if (!opened.ok) return setBoot({ state: "broken", error: opened.error });
      const app = (await appLibrary.list()).find((a) => a.id === appId);
      if (!app) return setBoot({ state: "broken", error: `there's no app ${appId}` });
      localStorage.setItem(LAST_APP, appId);
      setBoot({ state: "ready", app, revision: opened.revision, way });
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

  if (boot.state === "loading") return <main data-tauri-drag-region className="splash"><p className="muted">Opening…</p></main>;
  if (boot.state === "damaged") {
    return (
      <main data-tauri-drag-region className="splash wide">
        <h1>Matter needs repair</h1>
        <ul className="error" role="alert">{boot.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        <p>Pick a backup to restore. Matter keeps the damaged copy as a backup too, so nothing is thrown away.</p>
        <Backups intro="Newest first." />
      </main>
    );
  }
  if (boot.state === "broken") {
    return (
      <main data-tauri-drag-region className="splash">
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
  // Anyone who already has apps was here before sign-up existed; don't stop them at the door.
  if (boot.state === "library" && !profile && !boot.apps.length && !boot.note) {
    return (
      <Welcome
        example={templates[0]}
        onDone={(p) => {
          localStorage.setItem(TOUR_DUE, "yes");
          saveProfile(p);
        }}
      />
    );
  }
  if (boot.state === "workshop") return <Workshop onOpenApp={(id) => void open(id)} onBack={() => void showLibrary()} />;
  if (boot.state === "library") {
    const rename = (name: string) => saveProfile({ email: "", ...profile, name });
    return <Library person={profile?.name} onRename={rename} apps={boot.apps} templates={templates} note={boot.note} onOpen={(id, way) => void open(id, way)} onWorkshop={() => setBoot({ state: "workshop" })} onChanged={showLibrary} />;
  }
  return (
    <Workspace
      key={boot.app.id}
      name={boot.app.name}
      revision={boot.revision}
      way={boot.way}
      onChanged={(revision) => setBoot({ ...boot, revision })}
      onLibrary={() => {
        localStorage.removeItem(LAST_APP);
        void showLibrary();
      }}
    />
  );
};

type WorkspaceProps = { name: string; revision: Revision; way?: "blocks" | "describe"; onChanged: (r: Revision) => void; onLibrary: () => void };

const Workspace = ({ name, revision, way, onChanged, onLibrary }: WorkspaceProps) => {
  const { graph } = revision;
  const live = useSession(graph);
  const session = live && "session" in live ? live.session : null;
  const [mode, setMode] = useState<Mode>(way === "blocks" ? "compose" : "app");
  const [list, setList] = useState("");
  const [helping, setHelping] = useState(way === "describe");
  // Data is for apps that keep some: one whose blocks use lists, or that has a list already.
  const [lists, setLists] = useState(0);
  // Held here, so a change keeps being worked on while the person goes back to using the app.
  const [running, setRunning] = useState<Running | null>(null);
  const at = useRef(running);
  at.current = running;
  useEffect(() => () => at.current?.evolution.cancel(), []);
  useEffect(() => at.current?.evolution.moved(revision.id), [revision.id]);
  // Parts that are failing, by code, looked at only in this app and only here. It starts nothing.
  const [trouble, setTrouble] = useState<Trouble[]>([]);
  useEffect(() => {
    setTrouble([]);
    if (!session) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = session.watch("*", () => {
      timer ??= setTimeout(() => ((timer = undefined), setTrouble(troubles(session.diagnostics()))), 1000);
    });
    return () => (stop(), clearTimeout(timer));
  }, [session]);
  useEffect(() => {
    let gone = false;
    dataHost(graph.appId).collections().then((c) => !gone && setLists(c.length), (e) => !gone && setStatus({ text: errorText(e), failed: true }));
    return () => void (gone = true);
  }, [graph, mode]);
  // An empty app has no panels to point at, so its tutorial starts at Change.
  const startTour = () => ({ step: graph.layout.panels.length ? 0 : 1, from: graph.revision });
  const [tour, setTour] = useState(() => (localStorage.getItem(TOUR_DUE) ? startTour() : null));
  const onStep = useCallback((step: number) => setTour((t) => t && { ...t, step }), []);
  // Bumped after an install so views re-read the package index.
  const [, setInstalls] = useState(0);
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Good news clears itself; a failure stays until it's read.
  useEffect(() => {
    if (!status || status.failed) return;
    const t = setTimeout(() => setStatus(null), 8000);
    return () => clearTimeout(t);
  }, [status]);

  const run = async (label: string, job: () => Promise<string | null>) => {
    setBusy(label);
    try {
      const said = await job();
      if (said) setStatus({ text: said });
    } catch (e) {
      setStatus({ text: `${label} failed: ${errorText(e)}`, failed: true });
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
    setStatus({ text: "Saved. The version before is in History." });
  };
  const evolved = (r: Revision) => {
    setRunning(null);
    onChanged(r);
    // Someone who went off to do something else meanwhile stays where they are.
    setMode((m) => (m === "evolve" ? "app" : m));
    setStatus({ text: "Saved. If it isn't what you wanted, undo it in History." });
  };

  const tab = (m: Mode, label: string, icon: ComponentProps<typeof Icon>["name"]) => (
    <button className="tab" data-mode={m} aria-current={mode === m || (m === "change" && mode === "compose") ? "page" : undefined} onClick={() => setMode(m)}><Icon name={icon} />{label}</button>
  );

  return (
    <div className={`shell${helping ? " with-assistant" : ""}`} data-tour={tour ? STEPS[tour.step]!.id : undefined}>
      <nav className="rail" aria-label="Workspace" data-tauri-drag-region>
        <button className="tab app-switch" onClick={onLibrary}><Icon name="back" />All apps</button>
        <div className="app-id">
          <Cover graph={graph} />
          <div>
            <p className="app-name">{name}</p>
            <p className="muted small">Version {graph.revision}</p>
          </div>
        </div>
        <div className="tabs">
          {tab("app", "Workspace", "workspace")}
          {(lists > 0 || mode === "data" || usesData(graph, packages)) && tab("data", "Data", "data")}
          <EvolveTab running={running} current={mode === "evolve"} onOpen={() => setMode("evolve")} />
          {tab("change", "Change", "compose")}
          {tab("history", "History", "history")}
          {tab("catalogue", "Catalogue", "catalogue")}
        </div>
        <div className="tabs">
          <button className="tab" aria-pressed={helping} onClick={() => setHelping((h) => !h)}><Icon name="assistant" />Assistant</button>
          <button className="tab" onClick={() => (setMode("app"), setTour(startTour()))}><Icon name="tutorial" />Tutorial</button>
        </div>
        <div className="rail-foot">
          <button className="tab" onClick={exportAll} disabled={busy !== null}><Icon name="export" />{busy === "Export" ? "Exporting…" : "Export"}</button>
          <button className="tab" onClick={backup} disabled={busy !== null}><Icon name="backup" />{busy === "Backup" ? "Backing up…" : "Back up"}</button>
        </div>
      </nav>
      {status && (
        <div className={`toast${status.failed ? " failed" : ""}`} role={status.failed ? "alert" : "status"}>
          <p>{status.text}</p>
          <button className="icon-button" onClick={() => setStatus(null)} aria-label="Dismiss"><Icon name="close" /></button>
        </div>
      )}
      {mode === "data" ? (
        <DataManager head={revision} onSaved={(r) => { onChanged(r); setStatus({ text: "Saved." }); }} onShow={(id) => { setList(id); setMode("change"); }} />
      ) : mode === "change" ? (
        <Change head={revision} list={list} onSaved={saved} onAdvanced={() => setMode("compose")} onData={() => setMode("data")} />
      ) : mode === "evolve" ? (
        <Evolve name={name} head={revision} running={running} trouble={trouble} onRunning={setRunning} onSaved={evolved} />
      ) : mode === "compose" ? (
        <Compose head={revision} session={session} onSaved={saved} />
      ) : mode === "catalogue" ? (
        <Catalogue head={revision} onChanged={() => setInstalls((n) => n + 1)} />
      ) : mode === "history" ? (
        <History head={revision} onRestored={saved} />
      ) : graph.layout.panels.length === 0 ? (
        <div className="splash">
          <Cover />
          <h2>This app is empty</h2>
          <p className="muted">Add something to it, or go back to All apps and start from one that's already made.</p>
          <div className="row">
            <button className="primary" onClick={() => setMode("compose")}>Put blocks together</button>
            <button onClick={() => setMode("change")}>Add a list or a note</button>
          </div>
        </div>
      ) : live === null ? (
        <div className="splash"><p className="muted">Starting…</p></div>
      ) : "error" in live ? (
        <div className="splash"><p className="error" role="alert">This app couldn't start: {live.error}</p></div>
      ) : (
        <AppView graph={graph} session={session!} />
      )}
      {tour && (
        <Tour
          {...tour}
          now={{ mode, revision: graph.revision }}
          onStep={onStep}
          onEnd={() => {
            localStorage.removeItem(TOUR_DUE);
            setTour(null);
          }}
        />
      )}
      {helping && <Assistant head={revision} onSaved={saved} onClose={() => setHelping(false)} />}
    </div>
  );
};
