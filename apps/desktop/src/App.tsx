import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { packageRef } from "@matter/protocol";
import type { Revision } from "@matter/runtime";
import { appLibrary, createBackup, dataHost, errorText, exportWorkspace, packageHost, recovery, revisionStore } from "./host";
import { blankGraph, newAppId, openApp, startApp, type AppSummary, type Template } from "./apps";
import { Library, type Look } from "./Library";
import { Backups } from "./Backups";
import { applyInstalled, isBuiltIn, packages } from "./builtins";
import { pickable } from "./catalog";
import { addOps } from "./connect";
import { AppView, useSession } from "./AppView";
import { Catalogue } from "./Catalogue";
import { usesData } from "./apps";
import { Workshop } from "./studio/Workshop";
import { Compose } from "./Compose";
import { Edit } from "./Edit";
import { community, EditionProvider, useEdition, type Edition } from "./edition";
import { History } from "./History";
import { exportPackage, installFor, makeApp } from "./install";
import { ModelBox, ModelButton } from "./Model";
import { Palette, type Command } from "./Palette";
import { DataManager } from "./data/DataManager";
import { Cover } from "./bricks";
import { Icon } from "./icons";
import { Tour, STEPS, type Mode } from "./Tour";
import { bringBack, useDraft } from "./useDraft";
import { Welcome, type Profile } from "./Welcome";

type Boot =
  | { state: "loading" }
  | { state: "damaged"; problems: string[] }
  | { state: "library"; apps: AppSummary[]; note?: string; look?: Look }
  | { state: "workshop" }
  | { state: "broken"; error: string }
  | { state: "ready"; app: AppSummary; revision: Revision; way?: "blocks" | "edition"; trouble: string | null };

const LAST_APP = "matter.lastApp";
const PROFILE = "matter.profile";
// Set on the first run, cleared when the tutorial is finished or closed.
const TOUR_DUE = "matter.tourDue";

const savedProfile = (): Profile | null => JSON.parse(localStorage.getItem(PROFILE) ?? "null");

export const App = ({ templates, edition = community }: { templates: Template[]; edition?: Edition }) => (
  <EditionProvider value={edition}><Shell templates={templates} /></EditionProvider>
);

