// Asking for a change to the app that's open, watching it being made, and deciding. What's on screen
// is the engine's own log of finished work; there is no progress here that didn't happen.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { schemaRef, type PackageIndex, type SchemaDefinition } from "@matter/protocol";
import { createEvolution, isOver, isWorking, PHASES, type Evolution, type EvolutionState, type Outcome, type Review, type Revision, type StageKit, type Trouble } from "@matter/runtime";
import { describeOp } from "./agent";
import { collectionShapes } from "./Assistant";
import { packages } from "./builtins";
import { draftHost, errorText, evolutionHost } from "./host";
import { Icon } from "./icons";
import { refreshPackages, shelf } from "./install";
import { Connect, useModel } from "./Model";
import { implementations, loadPins, loadSchemas, sandbox } from "./runtime";
import { nameOf } from "./simple";
import { draftFrom } from "./studio/draft";
import { Trial } from "./Trial";

const WAYS = [
  { label: "Change this app", hint: "Put the summary above the list, and make it bigger" },
  { label: "Add something it can do", hint: "Count the words, and say how long it takes to read" },
  { label: "Make something work differently", hint: "Keep the line breaks when it tidies the text" },
  { label: "Fix a problem", hint: "It stops when the file has an empty line" },
];

export type Running = { evolution: Evolution; kit: StageKit };

const useEvolution = (e: Evolution): EvolutionState => useSyncExternalStore(e.subscribe, () => e.state);

type Props = { name: string; head: Revision; running: Running | null; trouble: Trouble[]; onRunning: (r: Running | null) => void; onSaved: (r: Revision) => void };

export const Evolve = ({ name, head, running, trouble, onRunning, onSaved }: Props) => {
  const model = useModel();
  const [changing, setChanging] = useState(false);
  if (running) return <Progress {...running} onSaved={onSaved} onAgain={() => onRunning(null)} />;
  if (!model.status) return <div className="page"><p className={model.error ? "error" : "muted"} role={model.error ? "alert" : undefined}>{model.error ?? "Checking…"}</p></div>;
  return (
    <div className="page evolve">
      <h2>What should {name} do differently?</h2>
      <p className="muted">Say it in your own words. Matter works out the change, tries it on sample data and shows you. Your app stays as it is until you approve.</p>
      {!model.status.connected || changing ? (
        <div className="evolve-card"><Connect status={model.status} onDone={(s) => (model.set(s), setChanging(!s.connected))} onCancel={model.status.connected ? () => setChanging(false) : undefined} /></div>
      ) : (
        <>
          <Ask name={name} head={head} trouble={trouble} onRunning={onRunning} />
          <p className="muted small">Asks {model.status.model}{model.status.endpoint ? ` at ${model.status.endpoint}` : ", from Anthropic"}, with your key. <button className="link" onClick={() => setChanging(true)}>Change</button></p>
        </>
      )}
    </div>
  );
};

