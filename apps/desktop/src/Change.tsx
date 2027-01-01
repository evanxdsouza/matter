// Changing an app in plain words: what's in it, and what could be added. Compose is still there
// for anyone who wants to wire blocks themselves.
import { useEffect, useMemo, useState } from "react";
import type { Region } from "@matter/protocol";
import { MAX_OPS, type PatchOp, type Revision } from "@matter/runtime";
import { Brick, Cover } from "./bricks";
import { packages } from "./builtins";
import { draftOf, plain, saveDraft } from "./draft";
import { dataHost, errorText, isHostError, revisionStore, schemaHost } from "./host";
import { Icon } from "./icons";
import { addNote, extrasFor, moveOps, nameOf, removeOps, renameOps, type Extra, type Tracked } from "./simple";

const PLACES: Record<Region, string> = { left: "Left", main: "Middle", right: "Right", bottom: "Bottom" };

export const Change = ({ head, list, onSaved, onAdvanced, onData }: { head: Revision; list: string; onSaved: (r: Revision) => void; onAdvanced: () => void; onData: () => void }) => {
  // One entry per thing the person did, so Undo takes back a whole step and not one of its links.
  const [steps, setSteps] = useState<PatchOp[][]>([]);
  const [tracked, setTracked] = useState<Tracked[]>([]);
  const [about, setAbout] = useState(list);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    Promise.all([dataHost(head.appId).collections(), schemaHost.list()]).then(
      ([collections, schemas]) => {
        if (!gone) setTracked(collections.flatMap((c) => schemas.filter((s) => s.ref === c.schema).map((s) => ({ id: c.id, name: c.name, doc: s.doc }))));
      },
      (e) => !gone && setError(errorText(e)),
    );
    return () => void (gone = true);
  }, [head.appId]);

  const { graph, diagnostics } = useMemo(() => draftOf(head.graph, steps.flat(), packages), [head, steps]);
  const broken = plain(diagnostics);
  const topic = tracked.find((t) => t.id === about) ?? tracked[0];
  const extras = topic ? extrasFor(graph, topic) : [];

  const push = (ops: PatchOp[]) => {
    if (steps.flat().length + ops.length > MAX_OPS) return setError("That's a lot of changes at once. Save these, then carry on.");
    setError(null);
    setSteps((s) => [...s, ops]);
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await saveDraft(revisionStore, packages, head, steps.flat(), `changed ${steps.length} thing${steps.length > 1 ? "s" : ""}`);
      if (!r.ok) return setError(r.error);
      onSaved(r.revision);
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not saved: what you added needs the access you declined." : errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="compose">
      <div className="compose-bar" data-tauri-drag-region>
        <span className="muted" role="status">{steps.length ? `${steps.length} change${steps.length > 1 ? "s" : ""} not saved yet` : "Add, move or remove anything. Your entries stay safe."}</span>
        <button onClick={() => setSteps((s) => s.slice(0, -1))} disabled={!steps.length}>Undo</button>
        <button className="primary" onClick={save} disabled={!steps.length || !!broken || saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
      {(error || broken) && <p className="message error" role="alert">{error ?? broken}</p>}
      <div className="change-main">
        <section className="change-now">
          <Cover graph={graph} named />
          <h2>In your app</h2>
          {graph.layout.panels.length === 0 && <p className="muted">Nothing yet.</p>}
          <ul className="parts">
            {graph.layout.panels.map((p) => {
              const name = nameOf(graph, p.instance);
              return (
                <li key={p.instance}>
                  <Brick of={packages.get(graph.instances[p.instance]?.package ?? "")} />
                  <input
                    key={name}
                    aria-label={`Name of ${name}`}
                    defaultValue={name}
                    maxLength={80}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    onBlur={(e) => {
                      const to = e.target.value.trim();
                      if (!to) e.target.value = name;
                      else if (to !== name) push(renameOps(graph, p.instance, to));
                    }}
                  />
                  <select aria-label={`Where ${name} goes`} value={p.region} onChange={(e) => push(moveOps(graph, p.instance, e.target.value as Region))}>
                    {Object.entries(PLACES).map(([region, label]) => <option key={region} value={region}>{label}</option>)}
                  </select>
                  <button className="icon-button" aria-label={`Remove ${name}`} title="Remove" onClick={() => push(removeOps(graph, p.instance))}><Icon name="close" /></button>
                </li>
              );
            })}
          </ul>
        </section>
        <aside className="inspector extras" aria-label="Add something">
          <h2>Add something</h2>
          {tracked.length > 1 && (
            <label>
              For
              <select value={topic?.id} onChange={(e) => setAbout(e.target.value)}>
                {tracked.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          )}
          {tracked.length === 0 && (
            <section className="extra">
              <Brick of={packages.get("matter.collection-query@1.1.0")} />
              <div><h3>A list</h3><p className="muted small">This app keeps no lists, and it doesn't have to. Make one and you can add tables, forms and counts.</p></div>
              <div className="row"><button onClick={onData} disabled={steps.length > 0} title={steps.length ? "Save or undo your changes first" : undefined}>Make a list</button></div>
            </section>
          )}
          {extras.map((x) => <ExtraCard key={`${topic!.id}:${x.id}`} extra={x} onAdd={push} />)}
          <NoteCard onAdd={(text) => push(addNote(graph, text))} />
          <div className="advanced">
            <p className="muted small">Want to wire blocks together yourself?</p>
            <button onClick={onAdvanced} disabled={steps.length > 0} title={steps.length ? "Save or undo your changes first" : undefined}>Put blocks together</button>
          </div>
        </aside>
      </div>
    </div>
  );
};

const ExtraCard = ({ extra, onAdd }: { extra: Extra; onAdd: (ops: PatchOp[]) => void }) => {
  const [picked, setPicked] = useState(0);
  const option = extra.options[picked] ?? extra.options[0]!;
  return (
    <section className="extra">
      <Brick of={packages.get(extra.block)} />
      <div>
        <h3>{extra.title}</h3>
        <p className="muted small">{extra.about}</p>
      </div>
      <div className="row">
        {option.label && (
          <select aria-label={`Which ${extra.title.toLowerCase()}`} value={extra.options.indexOf(option)} onChange={(e) => setPicked(Number(e.target.value))}>
            {extra.options.map((o, i) => <option key={o.label} value={i}>{o.label}</option>)}
          </select>
        )}
        <button onClick={() => onAdd(option.ops)} aria-label={`Add ${extra.title.toLowerCase()}`}>Add</button>
      </div>
    </section>
  );
};

const NoteCard = ({ onAdd }: { onAdd: (text: string) => void }) => {
  const [text, setText] = useState("");
  return (
    <form
      className="extra"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(text.trim());
        setText("");
      }}
    >
      <Brick of={packages.get("matter.message@1.0.0")} />
      <div>
        <h3>Note</h3>
        <p className="muted small">A few words that stay on the screen.</p>
      </div>
      <div className="row">
        <input aria-label="What the note says" placeholder="Ring the desk before 5pm" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        <button disabled={!text.trim()} aria-label="Add note">Add</button>
      </div>
    </form>
  );
};
