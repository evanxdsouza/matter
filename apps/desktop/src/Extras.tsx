// Ready-made additions for the lists an app keeps: each is several blocks, already connected.
import { useEffect, useState } from "react";
import type { Graph } from "@matter/protocol";
import type { PatchOp } from "@matter/runtime";
import { Brick } from "./bricks";
import { packages } from "./builtins";
import { dataHost, schemaHost } from "./host";
import { addNote, extrasFor, type Extra, type Tracked } from "./simple";

type Props = { graph: Graph; list: string; onAdd: (ops: PatchOp[]) => void; onData: () => void; onError: (e: unknown) => void };

export const Extras = ({ graph, list, onAdd, onData, onError }: Props) => {
  const [tracked, setTracked] = useState<Tracked[]>([]);
  const [about, setAbout] = useState(list);
  const { appId } = graph;
  useEffect(() => {
    let gone = false;
    Promise.all([dataHost(appId).collections(), schemaHost.list()]).then(
      ([collections, schemas]) => {
        if (!gone) setTracked(collections.flatMap((c) => schemas.filter((s) => s.ref === c.schema).map((s) => ({ id: c.id, name: c.name, doc: s.doc }))));
      },
      (e) => !gone && onError(e),
    );
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onError only reports; a new one is no reason to read again
  }, [appId]);
  const topic = tracked.find((t) => t.id === about) ?? tracked[0];
  const extras = topic ? extrasFor(graph, topic) : [];
  return (
    <div className="extras">
      <NoteCard onAdd={(text) => onAdd(addNote(graph, text))} />
      <details open={tracked.length > 0}>
        <summary>For a list you keep</summary>
        {tracked.length > 1 && (
          <label>
            Which list
            <select value={topic?.id} onChange={(e) => setAbout(e.target.value)}>
              {tracked.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        {tracked.length === 0 && (
          <div className="extra">
            <Brick of={packages.get("matter.collection-query@1.1.0")} />
            <p className="muted small">This app keeps no lists, and it doesn't have to. Make one and you can add tables, forms and counts.</p>
            <div className="row"><button onClick={onData}>Make a list</button></div>
          </div>
        )}
        {extras.map((x) => <ExtraCard key={`${topic!.id}:${x.id}`} extra={x} onAdd={onAdd} />)}
      </details>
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