const Ask = ({ name, head, trouble, onRunning }: Pick<Props, "name" | "head" | "trouble" | "onRunning">) => {
  const [way, setWay] = useState(trouble.length ? 3 : 1);
  const [text, setText] = useState("");
  const [shareLists, setShareLists] = useState(false);
  const [shareTrouble, setShareTrouble] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const broken = trouble.map((t) => nameOf(head.graph, t.block.split("/")[0]!));

  const begin = async () => {
    setBusy(true);
    setError(null);
    try {
      const schemas = new Map<string, SchemaDefinition>();
      const pins = new Map<string, string>();
      const [lists] = await Promise.all([shareLists ? collectionShapes(head.appId) : undefined, loadSchemas(schemas), loadPins(head.graph, pins)]);
      const kit = { implementations, sandbox };
      const evolution = createEvolution({
        name, head, packages: new Map(packages), shelf, kit, schemas: [...schemas.values()], pins, step: evolutionHost.step, host: evolutionHost, lists,
        trouble: shareTrouble ? trouble : undefined,
        keep: (m) => draftHost.save(draftFrom(m, packages)),
      });
      onRunning({ evolution, kit: { ...kit, schemas, pins } });
      void evolution.start(text);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="evolve-card" onSubmit={(e) => { e.preventDefault(); void begin(); }}>
      {broken.length > 0 && <p className="small">{broken.join(" and ")} {broken.length > 1 ? "aren't" : "isn't"} working right now. If you want that fixed, say what you expected to happen.</p>}
      <div className="row" role="group" aria-label="What kind of change">
        {WAYS.map((w, i) => <button key={w.label} type="button" aria-pressed={i === way} className={i === way ? "chosen" : undefined} onClick={() => setWay(i)}>{w.label}</button>)}
      </div>
      <textarea aria-label={WAYS[way]!.label} rows={4} maxLength={2000} placeholder={WAYS[way]!.hint} value={text} onChange={(e) => setText(e.target.value)} />
      <label className="small"><input type="checkbox" checked={shareLists} onChange={(e) => setShareLists(e.target.checked)} /> Let the model see the names and fields of this app's lists</label>
      {trouble.length > 0 && <label className="small"><input type="checkbox" checked={shareTrouble} onChange={(e) => setShareTrouble(e.target.checked)} /> Tell it which parts are failing, by error code only</label>}
      <p className="muted small">The model sees how the app is put together and the settings of its parts. It never sees your entries or files. Settings named like a key or password, and long text, are hidden from it; short text in other settings isn't, and neither is what you type above.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div><button className="primary" disabled={busy || !text.trim()}>Work it out</button></div>
    </form>
  );
};

const Tests = ({ results }: { results: readonly Outcome[] }) => (
  <ul className="tests small">{results.map((r, i) => <li key={i} className={r.ok ? "" : "failed"}><b>{r.ok ? "Passed" : "Failed"}</b> {r.name}{r.problems.map((p) => <p key={p} className="muted">{p}</p>)}</li>)}</ul>
);

const Spending = ({ s }: { s: EvolutionState["spent"] }) => (
  <p className="muted small">
    {s.requests} request{s.requests === 1 ? "" : "s"}{s.models.length ? ` to ${s.models.join(", ")}` : ""}
    {s.input + s.output > 0 && `, ${s.input.toLocaleString()} tokens in and ${s.output.toLocaleString()} out`}
    {s.uncounted && ", and the provider didn't count all of them"}
    {s.cost !== null && s.cost > 0 && `, about $${s.cost.toFixed(s.cost < 0.1 ? 3 : 2)} at list price`}.
  </p>
);

const Progress = ({ evolution, kit, onSaved, onAgain }: Running & { onSaved: (r: Revision) => void; onAgain: () => void }) => {
  const s = useEvolution(evolution);
  const [text, setText] = useState("");
  const latest = useRef<HTMLLIElement>(null);
  useEffect(() => void latest.current?.scrollIntoView({ block: "nearest" }), [s.log.length]);
  const say = (send: (t: string) => Promise<void>) => (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    void send(t);
  };
  const approve = async () => {
    await evolution.approve();
    const { revision } = evolution.state;
    if (!revision) return;
    await refreshPackages();
    onSaved(revision);
  };
  const review = s.review;
  const index = useMemo(() => evolution.packages(), [evolution, review]);
  return (
    <div className="page evolve" data-phase={s.phase}>
      <header className="row evolve-head">
        <div>
          <h2>{s.phase === "awaiting" ? "Here's the change" : s.ended ? "No change made" : s.phase === "clarifying" ? "One question" : "Working on it"}</h2>
          <p className="muted" role="status">{PHASES[s.phase].means}</p>
        </div>
        {isWorking(s.phase) && s.phase !== "applying" && <button onClick={evolution.cancel}>Stop</button>}
        {isOver(s.phase) && <button onClick={onAgain}>Ask for something else</button>}
      </header>
      {s.ended && (
        <div className="evolve-card" role="alert">
          <p>{s.ended.message}</p>
          {s.ended.instead && <p><b>What you could do:</b> {s.ended.instead}</p>}
          {s.drafts.length > 0 && <p className="muted small">What was written so far is in the workshop, not installed: {s.drafts.map((d) => d.title).join(", ")}.</p>}
        </div>
      )}
      {s.question && (
        <form className="evolve-card" onSubmit={say(evolution.answer)}>
          <p>{s.question}</p>
          <input aria-label="Your answer" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="row"><button className="primary" disabled={!text.trim()}>Answer</button><button type="button" onClick={evolution.cancel}>Stop</button></div>
        </form>
      )}
      {review && !isOver(s.phase) && (
        <>
          {s.log.at(-1)?.ok === false && <p className="error" role="alert">{s.log.at(-1)!.what}. You can approve it again, ask for something different, or turn it down.</p>}
          <ReviewPage r={review} packages={index} kit={kit} />
          <form className="evolve-card decide" onSubmit={say(evolution.revise)}>
            <div className="row">
              <button type="button" className="primary" disabled={s.phase !== "awaiting"} onClick={() => void approve()}>{s.phase === "applying" ? "Saving…" : "Approve and save"}</button>
              <button type="button" disabled={s.phase !== "awaiting"} onClick={evolution.reject}>Turn down</button>
            </div>
            <label className="small">Or say what should be different<textarea rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></label>
            <div><button disabled={!text.trim() || s.phase !== "awaiting"}>Ask for that</button></div>
          </form>
        </>
      )}
      <details open={!review}>
        <summary>What's been done</summary>
        <ol className="happened">
          {s.log.map((h, i) => (
            <li key={i} ref={i === s.log.length - 1 ? latest : undefined} className={h.ok ? "" : "failed"}>
              {h.what}
              {h.results && <details><summary className="small">{h.results.filter((r) => r.ok).length} of {h.results.length} passed</summary><Tests results={h.results} /></details>}
            </li>
          ))}
          {isWorking(s.phase) && s.saying && <li className="muted">{s.saying}</li>}
        </ol>
      </details>
      <Spending s={s.spent} />
    </div>
  );
};

const List = ({ title, items, none, note }: { title: string; items: readonly string[]; none?: string; note?: string }) =>
  items.length || none ? <section><h3>{title}</h3>{items.length ? <div><ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>{note && <p className="muted small">{note}</p>}</div> : <p>{none}</p>}</section> : null;

const ReviewPage = ({ r, packages: index, kit }: { r: Review; packages: PackageIndex; kit: StageKit }) => {
  const all = useMemo<StageKit>(() => ({ ...kit, schemas: new Map([...kit.schemas, ...r.change.schemas.map((s) => [schemaRef(s), s] as const)]), pins: new Map([...kit.pins, ...r.change.lists.map((l) => [l.id, l.schema] as const)]) }), [kit, r]);
  const title = (ref: string) => index.get(ref)?.title ?? ref;
  const breaks = r.upgrades.flatMap((u) => [
    ...u.interface.map((c) => `${title(u.to)}: ${c.text}`),
    ...u.oldTests.filter((t) => !t.ok).map((t) => `${title(u.to)} no longer passes its old test "${t.name}"`),
  ]);
  return (
    <>
      <div className="evolve-card answers">
        <section><h3>You asked for</h3><p className="asked">{r.change.request}</p></section>
        <section><h3>What's missing today</h3><p>{r.limitation}</p></section>
        <section><h3>What you'll get</h3><p>{r.change.summary}</p></section>
        <List title="What changes" items={[...r.changes.map((c) => c.text), ...r.change.lists.map((l) => `A new, empty list: ${l.name}.`)]} />
        <List title="What stays exactly as it is" items={r.kept} none="Every part is touched in some way." />
        <List title="What's taken away, and why" items={r.removes.map((x) => `${x.block}: ${x.because}`)} />
        <List
          title="What's new, and what was already there"
          items={[...r.made.map((m) => `${m.title} was made for this. ${m.entry.type === "sandboxed" ? "It's new code, sealed off from your files, lists and the web." : "It's put together from parts that exist."}`), ...r.reused.map((p) => `${title(p)} already existed.`)]}
          none="Nothing. It uses what's in the app already."
        />
        <List title="New versions: what to know" items={breaks} />
        <List title="Other apps" items={r.report.alsoUsed.map((u) => `${u.app} stays on ${u.package}.`)} />
        <List title="New access it needs" items={r.report.access} none="None." note="You'll be asked about this when you approve. Saying no there saves nothing." />
        <List title="Access it gives up" items={r.report.drops} />
        <section>
          <h3>Was it tested?</h3>
          <p>{r.change.tests.length} checks ran on sample data and passed. The model wrote most of them. Matter also checked that each new part's tests really look at what it does, gave it awkward input, and compared the rest of the app with today's. It hasn't been tried on your own data.</p>
        </section>
        <section><h3>Can it be undone?</h3><p>Yes, from History, for as long as the parts it changed haven't been changed again. Your entries stay either way{r.change.lists.length ? ", and so does the new list" : ""}.</p></section>
      </div>
      <Trial review={r} packages={index} kit={all} />
      <details>
        <summary>Details</summary>
        <div className="evolve-card">
          <h3>Every check</h3>
          <Tests results={r.change.tests} />
          <h3>Every step</h3>
          <ul className="small">{r.ops.map((op, i) => <li key={i}>{describeOp(op)}</li>)}</ul>
          <h3>Exact versions it brings</h3>
          {r.change.packages.length ? <ul className="small">{r.change.packages.map((p) => <li key={p.digest}>{p.manifest.id}@{p.manifest.version} <span className="muted">{p.digest.slice(0, 19)}…</span>{p.manifest.dependencies && ` made with ${Object.entries(p.manifest.dependencies).map(([id, v]) => `${id}@${v}`).join(", ")}`}</li>)}</ul> : <p className="small">None.</p>}
          {r.made.map((m) => (
            <details key={m.id}><summary>{m.title}: {m.entry.type === "sandboxed" ? "code" : "how it's put together"}</summary><pre className="text-code">{m.entry.type === "sandboxed" ? m.entry.source : JSON.stringify(m.entry, null, 2)}</pre><details><summary className="small">Whole manifest</summary><pre className="text-code">{JSON.stringify(m, null, 2)}</pre></details></details>
          ))}
        </div>
      </details>
    </>
  );
};

/** The rail's button: says when something is going on or waiting. */
export const EvolveTab = ({ running, current, onOpen }: { running: Running | null; current: boolean; onOpen: () => void }) => (
  <button className="tab" aria-current={current ? "page" : undefined} onClick={onOpen}><Icon name="evolve" />Evolve{running && <Dot evolution={running.evolution} />}</button>
);
const Dot = ({ evolution }: { evolution: Evolution }) => {
  const { phase } = useEvolution(evolution);
  return isOver(phase) ? null : <span className="badge">{phase === "awaiting" || phase === "clarifying" ? "Your turn" : "Working"}</span>;
};
