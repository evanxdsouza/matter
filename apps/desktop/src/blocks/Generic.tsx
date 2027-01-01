// Views for the generic library. They draw what the session holds and report a person's input
// back to it; every computation, read and write happens in the session's block implementations.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { ActionResult, Dataset, FieldSchema, RecordValue } from "@matter/protocol";
import type { Session } from "@matter/runtime";
import { cellText, fieldLabel, isNullable, parseInput } from "../data/fields";
import { Panel, useBlock, useInput, type BlockProps } from "./shared";

const cell = (v: unknown) => (Array.isArray(v) ? v.join("; ") : cellText(v));
const columnsOf = (config: Record<string, unknown>, ds: Dataset) =>
  Array.isArray(config.columns) && config.columns.length
    ? (config.columns as string[])
    : (ds.fields ?? [...new Set(ds.records.flatMap((r) => Object.keys(r.values)))].slice(0, 8));
/** A field's name as its person wrote it, else one made from its key. */
const titlesOf = (session: BlockProps["session"], schema: string) => {
  const fields = session.schema(schema)?.definition.properties;
  return (key: string) => fields?.[key]?.title ?? fieldLabel(key);
};
const label = (config: Record<string, unknown>, r: { id: string; values: Record<string, unknown> }) =>
  cell(typeof config.labelField === "string" ? r.values[config.labelField] : Object.values(r.values).find((v) => typeof v === "string" && v)) || r.id;

/** Why a block has nothing to show: still loading, waiting on an input, or the last thing that went wrong. */
export const Status = ({ session, instanceId, empty }: { session: Session; instanceId: string; empty?: string }) => {
  useBlock(session, instanceId);
  if (trouble(session, instanceId)) return <Trouble session={session} instanceId={instanceId} />;
  const life = session.lifecycle(instanceId);
  if (life === "loading" || life === "running") return <p className="muted">Loading…</p>;
  return empty ? <p className="empty muted">{empty}</p> : null;
};

/** The last thing that went wrong in a block, or in any block inside a component. */
const trouble = (session: Session, id: string) => {
  const last = session.diagnostics().filter((d) => d.instance === id || d.instance.startsWith(`${id}/`)).flatMap((d) => d.log.slice(-1)).find((l) => l.level !== "info");
  return last?.message ?? (session.lifecycle(id) === "failed" ? "This block failed." : null);
};
export const Trouble = ({ session, instanceId }: { session: Session; instanceId: string }) => {
  const message = trouble(session, instanceId);
  return message ? <p className="error" role="alert">{message}</p> : null;
};

export const Result = ({ result }: { result: ActionResult | null }) =>
  result === null ? null : result.ok ? <p className="muted small" role="status">Done.</p> : <p className="error" role="alert">{result.message}</p>;

const has = (manifest: BlockProps["manifest"], port: string) => Boolean(manifest?.ports.outputs?.[port]);

/** Which slice of the matches is showing, with Back/Next when the block can ask for another page. */
const Pager = ({ ds, onPage }: { ds: Dataset; onPage?: (page: number) => void }) => {
  const [size] = useState(() => ({ n: 0 }));
  const offset = ds.offset ?? 0;
  if (offset === 0) size.n = Math.max(size.n, ds.records.length);
  if (ds.records.length >= ds.total && offset === 0) return null;
  const page = size.n ? Math.round(offset / size.n) : 0;
  return (
    <div className="row small pager">
      <span className="muted" role="status">
        {ds.incomplete ? `${ds.records.length} records (only part of the collection was looked at)` : `${offset + 1}–${offset + ds.records.length} of ${ds.total}`}
      </span>
      {onPage && !ds.incomplete && (
        <>
          <button disabled={offset === 0} onClick={() => onPage(page - 1)}>Back</button>
          <button disabled={offset + ds.records.length >= ds.total} onClick={() => onPage(page + 1)}>Next</button>
        </>
      )}
    </div>
  );
};

