import { useEffect, useState, type CSSProperties } from "react";
import type { Graph } from "@matter/protocol";
import { blankGraph, createAppFromGraph, graphFromTemplate, newAppId, type AppSummary, type Template } from "./apps";
import { packages } from "./builtins";
import { Cover, tint } from "./bricks";
import { useEdition } from "./edition";
import { Icon } from "./icons";
import { Maker } from "./Maker";
import { ModelButton } from "./Model";
import { STARTERS, type Starter } from "./simple";
import { appLibrary, errorText, isHostError, newAppStore, revisionStore } from "./host";
import { installFor } from "./install";

type Props = {
  person?: string;
  onRename: (name: string) => void;
  apps: AppSummary[];
  templates: Template[];
  note?: string;
  /** `way` is where the new app opens: on its blocks, or the way the edition wants it. */
  onOpen: (appId: string, way?: "blocks" | "edition") => void;
  onWorkshop: () => void;
  onChanged: (note?: string) => Promise<void>;
};

const when = (iso: string | null) => (iso ? `Edited ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : "Never saved");

/** Each app's saved graph, for its cover. A cover that can't load stays a bare baseplate. */
const useGraphs = (apps: AppSummary[]) => {
  const [graphs, setGraphs] = useState<Map<string, Graph>>(new Map());
  useEffect(() => {
    let gone = false;
    void Promise.allSettled(apps.map((a) => revisionStore.head(a.id))).then((heads) => {
      if (!gone) setGraphs(new Map(heads.flatMap((h) => (h.status === "fulfilled" && h.value ? [[h.value.graph.appId, h.value.graph] as const] : []))));
    });
    return () => void (gone = true);
  }, [apps]);
  return graphs;
};

const LINES = [
  "What are we building today?",
  "Pick up where you left off.",
  "Small blocks, big ideas.",
  "Got a spreadsheet that wants to be an app?",
  "One more block never hurt anyone.",
  "Your apps missed you.",
];

const Greeting = ({ person, onRename }: { person?: string; onRename: (name: string) => void }) => {
  const [line, setLine] = useState(() => Math.floor(Math.random() * LINES.length));
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => setLine((l) => (l + 1) % LINES.length), 6000);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      {draft === null ? (
        <div className="hello">
          <h1>{person ? `Hello, ${person}` : "Hello"}</h1>
          {person
            ? <button className="icon-button" aria-label="Change your name" title="Change your name" onClick={() => setDraft(person)}><Icon name="rename" /></button>
            : <button onClick={() => setDraft("")}>Add your name</button>}
        </div>
      ) : (
        <form
          className="hello"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(draft.trim());
            setDraft(null);
          }}
        >
          <input aria-label="Your name" placeholder="Your name" autoComplete="name" autoFocus maxLength={80} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button className="primary" disabled={!draft.trim()}>Save</button>
          <button type="button" onClick={() => setDraft(null)}>Cancel</button>
        </form>
      )}
      <p key={line} className="lede greeting">{LINES[line]}</p>
    </>
  );
};

// Loose bricks on the baseplate behind the greeting: colour, then column, row, width and height in studs.
const LOOSE = [["--blue", 0, 1, 4, 2], ["--yellow", 4, 2, 2, 3], ["--green", 6, 0, 3, 3], ["--red", 9, 2, 4, 2], ["--sky", 1, 4, 3, 1], ["--yellow", 10, 0, 2, 1]] as const;

const STUDS = ["--blue", "--green", "--yellow", "--red", "--sky"];

export const Library = ({ person, onRename, apps, templates, note, onOpen, onWorkshop, onChanged }: Props) => {
  const graphs = useGraphs(apps);
  const ours = useEdition().start;
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [making, setMaking] = useState<Starter | null>(null);
  const [asking, setAsking] = useState<{ template: Template; value: string } | null>(null);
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
  const create = (fallbackName: string, template?: Template, way?: "blocks" | "edition", answer?: string) =>
    run(async () => {
      const id = newAppId();
      const graph = template ? graphFromTemplate(template, id) : blankGraph(id);
      if (template?.ask && answer !== undefined) graph.instances[template.ask.instance]!.config![template.ask.key] = answer.trim();
      // Components a template is made with are installed first. That alone gives them no access.
      await installFor(graph);
      await createAppFromGraph(newAppStore({ name: name.trim() || fallbackName }), packages, graph);
      setName("");
      setAsking(null);
      onOpen(id, way);
    });
  const start = (t: Template) => (t.ask ? setAsking({ template: t, value: String(t.graph.instances[t.ask.instance]?.config?.[t.ask.key] ?? "") }) : void create(t.name, t));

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

  if (making) {
    const back = () => {
      setError(null);
      setMaking(null);
    };
    return <Maker start={making} busy={busy} error={error} run={run} onOpen={onOpen} onBack={back} />;
  }

  return (
    <main className="library">
      <div className="loose" aria-hidden>
        {LOOSE.map(([c, x, y, w, h], i) => <span key={i} className="plate" style={{ ...tint(`var(${c})`), "--x": x, "--y": y, "--w": w, "--h": h, "--i": i } as CSSProperties} />)}
      </div>
      <header data-tauri-drag-region>
        <p className="brand">matter.</p>
        {apps.length ? <Greeting person={person} onRename={onRename} /> : <h1>{person ? `Let's make your first app, ${person}` : "Let's make your first app"}</h1>}
        {apps.length === 0 && <p className="lede">Start from nothing, from blocks{ours ? `, from one of the apps below, ${ours.lede}` : ", or from one of the apps below"}.</p>}
        <ModelButton />
      </header>
      {note && <p className="message" role="status">{note}</p>}
      {error && <p className="message error" role="alert">{error}</p>}

      {apps.length > 0 && <h2 className="shelf-title">Your apps</h2>}
      {apps.length > 0 && (
        <ul className="shelf">
          {apps.map((app) => (
            <li key={app.id} className="app-card">
              {renaming?.id === app.id ? (
                <>
                  <Cover graph={graphs.get(app.id)} />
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
                </>
              ) : (
                <>
                  <button className="app-open" onClick={() => onOpen(app.id)} disabled={busy}>
                    <Cover graph={graphs.get(app.id)} />
                    <strong>{app.name}</strong>
                    <span className="muted small">{when(app.updatedAt)}</span>
                  </button>
                  <div className="app-actions">
                    <button className="icon-button" aria-label={`Rename ${app.name}`} title="Rename" onClick={() => setRenaming({ id: app.id, name: app.name })} disabled={busy}><Icon name="rename" /></button>
                    <button className="icon-button danger" aria-label={`Delete ${app.name}`} title="Delete" onClick={() => remove(app)} disabled={busy}><Icon name="delete" /></button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="new-app">
        <div className="new-app-head">
          <h2>Make something</h2>
          <input aria-label="Name for the new app" placeholder="Name your app (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </div>
        <ul className="ways">
          <li><button onClick={() => create("Untitled app")} disabled={busy}><Icon name="workspace" /><strong>Blank app</strong><span className="muted small">An empty baseplate. No data, no setup.</span></button></li>
          <li><button onClick={() => create("Untitled app", undefined, "blocks")} disabled={busy}><Icon name="compose" /><strong>Put blocks together</strong><span className="muted small">Pick blocks and components, and wire them up.</span></button></li>
          {ours && <li><button onClick={() => create("Untitled app", undefined, "edition")} disabled={busy}>{ours.icon}<strong>{ours.title}</strong><span className="muted small">{ours.hint}</span></button></li>}
          <li><button onClick={onWorkshop} disabled={busy}><Icon name="catalogue" /><strong>Make a block</strong><span className="muted small">Open the workshop and make one your apps can share.</span></button></li>
        </ul>
        <h2>Start from one of these</h2>
        {asking && (
          <form className="data-card ask-first" onSubmit={(e) => (e.preventDefault(), void create(asking.template.name, asking.template, undefined, asking.value))}>
            <label>{asking.template.ask!.label}<input autoFocus required value={asking.value} maxLength={2000} onChange={(e) => setAsking({ ...asking, value: e.target.value })} /></label>
            <div className="actions"><button className="primary" disabled={busy || !asking.value.trim()}>Make {asking.template.name}</button><button type="button" onClick={() => setAsking(null)}>Cancel</button></div>
          </form>
        )}
        <ul className="templates">
          {templates.map((t) => (
            <li key={t.id} className="app-card">
              <button className="app-open" onClick={() => start(t)} disabled={busy}>
                <Cover graph={t.graph} />
                <span className="template-text">
                  <strong>{t.name}</strong>
                  <span className="muted small">{t.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <h2 className="shelf-title">Or keep track of something</h2>
        <ul className="starters">
          {STARTERS.map((s, i) => (
            <li key={s.name}><button style={tint(`var(${STUDS[i % STUDS.length]})`)} onClick={() => setMaking(s)} disabled={busy}><span className="brick" aria-hidden />{s.name}</button></li>
          ))}
          <li><button style={tint("var(--grey)")} onClick={() => setMaking({ name: "", details: [{ label: "", kind: "text", choices: "" }] })} disabled={busy}><span className="brick" aria-hidden />Something else</button></li>
        </ul>
      </section>
    </main>
  );
};
