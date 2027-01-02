// The parts of a block someone can set: its own settings, its panel, and what it's connected to.
// Editing in the app and composing the graph use the same ones.
import { useEffect, useMemo, useState } from "react";
import { effectiveContracts, familyOf, type Graph, type Manifest, type Panel, type SchemaDefinition } from "@matter/protocol";
import type { PatchOp, Session } from "@matter/runtime";
import { packages } from "./builtins";
import { said } from "./catalog";
import { sourcesFor } from "./connect";
import { fieldLabel } from "./data/fields";
import { dataHost, schemaHost, type CollectionInfo } from "./host";
import { nameOf } from "./simple";
import type { DraftTools } from "./useDraft";

/** Says when the app has moved on since a draft was begun. Nothing of the draft lands on the new version unasked. */
export const Behind = ({ draft }: { draft: DraftTools }) =>
  draft.behind && (
    <div className="notice" role="alert">
      <p>You made these changes on version {draft.head.graph.revision}, and the app is now at version {draft.latest.graph.revision}. Your changes aren't in it.</p>
      <div className="actions">
        <button onClick={draft.moveUp}>Put them on version {draft.latest.graph.revision}</button>
        <button onClick={draft.discard}>Throw them away</button>
      </div>
    </div>
  );

export type Pickers = { fields: string[]; collections: string[]; conditions: string[] };

/** What a setting can be chosen from: the app's lists, the fields of what reaches a block, and yes/no outputs. */
export const usePickers = (appId: string, graph: Graph) => {
  const [known, setKnown] = useState<{ collections: CollectionInfo[]; schemas: SchemaDefinition[] }>({ collections: [], schemas: [] });
  useEffect(() => {
    // Names and field lists only, for the settings pickers: no records.
    Promise.all([dataHost(appId).collections(), schemaHost.list()]).then(
      ([collections, schemas]) => setKnown({ collections, schemas: schemas.map((s) => s.doc) }),
      () => undefined,
    );
  }, [appId]);
  const contracts = useMemo(() => effectiveContracts(graph, packages), [graph]);
  // The fields of the records a block works on: its own collection's schema, else what its input carries.
  const fieldsOf = (id: string): string[] => {
    const local = graph.instances[id]?.config?.collectionId;
    const pinned = typeof local === "string" ? known.collections.find((c) => c.id === local)?.schema : undefined;
    const family = pinned ? undefined : ["records", "record"].map((p) => contracts.input(id, p)).find((r) => r && r !== "matter.record@1");
    const doc = pinned
      ? known.schemas.find((d) => `${d.id}@${d.version}` === pinned)
      : family ? known.schemas.filter((d) => familyOf(`${d.id}@${d.version}`) === family).at(-1) : undefined;
    return Object.keys(doc?.definition.properties ?? {});
  };
  const yesNo = Object.entries(graph.instances).flatMap(([id, inst]) =>
    Object.entries(packages.get(inst.package)?.ports.outputs ?? {}).filter(([, p]) => p.type === "value" && p.schema === "matter.boolean@1").map(([port]) => `${id}.${port}`),
  );
  return {
    contracts,
    pickersFor: (id: string): Pickers => ({ fields: fieldsOf(id), collections: known.collections.map((c) => c.id), conditions: yesNo.filter((o) => !o.startsWith(`${id}.`)) }),
  };
};

/** Names as they're shown in the app, with the block's own id added where two are called the same. */
const callers = (graph: Graph) => {
  const names = new Map(Object.keys(graph.instances).map((id) => [id, nameOf(graph, id)]));
  const all = [...names.values()];
  return (id: string) => (all.filter((n) => n === names.get(id)).length > 1 ? `${names.get(id)} (${id})` : names.get(id) ?? id);
};

