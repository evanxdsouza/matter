// The workshop: where someone makes a component, tries it on its own, and saves it as a package
// any of their apps can use. Nothing here touches an app or its data. Trying a component runs it
// against answers written down beside it, so it can't reach a file or the web from here.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { packageRef, validatePackage, type Manifest, type UiNode } from "@matter/protocol";
import { applyPatch, createSession, recordedHost, runComponentTests, type PatchOp, type Revision, type Session, type TestResult } from "@matter/runtime";
import { blockFor } from "../AppView";
import { createAppFromGraph, newAppId } from "../apps";
import { BlockBoundary, useBlock } from "../blocks/shared";
import { Brick } from "../bricks";
import { isBuiltIn, packages } from "../builtins";
import { Compose } from "../Compose";
import { byVersion } from "../draft";
import { draftHost, errorText, newAppStore, packageHost, scopedHost } from "../host";
import { Icon } from "../icons";
import { exportPackage, installMade, refreshPackages } from "../install";
import { implementations, sandbox } from "../runtime";
import { useDraft } from "../useDraft";
import { accessLines, appAround, closeInside, doors, draftFrom, INSIDE, insideOf, knobs, newCode, newComposite, nextVersion, openInside, setDoor, setKnob, testFrom, type Draft } from "./draft";

type Props = { start?: Draft; onOpenApp: (appId: string) => void; onBack: () => void; find?: ReactNode };

const mine = () => [...packages.values()].filter((m) => m.apiVersion === "matter/v2" && !isBuiltIn(packageRef(m))).sort((a, b) => a.title.localeCompare(b.title) || byVersion(b.version, a.version));

