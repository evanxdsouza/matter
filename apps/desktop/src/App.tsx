import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { validateGraph } from "@matter/protocol";
import { createApp, createBus, type Revision } from "@matter/runtime";
import { createBackup, errorText, isHostError, revisionStore, scopedHost } from "./host";
import { packages, RESEARCH_APP, researchGrants, researchKit } from "./kit";
import { BlockBoundary, Panel, type BlockProps } from "./blocks/shared";
import { Sources } from "./blocks/Sources";
import { PdfViewer } from "./blocks/PdfViewer";
import { Notes } from "./blocks/Notes";
import { Tasks } from "./blocks/Tasks";

const handlers = new Map<string, ComponentType<BlockProps>>([
  ["sources", Sources],
  ["pdfViewer", PdfViewer],
  ["notes", Notes],
  ["tasks", Tasks],
]);

type Boot =
  | { state: "loading" }
  | { state: "declined" }
  | { state: "broken"; error: string }
  | { state: "ready"; revision: Revision };

export const App = () => {
  const [boot, setBoot] = useState<Boot>({ state: "loading" });

  const start = useCallback(async () => {
    setBoot({ state: "loading" });
    try {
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
  return <Workspace revision={boot.revision} />;
};

const Workspace = ({ revision }: { revision: Revision }) => {
  const { graph } = revision;
  const bus = useMemo(() => createBus(graph, packages), [graph]);
  const hosts = useMemo(
    () => new Map(Object.keys(graph.instances).map((id) => [id, scopedHost(graph.appId, id)] as const)),
    [graph],
  );
  const [status, setStatus] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);

  const backup = async () => {
    setBackingUp(true);
    try {
      const r = await createBackup();
      setStatus(`Backed up ${r.records} records and ${r.assets} files, and checked the copy.`);
    } catch (e) {
      setStatus(`Backup failed: ${errorText(e)}`);
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <div className="shell">
      <nav className="rail" aria-label="Workspace">
        <p className="brand">matter.</p>
        <p className="app-name">Research Workspace</p>
        <p className="muted small">Revision {graph.revision}</p>
        <div className="rail-foot">
          <button onClick={backup} disabled={backingUp}>{backingUp ? "Backing up…" : "Back up"}</button>
          {status && <p className="small" role="status">{status}</p>}
        </div>
      </nav>
      <div className="workspace">
        {graph.layout.panels.map((panel) => {
          const instance = graph.instances[panel.instance];
          const manifest = instance && packages.get(instance.package);
          const Block = manifest?.entry.type === "builtin" ? handlers.get(manifest.entry.handler) : undefined;
          const host = hosts.get(panel.instance);
          return (
            <div key={panel.instance} className={`region region-${panel.region}`}>
              {manifest && Block && host ? (
                <BlockBoundary title={manifest.title}>
                  <Block instanceId={panel.instance} title={manifest.title} config={instance.config ?? {}} bus={bus} host={host} />
                </BlockBoundary>
              ) : (
                <Panel title={panel.instance}>
                  <div className="empty">
                    <p>{instance?.package ?? panel.instance} isn't installed.</p>
                    <p className="muted">Its settings and data are kept until it's back.</p>
                  </div>
                </Panel>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
