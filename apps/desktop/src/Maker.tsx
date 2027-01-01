// Making an app by answering one question. The picture beside it is the app being made.
import { useMemo, useState } from "react";
import { createAppFromGraph, newAppId } from "./apps";
import { Cover } from "./bricks";
import { packages } from "./builtins";
import { DetailsList } from "./data/DetailRow";
import { errorText, newAppStore } from "./host";
import { Icon } from "./icons";
import { MAX_DETAILS, missing, trackerFor, type Starter } from "./simple";

type Props = { start: Starter; busy: boolean; error: string | null; run: (job: () => Promise<void>) => Promise<void>; onOpen: (appId: string) => void; onBack: () => void };

export const Maker = ({ start, busy, error, run, onOpen, onBack }: Props) => {
  const [appId] = useState(newAppId);
  const [name, setName] = useState(start.name);
  const [details, setDetails] = useState(start.details);
  const lacks = missing({ name, details });
  const { made, wrong } = useMemo(() => {
    if (lacks) return { made: null, wrong: null };
    try {
      return { made: trackerFor(appId, { name, details }), wrong: null };
    } catch (e) {
      // A mix of details the data rules don't allow. Say which; don't take the screen down.
      return { made: null, wrong: errorText(e) };
    }
  }, [appId, name, details, lacks]);

  const make = () =>
    run(async () => {
      if (!made) return;
      // Nothing is kept until the person has allowed the app its access, and then it's all kept at once.
      const schema = `${made.doc.id}@${made.doc.version}`;
      await createAppFromGraph(newAppStore({ name: made.name, schemas: [made.doc], collections: [{ id: made.id, name: made.name, schema }] }), packages, made.graph);
      onOpen(appId);
    });

  return (
    <main className="maker">
      <form className="maker-side" onSubmit={(e) => (e.preventDefault(), void make())}>
        <button type="button" className="tab maker-back" onClick={onBack} disabled={busy}><Icon name="back" />Back</button>
        <label className="maker-name">
          <span>I want to keep track of</span>
          <input value={name} autoFocus={!start.name} maxLength={60} placeholder="Stories, clients, recipes…" onChange={(e) => setName(e.target.value)} />
        </label>
        <DetailsList details={details} max={MAX_DETAILS} onChange={setDetails} />
        <div className="maker-go">
          <button className="primary" disabled={busy || !made}>{busy ? "Making it…" : "Make my app"}</button>
          <p className="muted" role="status">{lacks ?? wrong ?? "You can add and change things later."}</p>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <div className="maker-plate" data-tauri-drag-region><Cover graph={made?.graph} named /></div>
    </main>
  );
};
