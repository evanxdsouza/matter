// Views for the generic library. They draw what the session holds and report a person's input
// back to it; every computation, read and write happens in the session's block implementations.
import { useState, type ComponentType } from "react";
import type { ActionResult, Dataset, RecordValue } from "@matter/protocol";
import type { Session } from "@matter/runtime";
import { Panel, useBlock, useInput, type BlockProps } from "./shared";

const cell = (v: unknown) => (Array.isArray(v) ? v.join("; ") : v == null ? "" : String(v));
const columnsOf = (config: Record<string, unknown>, ds: Dataset) =>
  Array.isArray(config.columns) && config.columns.length
    ? (config.columns as string[])
    : (ds.fields ?? [...new Set(ds.records.flatMap((r) => Object.keys(r.values)))].slice(0, 8));
const label = (config: Record<string, unknown>, r: { id: string; values: Record<string, unknown> }) =>
  cell(typeof config.labelField === "string" ? r.values[config.labelField] : undefined) || r.id;

/** Why a block has nothing to show: still loading, waiting on an input, or the last thing that went wrong. */
const Status = ({ session, instanceId, empty }: { session: Session; instanceId: string; empty?: string }) => {
  useBlock(session, instanceId);
  const life = session.lifecycle(instanceId);
  const last = session.diagnostics().find((d) => d.instance === instanceId)?.log.at(-1);
  if (life === "failed" || last?.level === "error" || last?.level === "denied") {
    return <p className="error" role="alert">{last?.message ?? "This block failed."}</p>;
  }
  if (life === "loading" || life === "running") return <p className="muted">Loading…</p>;
  return empty ? <p className="empty muted">{empty}</p> : null;
};

const Result = ({ result }: { result: ActionResult | null }) =>
  result === null ? null : result.ok ? <p className="muted small" role="status">Done.</p> : <p className="error" role="alert">{result.message}</p>;

const Table = ({ instanceId, title, config, session }: BlockProps) => {
  const ds = useInput<Dataset>(session, instanceId, "records");
  const [picked, setPicked] = useState<string | null>(null);
  if (!ds) return <Panel title={title}><Status session={session} instanceId={instanceId} empty="Connect records to show them here." /></Panel>;
  const cols = columnsOf(config, ds);
  const pick = (r: Dataset["records"][number]) => {
    setPicked(r.id);
    void session.dispatch(instanceId, "selected", { ...r, collection: ds.collection, ...(ds.fields ? { fields: ds.fields } : {}) } satisfies RecordValue);
  };
  return (
    <Panel title={title}>
      {ds.records.length === 0 ? (
        <p className="empty muted">No records.</p>
      ) : (
        <table className="dtable">
          <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {ds.records.map((r) => (
              <tr key={r.id} aria-selected={picked === r.id} onClick={() => pick(r)}>
                {cols.map((c) => <td key={c}>{cell(r.values[c])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
};

const RecordSelector = ({ instanceId, title, config, session }: BlockProps) => {
  const ds = useInput<Dataset>(session, instanceId, "records");
  const out = session.output(instanceId, "selected");
  const current = out.status === "ready" && out.value ? (out.value as RecordValue).id : "";
  if (!ds) return <Panel title={title}><Status session={session} instanceId={instanceId} empty="Connect records to pick from." /></Panel>;
  return (
    <Panel title={title}>
      <select aria-label={title} value={current} onChange={(e) => void session.dispatch(instanceId, "selected", { id: e.target.value || null })}>
        <option value="">Pick one…</option>
        {ds.records.map((r) => <option key={r.id} value={r.id}>{label(config, r)}</option>)}
      </select>
      {out.status === "ready" && out.value === null && current === "" && <p className="muted small">The picked record is no longer in the list.</p>}
    </Panel>
  );
};

const RecordDetail = ({ instanceId, title, session }: BlockProps) => {
  const rec = useInput<RecordValue | null>(session, instanceId, "record");
  return (
    <Panel title={title}>
      {rec ? (
        <dl className="detail">
          {Object.entries(rec.values).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{cell(v)}</dd></div>)}
        </dl>
      ) : (
        <Status session={session} instanceId={instanceId} empty="Nothing selected." />
      )}
    </Panel>
  );
};

const Display = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const s = session.input(instanceId, "value");
  return (
    <Panel title={typeof config.label === "string" ? config.label : title}>
      {s.status === "ready" ? <p className="big">{s.value === null ? "—" : cell(s.value)}</p> : <Status session={session} instanceId={instanceId} empty="Connect a value to show it." />}
    </Panel>
  );
};

const Button = ({ instanceId, title, config, session }: BlockProps) => {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    setResult((await session.dispatch(instanceId, "press")) ?? null);
    setBusy(false);
  };
  return (
    <Panel title={title}>
      <button className="primary" disabled={busy || session.mode === "preview"} onClick={() => void press()}>{typeof config.label === "string" ? config.label : "Run"}</button>
      <Result result={result} />
    </Panel>
  );
};

/** Create, Update and Delete Record. Delete asks first, and only a person's confirm here runs it. */
const Action = ({ instanceId, title, config, session, onRecord, confirm }: BlockProps & { onRecord?: boolean; confirm?: boolean }) => {
  useBlock(session, instanceId);
  const [asking, setAsking] = useState(false);
  const target = session.input(instanceId, "record");
  const rec = target.status === "ready" ? (target.value as RecordValue | null) : null;
  const run = async () => {
    setAsking(false);
    await session.invoke(instanceId, "run");
  };
  return (
    <Panel title={title}>
      {config.collectionId === undefined && <p className="error">Set which collection this block writes to.</p>}
      {onRecord && <p className="muted small">{rec ? `On: ${label(config, rec)}` : "No record selected."}</p>}
      {asking ? (
        <div className="row">
          <span>Delete this record? This can't be undone.</span>
          <button className="danger" onClick={() => void run()}>Delete</button>
          <button onClick={() => setAsking(false)}>Cancel</button>
        </div>
      ) : (
        <button disabled={session.mode === "preview" || session.lifecycle(instanceId) === "running"} onClick={() => (confirm ? setAsking(true) : void run())}>
          {session.lifecycle(instanceId) === "running" ? "Working…" : title}
        </button>
      )}
      <Result result={session.lastResult(instanceId)} />
    </Panel>
  );
};

/** Blocks with nothing to draw: what they're doing and what they last produced. */
const Inspect = ({ instanceId, title, session }: BlockProps) => {
  useBlock(session, instanceId);
  const d = session.diagnostics().find((x) => x.instance === instanceId);
  return (
    <Panel title={title}>
      {d && Object.entries(d.outputs).map(([port, s]) => <p key={port} className="small"><b>{port}</b>: {s}</p>)}
      <Status session={session} instanceId={instanceId} />
    </Panel>
  );
};

export const genericViews = new Map<string, ComponentType<BlockProps>>([
  ["table", Table],
  ["recordSelector", RecordSelector],
  ["recordDetail", RecordDetail],
  ["display", Display],
  ["button", Button],
  ["createRecord", Action],
  ["updateRecord", (p: BlockProps) => <Action {...p} onRecord />],
  ["deleteRecord", (p: BlockProps) => <Action {...p} onRecord confirm />],
]);
export const inspectView = Inspect;