// Matter's shell knows apps, not any particular app: templates arrive as data from main.tsx.
const Shell = ({ templates }: { templates: Template[] }) => {
  const [boot, setBoot] = useState<Boot>({ state: "loading" });
  const [profile, setProfile] = useState(savedProfile);
  const saveProfile = (p: Profile) => {
    localStorage.setItem(PROFILE, JSON.stringify(p));
    setProfile(p);
  };

  const showLibrary = useCallback(async (note?: string, look?: Look) => {
    setBoot({ state: "library", apps: await appLibrary.list(), note, look });
  }, []);

  const open = useCallback(async (appId: string, way?: "blocks" | "edition") => {
    setBoot({ state: "loading" });
    try {
      const opened = await openApp(revisionStore, packages, appId);
      if (!opened.ok) return setBoot({ state: "broken", error: opened.error });
      const app = (await appLibrary.list()).find((a) => a.id === appId);
      if (!app) return setBoot({ state: "broken", error: `there's no app ${appId}` });
      const trouble = await bringBack(appId);
      localStorage.setItem(LAST_APP, appId);
      setBoot({ state: "ready", app, revision: opened.revision, way, trouble });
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

  const [keyOpen, setKeyOpen] = useState(false);
  /** What can be done from anywhere. A screen adds its own on top. */
  const common = async (): Promise<Command[]> => {
    const library = (note?: string, look?: Look) => {
      localStorage.removeItem(LAST_APP);
      void showLibrary(note, look).catch((e) => setBoot({ state: "broken", error: errorText(e) }));
    };
    const told = (job: () => Promise<string | null>) => void job().then((said) => said && library(said), (e) => library(errorText(e)));
    return [
      ...(await appLibrary.list()).map((a) => ({ label: `Open ${a.name}`, group: "Your apps", words: "switch go", run: () => void open(a.id) })),
      { label: "Start a blank app", group: "Make", words: "new create empty", run: () => {
        const id = newAppId();
        makeApp("Untitled app", blankGraph(id)).then(() => open(id, "blocks"), (e) => library(errorText(e)));
      } },
      { label: "Build an app from components", group: "Make", words: "new create blocks", run: () => library(undefined, "components") },
      ...templates.map((t) => ({ label: `Start from ${t.name}`, group: "Make", words: `new create app starter template ${t.description}`, quiet: true, run: () => library(undefined, t) })),
      { label: "Open the workshop", group: "Go to", words: "make component block code", run: () => setBoot({ state: "workshop" }) },
      { label: "Show all apps", group: "Go to", words: "library home", run: () => library() },
      { label: "AI key and provider", group: "Settings", words: "model anthropic openai connect test connection", run: () => setKeyOpen(true) },
      ...[...packages.keys()].filter((ref) => !isBuiltIn(ref)).map((ref) => ({ label: `Export ${packages.get(ref)!.title} ${packages.get(ref)!.version}`, group: "Components", words: "save file share", quiet: true, run: () => told(async () => ((await exportPackage(ref)) ? `Exported ${ref}.` : null)) })),
      ...pickable().map((m) => ({ label: `About ${m.title}`, group: "Help", words: "documentation docs how", quiet: true, about: m })),
    ];
  };
  const keyBox = keyOpen && <ModelBox onClose={() => setKeyOpen(false)} />;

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
  // Anyone who already has apps has been here before; don't stop them at the door.
  if (boot.state === "library" && !profile && !boot.apps.length && !boot.note) {
    return (
      <Welcome
        example={templates[0]}
        onDone={() => {
          localStorage.setItem(TOUR_DUE, "yes");
          saveProfile({ name: "" });
        }}
      />
    );
  }
  if (boot.state === "workshop") return <><Workshop onOpenApp={(id) => void open(id)} onBack={() => void showLibrary()} find={<Palette className="tab" load={common} />} />{keyBox}</>;
  if (boot.state === "library") {
    const rename = (name: string) => saveProfile({ name });
    return <><Library person={profile?.name} onRename={rename} apps={boot.apps} templates={templates} note={boot.note} start={boot.look} find={<Palette load={common} />} onOpen={(id, way) => void open(id, way)} onWorkshop={() => setBoot({ state: "workshop" })} onChanged={showLibrary} />{keyBox}</>;
  }
  return (
    <>
    <Workspace
      key={boot.app.id}
      common={common}
      name={boot.app.name}
      revision={boot.revision}
      way={boot.way}
      trouble={boot.trouble}
      onChanged={(revision) => setBoot({ ...boot, revision })}
      onLibrary={() => {
        localStorage.removeItem(LAST_APP);
        void showLibrary();
      }}
    />
    {keyBox}
    </>
  );
};

type WorkspaceProps = { common: () => Promise<Command[]>; name: string; revision: Revision; way?: "blocks" | "edition"; trouble: string | null; onChanged: (r: Revision) => void; onLibrary: () => void };

export const Workspace = ({ common, name, revision, way, trouble, onChanged, onLibrary }: WorkspaceProps) => {
  const { graph } = revision;
  const live = useSession(graph);
  const session = live && "session" in live ? live.session : null;
  const [mode, setMode] = useState<Mode>(way === "blocks" ? "change" : "app");
  const draft = useDraft(revision, { lasting: true });
  // Counts the times someone asked to add a block, so Edit opens on the picker each time.
  const [adding, setAdding] = useState(way === "blocks" ? 1 : 0);
  const [list, setList] = useState("");
  // Data is for apps that keep some: one whose blocks use lists, or that has a list already.
  const [lists, setLists] = useState(0);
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
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(trouble === null ? null : { text: trouble, failed: true });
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
  const { tab: theirTab, tool, page, aside } = useEdition().useWorkspace({
    name, head: revision, session, mode, started: way === "edition", go: setMode, say: (text) => setStatus({ text }), changed: onChanged, saved,
  });

  const commands = async (): Promise<Command[]> => [
    { label: "Edit this app", group: "This app", words: "change arrange move", run: () => setMode("change") },
    { label: "Add a block", group: "This app", words: "component insert new", run: () => (setAdding((n) => n + 1), setMode("change")) },
    { label: "Open Compose", group: "This app", words: "advanced graph connections wires", run: () => setMode("compose") },
    { label: "See its history", group: "This app", words: "versions restore go back", run: () => setMode("history") },
    { label: "Open the Catalogue", group: "This app", words: "components installed packages", run: () => setMode("catalogue") },
    { label: "Use the app", group: "This app", words: "workspace run", run: () => setMode("app") },
    ...(lists > 0 || usesData(graph, packages) ? [{ label: "Open its data", group: "This app", words: "records lists", run: () => setMode("data") }] : []),
    { label: "Back up", group: "This app", words: "backup save copy", run: () => void backup() },
    { label: "Export this app's data", group: "This app", words: "records files", run: () => void exportAll() },
    ...pickable().map((m) => ({ label: `Add ${m.title}`, group: "Add to this app", words: m.description, quiet: true, run: () => void addBlock(packageRef(m)) })),
    ...(await common()),
  ];
  const addBlock = (ref: string) =>
    run("Adding", async () => {
      await installFor({ instances: { it: { package: ref } } });
      const m = packages.get(ref)!;
      const { ops, choices } = addOps(draft.graph, packages, m, { region: "main" });
      setMode("change"); // which says why, if it can't be added
      if (!draft.push(ops)) return null;
      return `Added ${m.title}. ${choices ? "Select it to choose what it's connected to. " : ""}Save to keep it.`;
    });

  const tab = (m: Mode, label: string, icon: ComponentProps<typeof Icon>["name"]) => (
    <button className="tab" data-mode={m} aria-current={mode === m || (m === "change" && mode === "compose") ? "page" : undefined} onClick={() => setMode(m)}><Icon name={icon} />{label}</button>
  );

  return (
    <div className={`shell${aside ? " with-aside" : ""}`} data-tour={tour ? STEPS[tour.step]!.id : undefined}>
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
          {theirTab}
          {tab("change", draft.count ? "Edit (not saved)" : "Edit", "compose")}
          {tab("history", "History", "history")}
          {tab("catalogue", "Catalogue", "catalogue")}
        </div>
        <div className="tabs">
          {tool}
          <Palette className="tab" load={commands} />
          <ModelButton className="tab" />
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
        <Edit key={adding} draft={draft} list={list} adding={adding > 0} onSaved={saved} onLeave={() => setMode("app")} onCompose={() => setMode("compose")} onData={() => setMode("data")} />
      ) : mode === "edition" ? (
        page
      ) : mode === "compose" ? (
        <Compose draft={draft} session={session} onSaved={saved} onEdit={() => setMode("change")} />
      ) : mode === "catalogue" ? (
        <Catalogue head={revision} onChanged={() => setInstalls((n) => n + 1)} />
      ) : mode === "history" ? (
        <History head={revision} onRestored={saved} />
      ) : graph.layout.panels.length === 0 ? (
        <div className="splash">
          <Cover />
          <h2>This app is empty</h2>
          <p className="muted">Add a block to start. You can move, change or remove it at any time.</p>
          <button className="primary" onClick={() => (setAdding((n) => n + 1), setMode("change"))}>Add your first block</button>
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
      {aside}
    </div>
  );
};