/** What a block takes and from where, and where what it gives goes. */
export const Connections = ({ id, draft, onSelect }: { id: string; draft: DraftTools; onSelect: (id: string) => void }) => {
  const { graph, push, connect } = draft;
  const manifest = packages.get(graph.instances[id]?.package ?? "");
  const call = useMemo(() => callers(graph), [graph]);
  if (!manifest) return null;
  const name = (end: string) => {
    const [block = "", port = ""] = end.split(".");
    return `${call(block)}: ${fieldLabel(port).toLowerCase()}`;
  };
  const inputs = Object.entries(manifest.ports.inputs ?? {});
  const outputs = Object.entries(manifest.ports.outputs ?? {});
  return (
    <div className="links">
      {inputs.map(([port, p]) => {
        const feeds = graph.edges.filter((e) => e.to.instance === id && e.to.port === port);
        const from = feeds.map((e) => `${e.from.instance}.${e.from.port}`);
        const sources = sourcesFor(graph, packages, id, port);
        // A value comes from one place. An event or a press may come from several.
        const single = p.type === "value" || p.type === "query";
        const open = sources.filter((s) => !from.includes(s.from));
        const option = (s: (typeof sources)[number]) => <option key={s.from} value={s.from}>{name(s.from)}</option>;
        return (
          <label key={port}>
            {fieldLabel(port)} <span className="muted small">takes {said(p)}</span>
            {single ? (
              <select
                value={from[0] ?? ""}
                disabled={!sources.length && !from.length}
                onChange={(e) => {
                  const off = feeds.map((f): PatchOp => ({ op: "disconnect", id: f.id }));
                  if (e.target.value) connect(e.target.value, `${id}.${port}`, off);
                  else push(off);
                }}
              >
                <option value="">{sources.length || from.length ? "Not connected" : "Nothing in this app gives that"}</option>
                {from[0] && !sources.some((s) => s.from === from[0]) && <option value={from[0]}>{name(from[0])}</option>}
                {sources.some((s) => s.exact) && <optgroup label="Fits">{sources.filter((s) => s.exact).map(option)}</optgroup>}
                {sources.some((s) => !s.exact) && <optgroup label="Also possible">{sources.filter((s) => !s.exact).map(option)}</optgroup>}
              </select>
            ) : (
              <>
                {feeds.map((f, i) => (
                  <span key={f.id} className="row small">{name(from[i]!)} <button type="button" className="link" onClick={() => push([{ op: "disconnect", id: f.id }])}>Disconnect</button></span>
                ))}
                {open.length > 0 && (
                  <select aria-label={`Add something that starts ${fieldLabel(port).toLowerCase()}`} value="" onChange={(e) => connect(e.target.value, `${id}.${port}`)}>
                    <option value="">{feeds.length ? "Also from…" : "Not connected"}</option>
                    {open.map(option)}
                  </select>
                )}
                {!open.length && !feeds.length && <span className="muted small">Nothing in this app gives that.</span>}
              </>
            )}
          </label>
        );
      })}
      {outputs.length > 0 && (
        <div>
          <h4>Goes to</h4>
          <ul className="small">
            {outputs.map(([port, p]) => {
              const to = graph.edges.filter((e) => e.from.instance === id && e.from.port === port);
              return (
                <li key={port}>
                  {fieldLabel(port)} <span className="muted">({said(p)})</span>{" "}
                  {to.length ? to.map((e, i) => <span key={e.id}>{i > 0 && ", "}<button type="button" className="link" onClick={() => onSelect(e.to.instance)}>{call(e.to.instance)}</button></span>) : <span className="muted">nowhere yet</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {!inputs.length && !outputs.length && <p className="muted small">This block works on its own.</p>}
    </div>
  );
};

/** Blocks the preview couldn't read for: what saving would have to ask for first. */
export const PreviewAccess = ({ session }: { session: Session }) => {
  const [, bump] = useState(0);
  useEffect(() => {
    const stops = session.diagnostics().map((d) => session.watch(d.instance, () => bump((n) => n + 1)));
    bump((n) => n + 1);
    return () => stops.forEach((s) => s());
  }, [session]);
  const denied = session.diagnostics().filter((d) => d.log.some((e) => e.level === "denied"));
  if (!denied.length) return null;
  return (
    <div className="access small" role="status">
      <strong>Not shown until you save and allow it</strong>
      <ul>{denied.map((d) => <li key={d.instance}>{d.instance}: {d.log.filter((e) => e.level === "denied").at(-1)!.message}</li>)}</ul>
    </div>
  );
};

type Field = { type?: string | string[]; enum?: unknown[]; title?: string; description?: string; default?: unknown; pattern?: string; maxLength?: number; minimum?: number; maximum?: number; items?: Field; properties?: Record<string, Field> };
const FIELD_NAME = "^[a-zA-Z][a-zA-Z0-9_]{0,63}$";
const scalar = (t: Field["type"]) => (Array.isArray(t) ? t.every((x) => x !== "object" && x !== "array") : t !== "object" && t !== "array");
const shown = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));
// Mixed-type values: JSON when it parses (true, 3, null), text otherwise.
const read = (raw: string, f: Field) => {
  if (raw === "") return undefined;
  if (f.type === "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
};
const isFieldName = (f: Field) => f.type === "string" && f.pattern === FIELD_NAME;
const isFieldList = (f: Field) => f.type === "array" && !!f.items && isFieldName(f.items);
const isFieldMap = (f: Field) => f.type === "object" && !!f.properties && Object.values(f.properties).every(isFieldName);

/** A choice from `options`, keeping a value that isn't among them visible rather than dropping it. */
export const Pick = ({ value, options, onChange, label }: { value: string; options: string[]; onChange: (v: string) => void; label: string }) => (
  <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">—</option>
    {[...new Set([...(value ? [value] : []), ...options])].map((o) => <option key={o} value={o}>{options.includes(o) ? o : `${o} (not found)`}</option>)}
  </select>
);

/**
 * Settings from the block's own config schema, with pickers for collections and fields where the
 * schema says a value is one. Lists of rules stay JSON, under Advanced. The draft checks the result.
 */
export const ConfigForm = ({ manifest, config, pickers, onApply }: { manifest: Manifest; config: Record<string, unknown>; pickers: Pickers; onApply: (c: Record<string, unknown>) => void }) => {
  const fields = Object.entries((manifest.configSchema?.properties ?? {}) as Record<string, Field>);
  const [text, setText] = useState(() => Object.fromEntries(fields.map(([k]) => [k, shown(config[k])])));
  const [chosen, setChosen] = useState<Record<string, unknown>>(() => ({ ...config }));
  if (!fields.length) return null;
  const structured = (k: string, f: Field) => k === "collectionId" || isFieldName(f) || isFieldList(f) || isFieldMap(f);
  const next = () => {
    const out: Record<string, unknown> = {};
    for (const [k, f] of fields) {
      const v = structured(k, f) ? chosen[k] : f.type === "boolean" ? text[k] === "true" : read(text[k] ?? "", f);
      if (v !== undefined && v !== "" && !(isFieldMap(f) && Object.keys(v as object).length === 0 && config[k] === undefined)) out[k] = v;
    }
    return out;
  };
  const set = (k: string, v: unknown) => setChosen({ ...chosen, [k]: v });
  const control = (k: string, f: Field) => {
    if (k === "collectionId") return <Pick label={k} value={String(chosen[k] ?? "")} options={pickers.collections} onChange={(v) => set(k, v || undefined)} />;
    if (isFieldName(f)) return <Pick label={k} value={String(chosen[k] ?? "")} options={pickers.fields} onChange={(v) => set(k, v || undefined)} />;
    if (isFieldList(f)) {
      const list = (chosen[k] ?? []) as string[];
      return (
        <fieldset className="choices">
          {[...new Set([...list, ...pickers.fields])].map((name) => (
            <label key={name}>
              <input type="checkbox" checked={list.includes(name)} onChange={(e) => set(k, e.target.checked ? [...list, name] : list.filter((x) => x !== name))} />
              {name}
            </label>
          ))}
          {!pickers.fields.length && <span className="muted small">Pick a collection or connect records to choose fields.</span>}
        </fieldset>
      );
    }
    if (isFieldMap(f)) {
      const map = (chosen[k] ?? {}) as Record<string, string>;
      return (
        <div className="pairs">
          {Object.keys(f.properties!).map((slot) => (
            <label key={slot} className="small">
              {slot} →
              <Pick label={`${k} ${slot}`} value={map[slot] ?? ""} options={pickers.fields} onChange={(v) => set(k, Object.fromEntries(Object.entries({ ...map, [slot]: v }).filter(([, x]) => x)))} />
            </label>
          ))}
        </div>
      );
    }
    if (f.enum) {
      return (
        <select value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })}>
          {f.default === undefined && <option value="" />}
          {f.enum.map((o) => <option key={String(o)} value={shown(o)}>{String(o)}</option>)}
        </select>
      );
    }
    if (f.type === "boolean") return <input type="checkbox" checked={text[k] === "true"} onChange={(e) => setText({ ...text, [k]: String(e.target.checked) })} />;
    if (f.type === "number" || f.type === "integer") return <input type="number" step={f.type === "integer" ? 1 : "any"} min={f.minimum} max={f.maximum} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />;
    if (f.type === "string" && (f.maxLength ?? 0) > 300) return <textarea rows={3} maxLength={f.maxLength} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />;
    if (scalar(f.type)) return <input maxLength={f.maxLength} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />;
    return null;
  };
  const advanced = fields.filter(([k, f]) => !structured(k, f) && !f.enum && f.type !== "boolean" && !scalar(f.type));
  return (
    <form
      className="config"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(next());
      }}
    >
      {fields.filter(([k, f]) => !advanced.some(([a]) => a === k) || structured(k, f)).map(([k, f]) => (
        <label key={k}>
          {f.title ?? fieldLabel(k)}
          {control(k, f)}
          {f.description && <span className="muted small">{f.description}</span>}
        </label>
      ))}
      {advanced.length > 0 && (
        <details>
          <summary className="small">Advanced (JSON)</summary>
          {advanced.map(([k, f]) => (
            <label key={k}>
              {f.title ?? fieldLabel(k)}
              <textarea rows={3} placeholder="JSON" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
            </label>
          ))}
        </details>
      )}
      <button disabled={JSON.stringify(next()) === JSON.stringify(config)}>Apply</button>
    </form>
  );
};

export const PanelForm = ({ id, panel, conditions, push }: { id: string; panel: Panel; conditions: string[]; push: (o: PatchOp[]) => void }) => {
  const [title, setTitle] = useState(panel.title ?? "");
  const when = panel.when ? `${panel.when.instance}.${panel.when.port}` : "";
  return (
    <details className="config">
      <summary className="small">Panel</summary>
      <label>
        Title
        <input value={title} placeholder="The block's name" onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== (panel.title ?? "") && push([{ op: "setPanel", instance: id, title: title.trim() || null }])} />
      </label>
      <label>
        Size in its region
        <select value={panel.size ?? ""} onChange={(e) => push([{ op: "setPanel", instance: id, size: (e.target.value || null) as Panel["size"] | null }])}>
          <option value="">medium (default)</option>
          <option value="small">small</option>
          <option value="large">large</option>
        </select>
      </label>
      <label>
        Folding
        <select value={panel.collapsed === undefined ? "" : String(panel.collapsed)} onChange={(e) => push([{ op: "setPanel", instance: id, collapsed: e.target.value === "" ? null : e.target.value === "true" }])}>
          <option value="">can't fold</option>
          <option value="false">can fold, starts open</option>
          <option value="true">can fold, starts folded</option>
        </select>
      </label>
      <label>
        Show only while
        <Pick label="Show only while" value={when} options={conditions} onChange={(v) => push([{ op: "setPanel", instance: id, when: v || null }])} />
      </label>
    </details>
  );
};