export const Workshop = ({ start, onOpenApp, onBack, find }: Props) => {
  const [bench, setBench] = useState<Awaited<ReturnType<typeof draftHost.list>> | null>(null);
  const [open, setOpen] = useState<Draft | null>(start ?? null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    await refreshPackages();
    setBench(await draftHost.list());
  }, []);
  useEffect(() => {
    refresh().catch((e) => setError(errorText(e)));
  }, [refresh]);

  const run = async (job: () => Promise<string | void>) => {
    setError(null);
    setSaid(null);
    try {
      const done = await job();
      if (done) setSaid(done);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const begin = (d: Draft) =>
    run(async () => {
      await draftHost.save(d);
      setTitle("");
      setOpen(d);
    });

  if (open) return <Bench key={open.id} start={open} onOpenApp={onOpenApp} onBack={() => (setOpen(null), void run(refresh))} />;

  const name = title.trim();
  return (
    <main className="page workshop">
      <header data-tauri-drag-region>
        <div className="workshop-nav"><button className="tab maker-back" onClick={onBack}><Icon name="back" />All apps</button>{find}</div>
        <h1>Workshop</h1>
      </header>
      <p className="muted">Make your own blocks. Put blocks you have inside a new one, or write a little code that turns one thing into another. Every app you make can use them.</p>
      {error && <p className="message error" role="alert">{error}</p>}
      {said && <p className="message" role="status">{said}</p>}
      <form className="data-card" onSubmit={(e) => e.preventDefault()}>
        <label>What will you call it?<input value={title} maxLength={80} placeholder="Reading timer" onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="actions">
          <button className="primary" disabled={!name} onClick={() => begin(newComposite(name))}>Build it from blocks</button>
          <button type="button" disabled={!name} onClick={() => begin(newCode(name))}>Write code</button>
        </div>
      </form>
      <h3>Not finished</h3>
      {!bench ? <p className="muted">Loading…</p> : bench.drafts.length + bench.damaged.length === 0 ? <p className="muted small">Nothing on the bench.</p> : (
        <ul className="revisions">
          {bench.drafts.map((d) => (
            <li key={d.id}>
              <Brick of={d.manifest} />
              <div><strong>{d.manifest.title}</strong><p className="muted small">{packageRef(d.manifest)}</p></div>
              <button className="icon-button danger" aria-label={`Delete the draft of ${d.manifest.title}`} title="Delete draft" onClick={() => run(async () => { await draftHost.remove(d.id); await refresh(); return `Deleted the draft of ${d.manifest.title}. Versions you saved are still installed.`; })}><Icon name="delete" /></button>
              <button onClick={() => setOpen(d)}>Open</button>
            </li>
          ))}
          {bench.damaged.map((d) => (
            <li key={d.id}>
              <div><strong>A draft that can't be read</strong><p className="muted small">Last changed {new Date(d.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. A backup from before then may still have it.</p></div>
              <button onClick={() => run(async () => { await draftHost.remove(d.id); await refresh(); return "Deleted the draft that couldn't be read."; })}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      <h3>Installed components</h3>
      {mine().length === 0 ? <p className="muted small">None yet. Save a version here, or install one from the Catalogue.</p> : (
        <ul className="revisions">
          {mine().map((m) => (
            <li key={packageRef(m)}>
              <Brick of={m} />
              <div><strong>{m.title}</strong> <span className="muted small">{packageRef(m)}</span><p className="muted small">{m.description}</p></div>
              <button onClick={() => run(async () => ((await exportPackage(packageRef(m))) ? `Exported ${m.title}.` : undefined))}>Export…</button>
              <button onClick={() => begin(draftFrom(m, packages, `${m.title} copy`.slice(0, 80)))}>Duplicate</button>
              <button onClick={() => begin(draftFrom(m, packages))}>New version</button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
};

type Tab = "inside" | "interface" | "view" | "tests" | "about";

const Bench = ({ start, onOpenApp, onBack }: Required<Pick<Props, "onOpenApp" | "onBack">> & { start: Draft }) => {
  const [d, setDraft] = useState(start);
  const [tab, setTab] = useState<Tab>("inside");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; failed?: boolean } | null>(null);
  const m = d.manifest;
  const problems = useMemo(() => validatePackage(m, packages), [m]);
  const ref = packageRef(m);
  const saved = packages.has(ref);

  // Saved a moment after the last change, and at once on the way out.
  const unsaved = useRef<Draft | null>(null);
  const keep = useCallback(async () => {
    const next = unsaved.current;
    unsaved.current = null;
    if (next) await draftHost.save(next).catch((e) => setNote({ text: `This draft couldn't be saved: ${errorText(e)}`, failed: true }));
  }, []);
  const past = useRef<{ steps: Draft[]; at: number }>({ steps: [], at: 0 });
  const change = (next: Draft) => {
    const now = Date.now();
    if (now - past.current.at > 800) past.current.steps = [...past.current.steps.slice(-99), d]; // a burst of typing is one step
    past.current.at = now;
    unsaved.current = next;
    setDraft(next);
  };
  const undo = () => {
    const last = past.current.steps.pop();
    if (!last) return;
    past.current.at = 0;
    unsaved.current = last;
    setDraft(last);
  };
  useEffect(() => {
    const t = setTimeout(() => void keep(), 400);
    return () => clearTimeout(t);
  }, [d, keep]);
  useEffect(() => () => void keep(), [keep]);
  const edit = (next: Manifest) => change({ ...d, manifest: next });

  const run = async (job: () => Promise<string | void>) => {
    setBusy(true);
    setNote(null);
    try {
      const text = await job();
      if (text) setNote({ text });
    } catch (e) {
      setNote({ text: errorText(e), failed: true });
    } finally {
      setBusy(false);
    }
  };

  const saveVersion = () =>
    run(async () => {
      const failed = (await runComponentTests(m, { packages, implementations, sandbox })).filter((r) => !r.ok);
      if (failed.length) throw new Error(`Not saved: ${failed.map((r) => `“${r.name}” failed (${r.problems[0]})`).join("; ")}.`);
      await installMade(m);
      return `Saved ${ref}. It's in the list of blocks in every app.`;
    });
  const tryInApp = () =>
    run(async () => {
      const id = newAppId();
      await createAppFromGraph(newAppStore({ name: m.title }), packages, appAround(m, id, d.sample.config));
      onOpenApp(id);
    });

  const composite = m.entry.type === "composite";
  const tabs: [Tab, string][] = [["inside", composite ? "Blocks inside" : "Code"], ["interface", "In and out"], ["view", "Look"], ["tests", `Tests${m.tests?.length ? ` (${m.tests.length})` : ""}`], ["about", "About"]];
  return (
    <main className="bench">
      <header className="compose-bar" data-tauri-drag-region>
        <button className="tab maker-back" onClick={() => void keep().then(onBack)}><Icon name="back" />Workshop</button>
        <h1 className="bench-title">{m.title} <span className="muted small">{ref}</span></h1>
        <button onClick={undo} disabled={!past.current.steps.length}>Undo</button>
        <button onClick={() => run(async () => ((await exportPackage(ref)) ? `Exported ${ref}.` : undefined))} disabled={busy || !saved} title={saved ? undefined : "Save this version first"}>Export…</button>
        <button onClick={tryInApp} disabled={busy || !saved} title={saved ? undefined : "Save this version first"}>New app with it</button>
        {saved
          ? <button className="primary" disabled={busy} onClick={() => edit({ ...m, version: nextVersion(m.id, packages) })}>Start next version</button>
          : <button className="primary" onClick={saveVersion} disabled={busy || problems.length > 0}>{busy ? "Saving…" : "Save version"}</button>}
      </header>
      {note && <p className={`message${note.failed ? " error" : ""}`} role={note.failed ? "alert" : "status"}>{note.text}</p>}
      {saved && <p className="message">{ref} is saved, and a saved version never changes. To change it, start the next version.</p>}
      <div className="bench-main">
        <section className="bench-edit">
          <div className="seg" role="group" aria-label="Part to edit">
            {tabs.map(([t, label]) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{label}</button>)}
          </div>
          <fieldset className="bench-tab" disabled={saved} aria-label={tabs.find(([t]) => t === tab)![1]}>
            {tab === "inside" ? (composite ? <Inside d={d} locked={saved} onChange={change} /> : <Code m={m} onChange={edit} />)
              : tab === "interface" ? <Interface m={m} onChange={edit} />
              : tab === "view" ? <Look m={m} onChange={edit} />
              : tab === "tests" ? <Tests m={m} onChange={edit} />
              : <About m={m} onChange={edit} />}
          </fieldset>
        </section>
        <aside className="inspector" aria-label="Try it">
          {problems.length > 0 && <div className="problems"><strong>Before you can save</strong><ul>{problems.slice(0, 8).map((p, i) => <li key={i}>{p.message}</li>)}</ul></div>}
          <Try d={d} sound={problems.length === 0} locked={saved} onChange={change} />
        </aside>
      </div>
    </main>
  );
};

/** Compose, holding the component's own graph instead of an app's. */
const Inside = ({ d, locked, onChange }: { d: Draft; locked: boolean; onChange: (d: Draft) => void }) => {
  const graph = useMemo(() => openInside(d), [d]);
  const head: Revision = { id: INSIDE, appId: INSIDE, parentId: null, graph, digest: "", author: "user", reason: "", createdAt: "" };
  if (locked) return <p className="muted">Start the next version to change what's inside.</p>;
  return <InsideBench head={head} onPatch={(ops) => {
    const next = applyPatch(graph, ops);
    if (next.ok) onChange(closeInside(d, next.graph, packages));
  }} />;
};

const InsideBench = ({ head, onPatch }: { head: Revision; onPatch: (ops: PatchOp[]) => void }) => {
  const draft = useDraft(head);
  const push = (ops: PatchOp[]) => (draft.setError(null), onPatch(ops), true);
  // Each change goes straight to the component's own draft, so this one never holds any.
  return <Compose draft={{ ...draft, push, connect: (from, to, instead = []) => draft.fits(from, to, instead) && push([...instead, { op: "connect", from, to }]) }} session={null} onSaved={() => undefined} inside />;
};

/** JSON in a box. What doesn't parse stays in the box, with the reason, and goes nowhere. */
const Json = ({ label, value, onChange, rows = 5, hint }: { label: string; value: unknown; onChange: (v: unknown) => void; rows?: number; hint?: string }) => {
  const shown = value === undefined ? "" : JSON.stringify(value, null, 2);
  const [text, setText] = useState(shown);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => (setText(shown), setError(null)), [shown]);
  const apply = () => {
    try {
      onChange(text.trim() ? JSON.parse(text) : undefined);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <label className="form-field">
      <span>{label}</span>
      <textarea className="code-area" rows={rows} spellCheck={false} value={text} aria-invalid={error !== null} onChange={(e) => setText(e.target.value)} onBlur={() => text !== shown && apply()} />
      {hint && <span className="muted small">{hint}</span>}
      {error && <span className="error small" role="alert">{error}</span>}
    </label>
  );
};

const Code = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  if (m.entry.type !== "sandboxed") return null;
  const entry = m.entry;
  return (
    <div className="stack">
      <label className="form-field">
        <span>JavaScript</span>
        <textarea className="code-area tall" spellCheck={false} value={entry.source} onChange={(e) => onChange({ ...m, entry: { ...entry, source: e.target.value } })} />
      </label>
      <p className="muted small">It runs on its own, for at most a second at a time, with no way to reach files, the web or your data. To use one of those, put this inside a component next to a block that can.</p>
      <Json label="What it remembers while open (JSON)" rows={3} value={m.state} onChange={(state) => onChange({ ...m, state: state as Manifest["state"] })} hint='Starting values, like {"way": ""}. Inputs on its Look can change these.' />
    </div>
  );
};

const PORT_NAME = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const CONTRACTS: [string, string][] = [["matter.text@1", "Text"], ["matter.number@1", "Number"], ["matter.boolean@1", "Yes or no"], ["matter.json@1", "Anything (JSON)"], ["matter.list@1", "List"], ["matter.fileRef@1", "A picked file"], ["matter.trigger@1", "Just a nudge"]];

/** A name that can be changed in place; anything that isn't a name is put back. */
const Name = ({ label, value, onChange, taken }: { label: string; value: string; onChange: (to: string) => void; taken?: string[] }) => (
  <input key={value} aria-label={label} defaultValue={value} maxLength={64} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={(e) => { const to = e.target.value.trim(); if (to === value) return; if (PORT_NAME.test(to) && !taken?.includes(to)) onChange(to); else e.target.value = value; }} />
);

const Interface = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  if (m.entry.type === "sandboxed") return <CodePorts m={m} onChange={onChange} />;
  const all = doors(m, packages);
  const settings = knobs(m, packages);
  if (!all.length) return <p className="muted">Put some blocks inside first. What goes in and out of them shows up here.</p>;
  const free = (dir: "inputs" | "outputs", want: string) => { let n = want; for (let i = 2; m.ports[dir]?.[n]; i++) n = `${want}${i}`; return n; };
  const freeSetting = (want: string) => { const have = (m.configSchema?.properties ?? {}) as object; let n = want; for (let i = 2; n in have; i++) n = `${want}${i}`; return n; };
  return (
    <div className="stack">
      <p className="muted small">Pick what other blocks can see and connect to. Everything else stays inside.</p>
      {(["inputs", "outputs"] as const).map((dir) => (
        <div key={dir}>
          <h4>{dir === "inputs" ? "Goes in" : "Comes out"}</h4>
          <ul className="doors">
            {all.filter((x) => x.dir === dir).map((x) => (
              <li key={`${x.end.instance}.${x.end.port}`}>
                <label><input type="checkbox" checked={!!x.name} onChange={(e) => onChange(setDoor(m, x, e.target.checked ? free(dir, x.end.port) : null))} /> {x.end.instance}.{x.end.port} <span className="muted small">{x.port.type} · {x.port.schema}</span></label>
                {/* Giving two inputs one name joins them, so a taken name is fine on the way in. */}
                {x.name && <Name label={`Name for ${x.end.instance}.${x.end.port}`} value={x.name} taken={dir === "outputs" ? Object.keys(m.ports.outputs ?? {}) : undefined} onChange={(to) => onChange(setDoor(m, x, to))} />}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <h4>Settings an app can change</h4>
      {settings.length === 0 && <p className="muted small">None of the blocks inside has settings.</p>}
      <ul className="doors">
        {settings.map((k) => (
          <li key={`${k.instance}.${k.key}`}>
            <label><input type="checkbox" checked={!!k.name} onChange={(e) => onChange(setKnob(m, k, e.target.checked ? freeSetting(k.key) : null))} /> {k.instance}.{k.key}</label>
            {k.name && <code className="small">{k.name}</code>}
          </li>
        ))}
      </ul>
    </div>
  );
};

const CodePorts = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  const rename = (ports: object, from: string, to: string) => Object.fromEntries(Object.entries(ports).map(([k, v]) => [k === from ? to : k, v]));
  return (
    <div className="stack">
      {(["inputs", "outputs"] as const).map((dir) => {
        const ports = m.ports[dir] ?? {};
        const set = (next: object) => onChange({ ...m, ports: { ...m.ports, [dir]: next } });
        return (
          <div key={dir}>
            <h4>{dir === "inputs" ? "Goes in" : "Comes out"}</h4>
            <ul className="doors">
              {Object.entries(ports).map(([name, p]) => (
                <li key={name}>
                  <Name label={`Name of ${name}`} value={name} taken={Object.keys(ports)} onChange={(to) => set(rename(ports, name, to))} />
                  <select aria-label={`What ${name} is`} value={p.schema} onChange={(e) => set({ ...ports, [name]: { type: e.target.value === "matter.trigger@1" ? "event" : "value", schema: e.target.value } })}>
                    {!CONTRACTS.some(([c]) => c === p.schema) && <option value={p.schema}>{p.schema}</option>}
                    {CONTRACTS.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
                  </select>
                  <button className="icon-button danger" type="button" aria-label={`Remove ${name}`} onClick={() => set(Object.fromEntries(Object.entries(ports).filter(([k]) => k !== name)))}><Icon name="delete" /></button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => { let n = dir === "inputs" ? "input" : "output"; for (let i = 2; n in ports; i++) n = `${dir === "inputs" ? "input" : "output"}${i}`; set({ ...ports, [n]: { type: "value", schema: "matter.text@1" } }); }}>Add one</button>
          </div>
        );
      })}
      <Json label="Settings an app can change (JSON Schema)" rows={8} value={m.configSchema} onChange={(s) => onChange({ ...m, configSchema: s as Manifest["configSchema"] })} hint='For example {"type":"object","properties":{"limit":{"type":"integer","default":10}}}' />
    </div>
  );
};

const Look = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  const blocks = Object.keys(insideOf(m)?.instances ?? {});
  const start: UiNode = blocks.length ? { type: "column", children: blocks.map((block) => ({ type: "block", block })) } : { type: "column", children: Object.keys(m.ports.outputs ?? {}).map((o) => ({ type: "text", from: `output:${o}` })) };
  const { ui, ...bare } = m;
  return (
    <div className="stack">
      <p className="muted small">{ui ? "This component draws the view below." : blocks.length ? "It shows every block inside, one under another." : "It shows each thing that comes out."}</p>
      {ui ? <button type="button" onClick={() => onChange(bare)}>Use the plain look</button> : <button type="button" onClick={() => onChange({ ...m, ui: start })}>Arrange it myself</button>}
      {ui && <Json label="View (JSON)" rows={18} value={ui} onChange={(next) => onChange(next ? { ...m, ui: next as UiNode } : bare)} hint="Made of column, row, tabs, text, code, list, image, progress, when, input, button and block. See docs/packages/README.md." />}
    </div>
  );
};

const Tests = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  const [results, setResults] = useState<TestResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const { tests = [], ...bare } = m;
  useEffect(() => setResults(null), [m]);
  const go = async () => {
    setRunning(true);
    setResults(await runComponentTests(m, { packages, implementations, sandbox }).catch((e) => [{ name: "Tests", ok: false, problems: [errorText(e)] }]));
    setRunning(false);
  };
  return (
    <div className="stack">
      <p className="muted small">Tests run before a version is saved. To add one, set things up on the right and press “Keep as a test”.</p>
      <ul className="doors">
        {tests.map((t, i) => {
          const r = results?.[i];
          return (
            <li key={`${i}${t.name}`}>
              <div><strong>{t.name}</strong>{r && <span className={r.ok ? "small" : "small error"}> {r.ok ? "passed" : r.problems.join("; ")}</span>}</div>
              <button type="button" className="icon-button danger" aria-label={`Delete the test ${t.name}`} onClick={() => { const left = tests.filter((_, n) => n !== i); onChange(left.length ? { ...m, tests: left } : bare); }}><Icon name="delete" /></button>
            </li>
          );
        })}
      </ul>
      {tests.length > 0 ? <button type="button" onClick={go} disabled={running}>{running ? "Running…" : "Run tests"}</button> : <p className="muted">No tests yet.</p>}
    </div>
  );
};

const About = ({ m, onChange }: { m: Manifest; onChange: (m: Manifest) => void }) => {
  const access = accessLines(m, packages);
  const set = (key: "title" | "id" | "version" | "description" | "documentation", value: string) => onChange({ ...m, [key]: value });
  return (
    <div className="stack">
      <label className="form-field"><span>Name</span><input value={m.title} maxLength={80} onChange={(e) => set("title", e.target.value)} /></label>
      <label className="form-field"><span>What it's for</span><textarea rows={2} maxLength={2000} value={m.description ?? ""} onChange={(e) => set("description", e.target.value)} /></label>
      <label className="form-field"><span>How to use it</span><textarea rows={5} maxLength={20000} value={m.documentation ?? ""} onChange={(e) => set("documentation", e.target.value)} /></label>
      <label className="form-field"><span>Package id</span><input value={m.id} onChange={(e) => set("id", e.target.value)} /></label>
      <label className="form-field"><span>Version</span><input value={m.version} onChange={(e) => set("version", e.target.value)} /></label>
      <h4>Access it will ask for</h4>
      {access.length ? <ul className="small">{access.map((a) => <li key={a}>{a}</li>)}</ul> : <p className="muted small">None.</p>}
      <h4>Made with</h4>
      {Object.keys(m.dependencies ?? {}).length ? <ul className="small">{Object.entries(m.dependencies!).map(([id, v]) => <li key={id}>{packages.get(`${id}@${v}`)?.title ?? id} <span className="muted">{id}@{v}</span></li>)}</ul> : <p className="muted small">Nothing else.</p>}
    </div>
  );
};

/** The component running on its own, fed by hand. */
const Try = ({ d, sound, locked, onChange }: { d: Draft; sound: boolean; locked: boolean; onChange: (d: Draft) => void }) => {
  const { manifest: m, sample } = d;
  const ref = packageRef(m);
  const [live, setLive] = useState<{ session: Session } | { error: string } | null>(null);
  useEffect(() => {
    if (!sound) return setLive(null);
    let session: Session | undefined;
    const t = setTimeout(() => {
      try {
        session = createSession({
          graph: { schemaVersion: 1, appId: INSIDE, revision: 1, instances: { it: { package: ref, config: sample.config } }, edges: [], layout: { panels: [] } },
          packages: new Map([...packages, [ref, m]]), implementations, host: recordedHost(sample.host, { sandbox }), mode: "test",
        });
        for (const [port, v] of Object.entries(sample.inputs)) if (m.ports.inputs?.[port]) session.feed("it", port, v);
        setLive({ session });
      } catch (e) {
        session?.dispose();
        setLive({ error: errorText(e) });
      }
    }, 300);
    return () => {
      clearTimeout(t);
      session?.dispose();
    };
  }, [m, ref, sample, sound]);

  const set = (part: Partial<Draft["sample"]>) => onChange({ ...d, sample: { ...sample, ...part } });
  const feed = (port: string, v: unknown) => {
    const { [port]: _gone, ...rest } = sample.inputs;
    set({ inputs: v === undefined ? rest : { ...rest, [port]: v } });
  };
  const inputs = Object.entries(m.ports.inputs ?? {});
  return (
    <>
      <h3>Try it</h3>
      {inputs.filter(([, p]) => p.type === "value" || p.type === "query").map(([name, p]) =>
        p.schema === "matter.text@1"
          ? <label key={name} className="form-field"><span>{name}</span><textarea rows={3} value={String(sample.inputs[name] ?? "")} onChange={(e) => feed(name, e.target.value)} /></label>
          : <Json key={name} label={`${name} (JSON)`} rows={2} value={sample.inputs[name]} onChange={(v) => feed(name, v)} />)}
      {Object.keys((m.configSchema?.properties as object) ?? {}).length > 0 && <Json label="Settings (JSON)" rows={3} value={sample.config} onChange={(v) => set({ config: (v ?? {}) as Record<string, unknown> })} />}
      {(m.capabilities?.length ?? 0) > 0 && <Json label="Pretend answers (JSON)" rows={4} value={sample.host} onChange={(v) => set({ host: Array.isArray(v) ? v : [] })} hint={`Nothing real is reached from here. Write what would come back, like [{"operation": "${m.capabilities![0]}", "result": null}]`} />}
      {!sound ? <p className="muted small">It runs here once the problems above are fixed.</p>
        : live === null ? <p className="muted small">Starting…</p>
        : "error" in live ? <p className="error small" role="alert">{live.error}</p>
        : <Running key={live.session.revision + ref} session={live.session} m={m} config={sample.config} onKeep={locked ? undefined : (outputs) => onChange({ ...d, manifest: { ...m, tests: [...(m.tests ?? []), testFrom(`Test ${(m.tests?.length ?? 0) + 1}`, d, outputs)] } })} />}
    </>
  );
};

const Running = ({ session, m, config, onKeep }: { session: Session; m: Manifest; config: Record<string, unknown>; onKeep?: (outputs: Record<string, unknown>) => void }) => {
  useBlock(session, "it");
  const host = useMemo(() => scopedHost(INSIDE, "it"), []);
  const View = blockFor(m)!; // a v2 manifest always has one
  const outputs = Object.entries(m.ports.outputs ?? {}).filter(([, p]) => p.type === "value" || p.type === "query").map(([name]) => [name, session.output("it", name)] as const);
  const ready = outputs.flatMap(([n, s]) => (s.status === "ready" ? [[n, s.value] as const] : []));
  const presses = Object.entries(m.ports.inputs ?? {}).filter(([, p]) => p.type === "event" || p.type === "action");
  const error = session.error("it");
  return (
    <>
      <div className="bench-stage"><BlockBoundary title={m.title}><View instanceId="it" title={m.title} manifest={m} config={config} session={session} host={host} /></BlockBoundary></div>
      {presses.length > 0 && <div className="row">{presses.map(([name]) => <button key={name} onClick={() => void session.send("it", name)}>Send {name}</button>)}</div>}
      {outputs.length > 0 && <h4>What comes out</h4>}
      <dl className="outputs">
        {outputs.map(([name, s]) => <div key={name}><dt>{name}</dt><dd><code>{s.status === "ready" ? JSON.stringify(s.value)?.slice(0, 2000) : s.status === "failed" ? s.error : s.status}</code></dd></div>)}
      </dl>
      {error && <p className="error small" role="alert">{error}</p>}
      {onKeep && ready.length > 0 && !error && <button onClick={() => onKeep(Object.fromEntries(ready))}>Keep as a test</button>}
    </>
  );
};
