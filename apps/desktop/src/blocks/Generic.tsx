// Views for the generic library. They draw what the session holds and report a person's input
// back to it; every computation, read and write happens in the session's block implementations.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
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
  useBlock(session, instanceId);
  const [result, setResult] = useState<ActionResult | null>(null);
  const enabled = session.input(instanceId, "enabled");
  // Only a cue: the session refuses a switched-off press whatever the view does.
  const off = enabled.status !== "unset" && !(enabled.status === "ready" && enabled.value === true);
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    setResult((await session.dispatch(instanceId, "press")) ?? null);
    setBusy(false);
  };
  return (
    <Panel title={title}>
      <button className="primary" disabled={busy || off || session.mode === "preview"} onClick={() => void press()}>{typeof config.label === "string" ? config.label : "Run"}</button>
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

type Entry = { raw: unknown; error: string | null };
type Option = { value: string | number; label?: string };

/** The eight inputs. What's typed goes to the session, which checks it and sends on a typed value. */
const Input = ({ instanceId, title, manifestId, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const shown = session.shown(instanceId);
  const entry = shown.status === "ready" ? (shown.value as Entry) : { raw: null, error: null };
  const [local, setLocal] = useState<unknown>(entry.raw);
  const sent = JSON.stringify(entry.raw);
  // A reset from elsewhere replaces what's in the box; typing doesn't fight itself.
  useEffect(() => setLocal(JSON.parse(sent) as unknown), [sent]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const send = (v: unknown, wait = 0) => {
    setLocal(v);
    clearTimeout(timer.current);
    if (wait) timer.current = setTimeout(() => void session.dispatch(instanceId, "value", v), wait);
    else void session.dispatch(instanceId, "value", v);
  };
  const name = typeof config.label === "string" && config.label ? config.label : title;
  const options = (config.options ?? []) as Option[];
  const describedBy = entry.error ? `${instanceId}-error` : undefined;
  const common = { "aria-label": name, "aria-invalid": entry.error ? true : undefined, "aria-describedby": describedBy, "aria-required": config.required === true || undefined };
  const str = typeof local === "string" ? local : local == null ? "" : String(local);
  const field: ReactNode = (() => {
    switch (manifestId) {
      case "matter.text-area":
        return <textarea {...common} rows={typeof config.rows === "number" ? config.rows : 4} placeholder={config.placeholder as string | undefined} value={str} onChange={(e) => send(e.target.value)} />;
      case "matter.number-input":
        return <input {...common} type="number" inputMode="decimal" step={(config.step as number | undefined) ?? "any"} value={str} onChange={(e) => send(e.target.value)} />;
      case "matter.checkbox":
        return <input {...common} type="checkbox" checked={local === true} onChange={(e) => send(e.target.checked)} />;
      case "matter.select":
        return (
          <select {...common} value={str} onChange={(e) => send(options.find((o) => String(o.value) === e.target.value)?.value ?? null)}>
            <option value="">Choose…</option>
            {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label ?? String(o.value)}</option>)}
          </select>
        );
      case "matter.multi-select": {
        const picked = Array.isArray(local) ? local : [];
        return (
          <fieldset className="choices" aria-describedby={describedBy}>
            <legend className="sr-only">{name}</legend>
            {options.map((o) => (
              <label key={String(o.value)}>
                <input type="checkbox" checked={picked.includes(o.value)} onChange={(e) => send(e.target.checked ? [...picked, o.value] : picked.filter((v) => v !== o.value))} />
                {o.label ?? String(o.value)}
              </label>
            ))}
          </fieldset>
        );
      }
      case "matter.date-input":
        return <input {...common} type="date" min={config.min as string | undefined} max={config.max as string | undefined} value={str} onChange={(e) => send(e.target.value || null)} />;
      case "matter.search-input":
        return <input {...common} type="search" placeholder={(config.placeholder as string | undefined) ?? "Search"} value={str} onChange={(e) => send(e.target.value, 250)} />;
      default:
        return <input {...common} type="text" placeholder={config.placeholder as string | undefined} value={str} onChange={(e) => send(e.target.value)} />;
    }
  })();
  return (
    <Panel title={name}>
      <label className="field">{field}</label>
      {entry.error && <p id={describedBy} className="error small" role="alert">{name} {entry.error}</p>}
    </Panel>
  );
};

type FieldSpec = { name: string; title?: string; type: string | string[]; enum?: unknown[]; format?: string; required: boolean; items?: { type: string | string[] } };
type FormShown = { schema: string | null; fields: FieldSpec[]; draft: Record<string, unknown>; errors: Record<string, string>; dirty: boolean; stale: boolean; result: ActionResult | null; mode: "create" | "edit" };

const baseType = (t: FieldSpec["type"]) => ([] as string[]).concat(t).find((x) => x !== "null") ?? "string";

/** One field of a form, drawn from its schema. Lists of text are typed as "a; b". */
const FormField = ({ spec, value, error, onChange, id }: { spec: FieldSpec; value: unknown; error?: string; onChange: (v: unknown) => void; id: string }) => {
  const type = baseType(spec.type);
  const label = spec.title ?? spec.name;
  const a11y = { id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-error` : undefined, "aria-required": spec.required || undefined };
  const str = value == null ? "" : Array.isArray(value) ? value.join("; ") : String(value);
  let input: ReactNode;
  if (spec.enum) {
    input = (
      <select {...a11y} value={str} onChange={(e) => onChange(spec.enum!.find((o) => String(o) === e.target.value) ?? null)}>
        <option value="">—</option>
        {spec.enum.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
      </select>
    );
  } else if (type === "boolean") input = <input {...a11y} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  else if (type === "number" || type === "integer") input = <input {...a11y} type="number" step={type === "integer" ? 1 : "any"} value={str} onChange={(e) => onChange(e.target.value)} />;
  else if (spec.format === "date") input = <input {...a11y} type="date" value={str} onChange={(e) => onChange(e.target.value || null)} />;
  else if (type === "array") input = <input {...a11y} type="text" value={str} onChange={(e) => onChange(e.target.value.split(";").map((x) => x.trim()).filter(Boolean))} />;
  else if (type === "object") input = <p className="muted small">Edit this field in the Data tab.</p>;
  else input = <input {...a11y} type="text" value={str} onChange={(e) => onChange(e.target.value)} />;
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}{spec.required && <span aria-hidden> *</span>}</label>
      {input}
      {error && <p id={`${id}-error`} className="error small" role="alert">{error}</p>}
    </div>
  );
};

const Form = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const [busy, setBusy] = useState(false);
  const shown = session.shown(instanceId);
  if (shown.status !== "ready") return <Panel title={title}><Status session={session} instanceId={instanceId} /></Panel>;
  const f = shown.value as FormShown;
  const general = f.errors[""];
  const submit = async () => {
    setBusy(true);
    await session.dispatch(instanceId, "submit");
    setBusy(false);
  };
  const editingNothing = f.mode === "edit" && general === "pick a record to edit";
  return (
    <Panel title={title}>
      {editingNothing ? (
        <p className="empty muted">Pick a record to edit it here.</p>
      ) : (
        <form className="form" onSubmit={(e) => (e.preventDefault(), void submit())} noValidate>
          {f.fields.map((spec) => (
            <FormField key={spec.name} id={`${instanceId}-${spec.name}`} spec={spec} value={f.draft[spec.name]} error={f.dirty || f.result ? f.errors[spec.name] : undefined} onChange={(v) => void session.dispatch(instanceId, "values", { [spec.name]: v })} />
          ))}
          {f.stale && <p className="warn small" role="alert">Someone changed this record since you started editing. Saving will be refused; discard your edits to load the latest version.</p>}
          {general && (f.dirty || f.result) && <p className="error small" role="alert">{general}</p>}
          <div className="row">
            <button className="primary" type="submit" disabled={busy || session.mode === "preview"}>
              {busy ? "Saving…" : typeof config.submitLabel === "string" ? config.submitLabel : f.mode === "edit" ? "Save" : "Add"}
            </button>
            <button type="button" disabled={busy || !f.dirty} onClick={() => void session.dispatch(instanceId, "values", null)}>{f.mode === "edit" ? "Discard edits" : "Clear"}</button>
          </div>
          <Result result={f.result} />
        </form>
      )}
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
  ["input", Input],
  ["form", Form],
  ["createRecord", Action],
  ["updateRecord", (p: BlockProps) => <Action {...p} onRecord />],
  ["deleteRecord", (p: BlockProps) => <Action {...p} onRecord confirm />],
]);
export const inspectView = Inspect;
