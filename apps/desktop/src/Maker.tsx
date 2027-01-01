// Making an app by answering one question. The picture beside it is the app being made.
import { useMemo, useState } from "react";
import { createAppFromGraph, newAppId } from "./apps";
import { Cover } from "./bricks";
import { packages } from "./builtins";
import { DetailsList } from "./data/DetailRow";
import { appLibrary, dataHost, revisionStore, schemaHost } from "./host";
import { Icon } from "./icons";
import { MAX_DETAILS, missing, trackerFor, type Starter } from "./simple";

type Props = { start: Starter; busy: boolean; error: string | null; run: (job: () => Promise<void>) => Promise<void>; onOpen: (appId: string) => void; onBack: () => void };

export const Maker = ({ start, busy, error, run, onOpen, onBack }: Props) => {
  const [appId] = useState(newAppId);
  const [name, setName] = useState(start.name);
  const [details, setDetails] = useState(start.details);
  const lacks = missing({ name, details });
  const made = useMemo(() => (lacks ? null : trackerFor(appId, { name, details })), [appId, name, details, lacks]);

  const make = () =>
    run(async () => {
      if (!made) return;
      // Nothing is kept until the person has allowed the app its access.
      const schema = await schemaHost.register(made.doc);
      await createAppFromGraph(revisionStore, packages, made.graph);
      await appLibrary.rename(appId, made.name);
      await dataHost(appId).createCollection(made.id, made.name, schema);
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
          <p className="muted" role="status">{lacks ?? "You can add and change things later."}</p>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <div className="maker-plate" data-tauri-drag-region><Cover graph={made?.graph} named /></div>
    </main>
  );
};
