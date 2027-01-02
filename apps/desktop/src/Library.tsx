import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Graph } from "@matter/protocol";
import { Assemble } from "./Assemble";
import { blankGraph, graphFromTemplate, newAppId, type AppSummary, type Template } from "./apps";
import { packages } from "./builtins";
import { Brick, Cover, tint } from "./bricks";
import { lookInside } from "./catalog";
import { useEdition } from "./edition";
import { Icon } from "./icons";
import { Maker } from "./Maker";
import { ModelButton } from "./Model";
import { STARTERS, type Starter } from "./simple";
import { appLibrary, errorText, isHostError, revisionStore } from "./host";
import { makeApp, shelf } from "./install";

/** What to open the library on: a starter to look over, or the components to build from. */
export type Look = Template | "components";

type Props = {
  person?: string;
  onRename: (name: string) => void;
  apps: AppSummary[];
  templates: Template[];
  note?: string;
  start?: Look;
  /** The way to everything else, kept by the shell. */
  find: ReactNode;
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

export const Library = ({ person, onRename, apps, templates, note, start, find, onOpen, onWorkshop, onChanged }: Props) => {
  const graphs = useGraphs(apps);
  const ours = useEdition().start;
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [making, setMaking] = useState<Starter | null>(null);
  const [look, setLook] = useState(start);
  useEffect(() => setLook(start), [start]);
  const starters = useRef<HTMLHeadingElement>(null);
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

  const make = (called: string, graph: (id: string) => Graph, way?: "blocks" | "edition") =>
    run(async () => {
      const id = newAppId();
      await makeApp(name.trim() || called, graph(id));
      setName("");
      onOpen(id, way);
    });
  const fromStarter = (t: Template, answer?: string) =>
    make(t.name, (id) => {
      const graph = graphFromTemplate(t, id);
      if (t.ask && answer !== undefined) graph.instances[t.ask.instance]!.config![t.ask.key] = answer.trim();
      return graph;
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

  const back = () => {
    setError(null);
    setMaking(null);
    setLook(undefined);
  };
  if (making) return <Maker start={making} busy={busy} error={error} run={run} onOpen={onOpen} onBack={back} />;
  if (look === "components") return <Assemble busy={busy} error={error} onBack={back} onMake={(graph) => void make("Untitled app", (id) => ({ ...graph, appId: id }))} />;

  return (
    <main className="library">
      <div className="loose" aria-hidden>
        {LOOSE.map(([c, x, y, w, h], i) => <span key={i} className="plate" style={{ ...tint(`var(${c})`), "--x": x, "--y": y, "--w": w, "--h": h, "--i": i } as CSSProperties} />)}
      </div>
      <header data-tauri-drag-region>
        <p className="brand">matter.</p>
        {apps.length ? <Greeting person={person} onRename={onRename} /> : <h1>{person ? `Let's make your first app, ${person}` : "Let's make your first app"}</h1>}
        {apps.length === 0 && <p className="lede">Start from nothing, from components{ours ? `, from an app that already works, ${ours.lede}` : ", or from an app that already works"}.</p>}
        <div className="library-tools">{find}<ModelButton /></div>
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
          <li><button onClick={() => make("Untitled app", blankGraph, "blocks")} disabled={busy}><Icon name="workspace" /><strong>Start blank</strong><span className="muted small">An empty app. Add the first block straight away.</span></button></li>
          <li><button onClick={() => starters.current?.scrollIntoView({ block: "start" })} disabled={busy}><Icon name="copy" /><strong>Start from an application</strong><span className="muted small">Take one that works and make it yours.</span></button></li>
          <li><button onClick={() => setLook("components")} disabled={busy}><Icon name="compose" /><strong>Build from components</strong><span className="muted small">Choose the parts you need and connect them.</span></button></li>
          {ours && <li><button onClick={() => make("Untitled app", blankGraph, "edition")} disabled={busy}>{ours.icon}<strong>{ours.title}</strong><span className="muted small">{ours.hint}</span></button></li>}
        </ul>
        <h2 ref={starters}>Start from an application</h2>
        <ul className="templates">
          {templates.map((t) => (
            <li key={t.id} className="app-card">
              <button className="app-open" onClick={() => setLook(t)} disabled={busy} aria-haspopup="dialog">
                <Cover graph={t.graph} />
                <span className="template-text">
                  <strong>{t.name}</strong>
                  <span className="muted small">{t.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {look && <StarterBox key={look.id} template={look} name={name.trim()} busy={busy} error={error} onMake={(answer) => void fromStarter(look, answer)} onClose={back} />}
        <h2 className="shelf-title">Or keep track of something</h2>
        <ul className="starters">
          {STARTERS.map((s, i) => (
            <li key={s.name}><button style={tint(`var(${STUDS[i % STUDS.length]})`)} onClick={() => setMaking(s)} disabled={busy}><span className="brick" aria-hidden />{s.name}</button></li>
          ))}
          <li><button style={tint("var(--grey)")} onClick={() => setMaking({ name: "", details: [{ label: "", kind: "text", choices: "" }] })} disabled={busy}><span className="brick" aria-hidden />Something else</button></li>
        </ul>
        <p className="muted">None of these do what you need? <button className="link" onClick={onWorkshop}>Make a block of your own in the workshop</button></p>
      </section>
    </main>
  );
};

/** A starter, looked over before it's made: what's in it, what it will ask for, and whether it works alone. */
const StarterBox = ({ template: t, name, busy, error, onMake, onClose }: { template: Template; name: string; busy: boolean; error: string | null; onMake: (answer?: string) => void; onClose: () => void }) => {
  const box = useRef<HTMLDialogElement>(null);
  const [answer, setAnswer] = useState(String((t.ask && t.graph.instances[t.ask.instance]?.config?.[t.ask.key]) ?? ""));
  const { blocks, access, ai, web } = useMemo(() => lookInside(t.graph, new Map([...shelf, ...packages])), [t]);
  useEffect(() => box.current?.showModal(), []);
  return (
    <dialog ref={box} className="starter-box" aria-labelledby="starter-name" onClose={onClose}>
      <form onSubmit={(e) => (e.preventDefault(), onMake(t.ask && answer))}>
        <Cover graph={t.graph} named />
        <h2 id="starter-name">{t.name}</h2>
        <p>{t.description}</p>
        <p className="small">{ai ? "Some of its blocks ask a model, so those need your AI key. The rest work without one." : web ? "Needs the internet to load pages. No AI key." : "Works offline, with no AI key."}</p>
        <h3>What's in it</h3>
        <ul className="parts-in">{blocks.map((m) => <li key={m.id}><Brick of={m} />{m.title}</li>)}</ul>
        <h3>What it will ask you to allow</h3>
        {access.length ? <ul className="field-list small">{access.map((a) => <li key={a}>{a}</li>)}</ul> : <p className="muted small">Nothing.</p>}
        {t.ask && <label>{t.ask.label}<input required value={answer} maxLength={2000} onChange={(e) => setAnswer(e.target.value)} /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button className="primary" autoFocus disabled={busy || (!!t.ask && !answer.trim())}>{busy ? "Making it…" : `Make ${name || "this app"}`}</button>
          <button type="button" onClick={() => box.current?.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
};
