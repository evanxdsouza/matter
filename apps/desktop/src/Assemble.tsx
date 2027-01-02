// Making an app by choosing its parts first. Each one joins up with what's already there if there's
// one clear way, and asks if there are several. Nothing is saved until the app is made.
import { useEffect, useState } from "react";
import type { Graph } from "@matter/protocol";
import type { Revision } from "@matter/runtime";
import { blankGraph, newAppId } from "./apps";
import { Brick, Cover } from "./bricks";
import { packages } from "./builtins";
import { addOps } from "./connect";
import { Icon } from "./icons";
import { Picker } from "./Picker";
import { Connections } from "./settings";
import { nameOf, removeOps } from "./simple";
import { useDraft } from "./useDraft";

type Props = { busy: boolean; error: string | null; onMake: (graph: Graph) => void; onBack: () => void };

export const Assemble = ({ busy, error, onMake, onBack }: Props) => {
  const [head] = useState((): Revision => {
    const appId = newAppId();
    return { id: appId, appId, parentId: null, graph: blankGraph(appId), digest: "", author: "user", reason: "", createdAt: "" };
  });
  const draft = useDraft(head);
  const { graph, errors, push, discard } = draft;
  const ids = Object.keys(graph.instances);
  const [open, setOpen] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only on the way out
  useEffect(() => discard, []);
  return (
    <main className="assemble">
      <header data-tauri-drag-region>
        <button className="tab maker-back" onClick={onBack} disabled={busy}><Icon name="back" />Back</button>
        <h1>Build from components</h1>
        <p className="muted">Choose what your app needs, in the order things happen. Matter joins up what fits.</p>
      </header>
      <div className="assemble-main">
        <section className="assemble-pick" aria-label="Components"><Picker graph={graph} near={ids.at(-1)} autoFocus onPick={(m) => {
          const { id, ops, link, choices } = addOps(graph, packages, m, { region: "main", near: ids.at(-1) });
          if (push(ops)) setOpen(!link && choices ? id : null);
        }} /></section>
        <section className="assemble-app" aria-label="Your app">
          <Cover graph={graph} named />
          {ids.length === 0 && <p className="muted">Pick something on the left to begin.</p>}
          <ol>
            {ids.map((id) => {
              const from = graph.edges.filter((e) => e.to.instance === id).map((e) => nameOf(graph, e.from.instance));
              // A press it could take, such as a reset, isn't something it's waiting for.
              const takes = Object.values(packages.get(graph.instances[id]!.package)?.ports.inputs ?? {}).some((p) => p.type === "value" || p.type === "query");
              return (
                <li key={id}>
                  <Brick of={packages.get(graph.instances[id]!.package)} />
                  <div><strong>{nameOf(graph, id)}</strong><p className="muted small">{from.length ? `From ${[...new Set(from)].join(" and ")}` : takes ? "Not connected to anything yet" : "Starts things off"}</p></div>
                  {takes && ids.length > 1 && <button aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>Connect</button>}
                  <button className="icon-button danger" aria-label={`Take out ${nameOf(graph, id)}`} title="Take out" onClick={() => push(removeOps(graph, id))}><Icon name="delete" /></button>
                  {open === id && <Connections id={id} draft={draft} onSelect={setOpen} />}
                </li>
              );
            })}
          </ol>
          {(error ?? draft.error) && <p className="error" role="alert">{error ?? draft.error}</p>}
          {errors.length > 0 && <ul className="error small" role="alert">{errors.map((d, i) => <li key={i}>{d.message}</li>)}</ul>}
          <div className="actions">
            <button className="primary" disabled={busy || !ids.length || errors.length > 0} onClick={() => onMake(graph)}>{busy ? "Making it…" : "Make my app"}</button>
            <button disabled={!draft.count} onClick={draft.undo}>Undo</button>
          </div>
        </section>
      </div>
    </main>
  );
};
