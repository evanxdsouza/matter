import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { validateGraph } from "@matter/protocol";
import { createApp, createBus, type Revision } from "@matter/runtime";
import { createBackup, errorText, exportWorkspace, isHostError, packageHost, recovery, revisionStore, scopedHost } from "./host";
import { Backups } from "./Backups";
import { applyInstalled, packages, RESEARCH_APP, researchGrants, researchKit } from "./kit";
import type { Manifest } from "@matter/protocol";
import { BlockBoundary, Panel, type BlockProps } from "./blocks/shared";
import { Sources } from "./blocks/Sources";
import { PdfViewer } from "./blocks/PdfViewer";
import { Notes } from "./blocks/Notes";
import { Tasks } from "./blocks/Tasks";
import { Citations } from "./blocks/Citations";
import { declarativeView } from "./blocks/Declarative";
import { Catalogue } from "./Catalogue";
import { Compose } from "./Compose";
import { History } from "./History";
import { Assistant } from "./Assistant";
import { gridFor, panelsByRegion, REGIONS } from "./layout";

const handlers = new Map<string, ComponentType<BlockProps>>([
  ["sources", Sources],
  ["pdfViewer", PdfViewer],
  ["notes", Notes],
  ["tasks", Tasks],
  ["citations", Citations],
]);

// Built-in handlers by name; declarative entries get one of the app's fixed views.
const blockFor = (m: Manifest): ComponentType<BlockProps> | undefined =>
  m.entry.type === "builtin" ? handlers.get(m.entry.handler) : declarativeView(m.entry.view);

type Boot =
  | { state: "loading" }
  | { state: "declined" }
  | { state: "broken"; error: string }
  | { state: "damaged"; problems: string[] }
  | { state: "ready"; revision: Revision };

export const App = () => {
  const [boot, setBoot] = useState<Boot>({ state: "loading" });

  const start = useCallback(async () => {
    setBoot({ state: "loading" });
    try {
      const health = await recovery.health();
      if (!health.ok) return setBoot({ state: "damaged", problems: health.problems });
      const skipped = applyInstalled(await packageHost.list());
      if (skipped.length) console.warn("skipped invalid installed packages:", skipped);
      let head = await revisionStore.head(RESEARCH_APP);
      if (!head) {
        // First run: the host shows a native "Allow access?" dialog for the kit's grants.
        const created = await createApp(revisionStore, packages, researchKit(), researchGrants);
        // Losing a creation race is fine: someone else made it, so read theirs.
        const raced = !created.ok && created.diagnostics.every((d) => d.code === "APP_EXISTS");
        if (!created.ok && !raced) return setBoot({ state: "broken", error: created.diagnostics.map((d) => d.message).join("; ") });
        head = await revisionStore.head(RESEARCH_APP);
      }
      if (!head) return setBoot({ state: "broken", error: "the workspace was created but can't be read back" });
      const check = validateGraph(head.graph, packages);
      if (!check.ok) {
        const why = check.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
        return setBoot({ state: "broken", error: `the saved workspace doesn't validate: ${why.join("; ")}` });
      }
      setBoot({ state: "ready", revision: head });
    } catch (e) {
      if (isHostError(e) && e.code === "GRANT_DENIED") return setBoot({ state: "declined" });
      setBoot({ state: "broken", error: errorText(e) });
    }
  }, []);

  // StrictMode runs effects twice in dev; one first-run setup means one Allow dialog.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  if (boot.state === "loading") return <main className="splash"><p className="muted">Opening your workspace…</p></main>;
  if (boot.state === "declined") {
    return (
      <main className="splash">
        <h1>Research Workspace</h1>
        <p>The workspace needs to read and save your sources, notes and tasks, and open the PDFs you import. Nothing leaves this computer.</p>
        <button onClick={start}>Set up again</button>
      </main>
    );
  }
  if (boot.state === "damaged") {
    return (
      <main className="splash wide">
        <h1>Your workspace needs repair</h1>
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
        <button onClick={start}>Try again</button>
      </main>
    );
  }
  return <Workspace revision={boot.revision} onChanged={(revision) => setBoot({ state: "ready", revision })} />;
};

type Mode = "app" | "compose" | "history" | "catalogue";

const Workspace = ({ revision, onChanged }: { revision: Revision; onChanged: (r: Revision) => void }) => {
  const { graph } = revision;
  const bus = useMemo(() => createBus(graph, packages), [graph]);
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
        <p className="app-name">Research Workspace</p>
        <p className="muted small">Revision {graph.revision}</p>
        <div className="tabs">
          {tab("app", "Workspace")}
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
      {mode === "compose" ? (
        <Compose head={revision} onSaved={saved} />
      ) : mode === "catalogue" ? (
        <Catalogue head={revision} onChanged={() => setInstalls((n) => n + 1)} />
      ) : mode === "history" ? (
        <History head={revision} onRestored={saved} />
      ) : regions.size === 0 ? (
        <div className="splash">
          <p>No blocks are placed. Open Compose to add some.</p>
        </div>
      ) : (
        <div className="workspace" style={gridFor(new Set(regions.keys()))}>
          {REGIONS.filter((r) => regions.has(r)).map((region) => (
            <div key={region} className={`region region-${region}`}>
              {regions.get(region)!.map((id) => {
                const instance = graph.instances[id];
                const manifest = instance && packages.get(instance.package);
                const Block = manifest && blockFor(manifest);
                const host = hosts.get(id);
                return (
                  <div key={id} className="slot">
                    {manifest && Block && host ? (
                      <BlockBoundary title={manifest.title}>
                        <Block instanceId={id} title={manifest.title} config={instance.config ?? {}} bus={bus} host={host} />
                      </BlockBoundary>
                    ) : (
                      <Panel title={id}>
                        <div className="empty">
                          <p>{instance?.package ?? id} isn't installed.</p>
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