const coerceLike = (was: unknown, typed: string) => (typeof was === "number" && typed.trim() !== "" && Number.isFinite(Number(typed)) ? Number(typed) : typed);

/** One cell being edited: the field's own kind of input, or plain text when its schema isn't known. */
const CellInput = ({ label, node, was, now, onChange }: { label: string; node?: FieldSchema; was: unknown; now: unknown; onChange: (v: unknown) => void }) => {
  const text = now == null ? "" : String(now);
  if (node?.enum) {
    return (
      <select aria-label={label} value={text} onChange={(e) => onChange(node.enum!.find((o) => String(o) === e.target.value) ?? null)}>
        {(isNullable(node) || text === "") && <option value="">—</option>}
        {node.enum.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
      </select>
    );
  }
  if (typeof was === "boolean" || (node && baseType(node.type) === "boolean")) return <input type="checkbox" aria-label={label} checked={now === true} onChange={(e) => onChange(e.target.checked)} />;
  return <input type={node?.format === "date" ? "date" : "text"} aria-label={label} value={text} onChange={(e) => onChange(node ? parseInput(node, e.target.value) : coerceLike(was, e.target.value))} />;
};

const Table = ({ instanceId, title, config, session, manifest }: BlockProps) => {
  const ds = useInput<Dataset>(session, instanceId, "records");
  const [picked, setPicked] = useState<string | null>(null);
  const [order, setOrder] = useState<{ field: string; desc: boolean } | null>(null);
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<ActionResult | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const open = useRef<string | null>(null); // the row picked now, for a save that answers later
  if (!ds) return <Panel title={title}><Status session={session} instanceId={instanceId} empty="Connect records to show them here." /></Panel>;
  const cols = columnsOf(config, ds);
  const titleOf = titlesOf(session, ds.collection.schema);
  const fields = session.schema(ds.collection.schema)?.definition.properties;
  const whole = !ds.incomplete && (ds.offset ?? 0) === 0 && ds.records.length === ds.total;
  const editable = config.editable === true && has(manifest, "edit");
  const rows = order && whole
    ? [...ds.records].sort((a, b) => {
        const x = a.values[order.field], y = b.values[order.field];
        const blank = (v: unknown) => v === null || v === undefined || v === "";
        if (blank(x) || blank(y)) return blank(x) === blank(y) ? 0 : blank(x) ? 1 : -1;
        const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
        return order.desc ? -c : c;
      })
    : ds.records;
  const pick = (r: Dataset["records"][number]) => {
    setPicked(r.id);
    open.current = r.id;
    setEdits({});
    setResult(null);
    const rec = { ...r, collection: ds.collection, ...(ds.fields ? { fields: ds.fields } : {}) } satisfies RecordValue;
    void session.dispatch(instanceId, "selected", rec);
    if (has(manifest, "current")) void session.dispatch(instanceId, "current", { id: r.id });
  };
  const save = async (r: Dataset["records"][number]) => {
    setSaving(r.id);
    const res = (await session.dispatch(instanceId, "edit", { values: edits, base: { id: r.id, version: r.version } })) ?? null;
    setSaving((s) => (s === r.id ? null : s));
    if (open.current !== r.id) {
      if (res?.ok === false) setResult({ ...res, message: `The row you had open before wasn't saved: ${res.message}` });
      return;
    }
    setResult(res);
    // Anything typed while it saved is still unsaved.
    if (res?.ok) setEdits((now) => Object.fromEntries(Object.entries(now).filter(([c, v]) => v !== edits[c])));
  };
  const sortBy = (field: string) => setOrder((o) => (o?.field === field ? (o.desc ? null : { field, desc: true }) : { field, desc: false }));
  return (
    <Panel title={title}>
      {ds.records.length === 0 ? (
        <p className="empty muted">{ds.total === 0 ? "Nothing here yet." : "Nothing on this page."}</p>
      ) : (
        <table className="dtable">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c} aria-sort={order?.field === c ? (order.desc ? "descending" : "ascending") : undefined}>
                  {whole ? <button className="link" onClick={() => sortBy(c)}>{titleOf(c)}{order?.field === c ? (order.desc ? " ↓" : " ↑") : ""}</button> : <span title="Only some of them are showing, so they can't be sorted here">{titleOf(c)}</span>}
                </th>
              ))}
              {editable && <th><span className="sr-only">Save</span></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const editing = editable && picked === r.id;
              return (
                <tr key={r.id} aria-selected={picked === r.id} onClick={() => picked !== r.id && pick(r)}>
                  {cols.map((c) => {
                    const was = r.values[c];
                    const now = c in edits ? edits[c] : was;
                    if (!editing || (typeof was === "object" && was !== null)) return <td key={c} className={typeof was === "number" ? "num" : undefined}>{cell(was)}</td>;
                    return (
                      <td key={c}>
                        <CellInput label={titleOf(c)} node={fields?.[c]} was={was} now={now} onChange={(v) => setEdits({ ...edits, [c]: v })} />
                      </td>
                    );
                  })}
                  {editable && <td>{editing && <button className="primary" disabled={saving === r.id || !Object.keys(edits).length || session.mode === "preview"} onClick={() => void save(r)}>Save</button>}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <Pager ds={ds} onPage={has(manifest, "page") ? (p) => void session.dispatch(instanceId, "page", p) : undefined} />
      <Result result={result} />
    </Panel>
  );
};

const RecordList = ({ instanceId, title, config, session, manifest }: BlockProps) => {
  const ds = useInput<Dataset>(session, instanceId, "records");
  const [picked, setPicked] = useState<string | null>(null);
  if (!ds) return <Panel title={title}><Status session={session} instanceId={instanceId} empty="Connect records to list them here." /></Panel>;
  const f = (r: Dataset["records"][number], key: string) => (typeof config[key] === "string" ? cell(r.values[config[key] as string]) : "");
  const pick = (r: Dataset["records"][number]) => {
    setPicked(r.id);
    void session.dispatch(instanceId, "selected", { ...r, collection: ds.collection, ...(ds.fields ? { fields: ds.fields } : {}) } satisfies RecordValue);
    void session.dispatch(instanceId, "current", { id: r.id });
  };
  return (
    <Panel title={title}>
      {ds.records.length === 0 ? (
        <p className="empty muted">Nothing here yet.</p>
      ) : (
        <ul className="record-list">
          {ds.records.map((r) => (
            <li key={r.id}>
              <button className="row" aria-pressed={picked === r.id} onClick={() => pick(r)}>
                <span className="title">{f(r, "titleField") || r.id}</span>
                {f(r, "subtitleField") && <span className="muted small">{f(r, "subtitleField")}</span>}
                {f(r, "badgeField") && <span className="badge">{f(r, "badgeField")}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Pager ds={ds} onPage={has(manifest, "page") ? (p) => void session.dispatch(instanceId, "page", p) : undefined} />
    </Panel>
  );
};

const formatted = (v: unknown, config: Record<string, unknown>) => {
  if (typeof v !== "number") return v === null || v === undefined ? "—" : cell(v);
  const digits = typeof config.decimals === "number" ? { minimumFractionDigits: config.decimals, maximumFractionDigits: config.decimals } : {};
  if (config.format === "currency") return new Intl.NumberFormat(undefined, { style: "currency", currency: typeof config.currency === "string" ? config.currency : "USD", ...digits }).format(v);
  if (config.format === "percent") return new Intl.NumberFormat(undefined, { style: "percent", ...digits }).format(v);
  if (config.format === "number") return new Intl.NumberFormat(undefined, digits).format(v);
  return String(v);
};

const Metric = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const s = session.input(instanceId, "value");
  const total = session.input(instanceId, "total");
  const name = typeof config.label === "string" && config.label ? config.label : title;
  return (
    <Panel title={name}>
      {s.status === "ready" ? (
        <p className="big metric">
          {formatted(s.value, config)}
          {total.status === "ready" && typeof total.value === "number" && <span className="muted small"> of {formatted(total.value, config)}</span>}
        </p>
      ) : (
        <Status session={session} instanceId={instanceId} empty="Connect a value to show it." />
      )}
    </Panel>
  );
};

const Progress = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const s = session.input(instanceId, "value");
  const m = session.input(instanceId, "max");
  const max = m.status === "ready" && typeof m.value === "number" && m.value > 0 ? m.value : typeof config.max === "number" ? config.max : 100;
  const name = typeof config.label === "string" && config.label ? config.label : title;
  if (s.status !== "ready" || typeof s.value !== "number") return <Panel title={name}><Status session={session} instanceId={instanceId} empty="Connect a number to show progress." /></Panel>;
  const shown = Math.min(Math.max(s.value, 0), max);
  return (
    <Panel title={name}>
      <progress aria-label={name} value={shown} max={max} />
      <p className="small muted">{s.value} of {max} ({Math.round((shown / max) * 100)}%)</p>
    </Panel>
  );
};

/** Conditional content: shows only while its yes/no matches. Unconnected, it always shows. */
const Message = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const when = session.input(instanceId, "when");
  const t = session.input(instanceId, "text");
  const wanted = config.showWhen !== false;
  if (when.status !== "unset" && !(when.status === "ready" && when.value === wanted)) return null;
  const body = t.status === "ready" && t.value !== null ? cell(t.value) : typeof config.text === "string" ? config.text : "";
  const tone = typeof config.tone === "string" ? config.tone : "info";
  return (
    <Panel title={title}>
      <p className={`message ${tone}`} role={tone === "error" || tone === "warning" ? "alert" : "status"}>{body}</p>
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
          {Object.entries(rec.values).map(([k, v]) => <div key={k}><dt>{titlesOf(session, rec.collection.schema)(k)}</dt><dd>{cell(v)}</dd></div>)}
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
      {onRecord && <p className="muted small">{rec ? `On: ${label(config, rec)}` : "Pick one in the list first."}</p>}
      {asking ? (
        <div className="row">
          <span>Delete this one? This can't be undone.</span>
          <button className="danger" onClick={() => void run()}>Delete</button>
          <button onClick={() => setAsking(false)}>Cancel</button>
        </div>
      ) : (
        <button className={confirm ? "danger" : undefined} disabled={session.mode === "preview" || session.lifecycle(instanceId) === "running"} onClick={() => (confirm ? setAsking(true) : void run())}>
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
const Input = ({ instanceId, title, manifest, config, session }: BlockProps) => {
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
    switch (manifest?.id) {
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
  const label = spec.title ?? fieldLabel(spec.name);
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
  // A fresh form, or one just cleared by a successful create, isn't wrong yet.
  const complain = f.dirty || f.result?.ok === false;
  const submit = async () => {
    setBusy(true);
    await session.dispatch(instanceId, "submit");
    setBusy(false);
  };
  const editingNothing = f.mode === "edit" && general === "pick a record to edit";
  return (
    <Panel title={title}>
      {editingNothing ? (
        <p className="empty muted">Pick one to edit it here.</p>
      ) : (
        <form className="form" onSubmit={(e) => (e.preventDefault(), void submit())} noValidate>
          {f.fields.map((spec) => (
            <FormField key={spec.name} id={`${instanceId}-${spec.name}`} spec={spec} value={f.draft[spec.name]} error={complain ? f.errors[spec.name] : undefined} onChange={(v) => void session.dispatch(instanceId, "values", { [spec.name]: v })} />
          ))}
          {f.stale && <p className="warn small" role="alert">Someone changed this record since you started editing. Saving will be refused; discard your edits to load the latest version.</p>}
          {general && complain && <p className="error small" role="alert">{general}</p>}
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
  ["table", (p: BlockProps) => (p.manifest?.id === "matter.record-list" ? <RecordList {...p} /> : <Table {...p} />)],
  ["metric", Metric],
  ["progress", Progress],
  ["message", Message],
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
