import { useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { compatible, effectiveContracts, familyOf, type Graph, type Manifest, type Panel, type Region, type SchemaDefinition } from "@matter/protocol";
import { describeGrant, type PatchOp, type Revision, type Session } from "@matter/runtime";
import { dataHost, revisionStore, schemaHost, type CollectionInfo } from "./host";
import { AppView, useSession } from "./AppView";
import { packages } from "./builtins";
import { fieldLabel } from "./data/fields";
import { REGIONS } from "./layout";
import { Brick, tint, tintOf } from "./bricks";
import { autoLayout, defaultConfig, draftOf, freshId, prepareProposal, saveDraft, versionsOf } from "./draft";
import { useEdition, works } from "./edition";
import { Extract } from "./studio/Extract";

// `carries`: each port's effective contract in this draft, e.g. a generic record port narrowed to assignments.
type BlockData = { title: string; manifest?: Manifest; region?: Region; carries: Record<string, string> };
type BlockNode = Node<BlockData, "block">;

const Block = ({ id, data, selected }: NodeProps<BlockNode>) => {
  const inputs = Object.entries(data.manifest?.ports.inputs ?? {});
  const outputs = Object.entries(data.manifest?.ports.outputs ?? {});
  return (
    <div className={`flow-block${selected ? " selected" : ""}${data.manifest ? "" : " missing"}`} style={tint(tintOf(data.manifest))}>
      <div className="flow-head">
        <strong>{data.title}</strong>
        <span className="muted small">{id} · {data.region ?? "hidden"}</span>
      </div>
      <div className="flow-ports">
        <ul>
          {inputs.map(([name, p]) => (
            <li key={name} title={`${p.type} · ${data.carries[`in:${name}`] ?? p.schema}`}>
              <Handle type="target" position={Position.Left} id={name} />
              {name} <span className={`kind kind-${p.type}`}>{p.type}</span>
            </li>
          ))}
        </ul>
        <ul className="out">
          {outputs.map(([name, p]) => (
            <li key={name} title={`${p.type} · ${data.carries[`out:${name}`] ?? p.schema}`}>
              <span className={`kind kind-${p.type}`}>{p.type}</span> {name}
              <Handle type="source" position={Position.Right} id={name} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

const nodeTypes = { block: Block };

type Props = {
  head: Revision;
  session: Session | null;
  onSaved: (r: Revision) => void;
  /** Editing what's inside a component: each change goes straight to its draft, and nothing is saved from here. */
  inside?: (ops: PatchOp[]) => void;
};

export const Compose = ({ head, session, onSaved, inside }: Props) => {
  const [ops, setOps] = useState<PatchOp[]>([]);
  const [undone, setUndone] = useState<PatchOp[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"graph" | "preview">("graph");
  const [query, setQuery] = useState("");
  const [known, setKnown] = useState<{ collections: CollectionInfo[]; schemas: SchemaDefinition[] }>({ collections: [], schemas: [] });
  useEffect(() => {
    // Names and field lists only, for the settings pickers: no records.
    Promise.all([dataHost(head.appId).collections(), schemaHost.list()]).then(
      ([collections, schemas]) => setKnown({ collections, schemas: schemas.map((s) => s.doc) }),
      () => undefined,
    );
  }, [head.appId]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = useMemo(() => draftOf(head.graph, ops, packages), [head, ops]);
  const errors = draft.diagnostics.filter((d) => d.severity === "error");
  // What saving would newly allow, worded as the native prompt will word it.
  const [access, setAccess] = useState<string[]>([]);
  useEffect(() => {
    let stale = false;
    if (!ops.length || errors.length) return setAccess([]);
    prepareProposal(revisionStore, packages, head, ops, "preview").then(
      ({ preview }) => !stale && setAccess(preview.newAccess.map((g) => describeGrant(head.appId, g) ?? g)),
      () => !stale && setAccess([]),
    );
    return () => void (stale = true);
  }, [head, ops, errors.length]);
  const push = (...more: PatchOp[]) => {
    setError(null);
    if (inside) return inside(more);
    setUndone([]);
    setOps((o) => [...o, ...more]);
  };
  const undo = () => {
    if (!ops.length) return;
    setUndone([ops.at(-1)!, ...undone]);
    setOps(ops.slice(0, -1));
  };
  const redo = () => {
    if (!undone.length) return;
    setOps([...ops, undone[0]!]);
    setUndone(undone.slice(1));
  };

  // The preview runs the draft itself, a moment after the last change: a newer draft replaces the
  // older preview session, whose late replies are dropped with it.
  const [previewGraph, setPreviewGraph] = useState<Graph | null>(null);
  useEffect(() => {
    if (view !== "preview" || errors.length) return setPreviewGraph(null);
    const t = setTimeout(() => setPreviewGraph(draft.graph), 350);
    return () => clearTimeout(t);
  }, [view, draft.graph, errors.length]);
  const preview = useSession(previewGraph, "preview");
  const previewSession = preview && "session" in preview ? preview.session : null;

  const [extracting, setExtracting] = useState<string[] | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<BlockNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const placed = autoLayout(draft.graph);
    const region = new Map(draft.graph.layout.panels.map((p) => [p.instance, p.region]));
    const c = effectiveContracts(draft.graph, packages);
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return Object.entries(draft.graph.instances).map(([id, inst]): BlockNode => {
        const manifest = packages.get(inst.package);
        return {
          id,
          type: "block",
          position: old.get(id)?.position ?? placed.get(id)!,
          selected: old.get(id)?.selected ?? id === selected,
          data: {
            title: manifest ? manifest.title : "Not installed",
            manifest,
            region: region.get(id),
            carries: Object.fromEntries([
              ...Object.keys(manifest?.ports.inputs ?? {}).map((p) => [`in:${p}`, c.input(id, p)]),
              ...Object.keys(manifest?.ports.outputs ?? {}).map((p) => [`out:${p}`, c.output(id, p)]),
            ]),
          },
        };
      });
    });
    setEdges(
      draft.graph.edges.map((e, i) => ({
        id: e.id,
        source: e.from.instance,
        sourceHandle: e.from.port,
        target: e.to.instance,
        targetHandle: e.to.port,
        className: draft.badEdges.has(i) ? "bad" : undefined,
        label: draft.badEdges.has(i) ? "incompatible" : undefined,
      })),
    );
  }, [draft, selected, setNodes, setEdges]);

  // A connection the contracts rule out never enters the draft; say why instead.
  const connect = (c: Connection) => {
    if (!c.sourceHandle || !c.targetHandle) return;
    const op: PatchOp = { op: "connect", from: `${c.source}.${c.sourceHandle}`, to: `${c.target}.${c.targetHandle}` };
    const tried = draftOf(head.graph, [...ops, op], packages);
    const fresh = tried.graph.edges.length - 1;
    const why = tried.diagnostics.find((d) => d.severity === "error" && (d.path?.startsWith(`/edges/${fresh}`) || d.code === "INVALID_PATCH"));
    if (why) return setError(`Can't connect ${op.from} to ${op.to}: ${why.message}`);
    push(op);
  };

  const remove = ({ nodes: gone, edges: cut }: { nodes: BlockNode[]; edges: Edge[] }) => {
    const ids = new Set(gone.map((n) => n.id));
    // removeInstance already drops its edges and panel; disconnect only the rest.
    push(
      ...gone.map((n): PatchOp => ({ op: "removeInstance", id: n.id })),
      ...cut.filter((e) => !ids.has(e.source) && !ids.has(e.target)).map((e): PatchOp => ({ op: "disconnect", id: e.id })),
    );
    if (selected && ids.has(selected)) setSelected(null);
  };

  const add = (m: Manifest, link?: PatchOp) => {
    const pkg = `${m.id}@${m.version}`;
    const id = freshId(draft.graph, m.id.split(".").pop()!.replace(/-./g, (s) => s[1]!.toUpperCase()));
    const config = defaultConfig(packages.get(pkg));
    const wire = link?.op === "connect" ? [{ ...link, to: link.to.replace("__new__", id) }] : [];
    push({ op: "addInstance", id, package: pkg, ...(config ? { config } : {}) }, { op: "addPanel", instance: id, region: m.kind === "view" ? "main" : "right" }, ...wire);
    setSelected(id);
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await saveDraft(revisionStore, packages, head, ops, `edited in Compose (${ops.length} changes)`);
      if (!r.ok) return setError(r.error);
      setOps([]);
      onSaved(r.revision);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const contracts = useMemo(() => effectiveContracts(draft.graph, packages), [draft.graph]);
  // The fields of the records a block works on: its own collection's schema, else what its input carries.
  const fieldsOf = (id: string): string[] => {
    const inst = draft.graph.instances[id];
    const local = inst?.config?.collectionId;
    const pinned = typeof local === "string" ? known.collections.find((c) => c.id === local)?.schema : undefined;
    const family = pinned ? undefined : ["records", "record"].map((p) => contracts.input(id, p)).find((r) => r && r !== "matter.record@1");
    const doc = pinned
      ? known.schemas.find((d) => `${d.id}@${d.version}` === pinned)
      : family ? known.schemas.filter((d) => familyOf(`${d.id}@${d.version}`) === family).at(-1) : undefined;
    return Object.keys(doc?.definition.properties ?? {});
  };
  const yesNoOutputs = Object.entries(draft.graph.instances).flatMap(([id, inst]) =>
    Object.entries(packages.get(inst.package)?.ports.outputs ?? {}).filter(([, p]) => p.type === "value" && p.schema === "matter.boolean@1").map(([port]) => `${id}.${port}`),
  );
  const edition = useEdition();
  const newest = useMemo(() => {
    const byId = new Map<string, Manifest>();
    for (const m of packages.values()) byId.set(m.id, m); // the index lists versions oldest first
    return [...byId.values()].filter((m) => works(edition, m));
  }, [edition]);
  const found = newest.filter((m) => !query || `${m.title} ${m.description ?? ""} ${m.id}`.toLowerCase().includes(query.toLowerCase()));
  // Blocks with an input that takes one of the selected block's outputs, and the first such link.
  const fits = (m: Manifest): PatchOp | undefined => {
    if (!selected) return undefined;
    const from = draft.graph.instances[selected] && packages.get(draft.graph.instances[selected]!.package);
    for (const [op, out] of Object.entries(from?.ports.outputs ?? {})) {
      for (const [ip, inp] of Object.entries(m.ports.inputs ?? {})) {
        if (compatible(out, contracts.output(selected, op) ?? out.schema, inp, inp.schema).ok === true) return { op: "connect", from: `${selected}.${op}`, to: `__new__.${ip}` };
      }
    }
    return undefined;
  };

  const picked = nodes.filter((n) => n.selected).map((n) => n.id);
  const inst = selected ? draft.graph.instances[selected] : undefined;

  return (
    <div className="compose">
      {!inside && <div className="compose-bar" data-tauri-drag-region>
        <span className="muted">
          {ops.length ? `Draft: ${ops.length} unsaved change${ops.length > 1 ? "s" : ""}. Nothing runs until you save.` : `Live: revision ${head.graph.revision}`}
        </span>
        <div className="seg" role="group" aria-label="Show">
          <button aria-pressed={view === "graph"} onClick={() => setView("graph")}>Graph</button>
          <button aria-pressed={view === "preview"} onClick={() => setView("preview")}>Preview</button>
        </div>
        <button onClick={undo} disabled={!ops.length} title="Undo (⌘Z)">Undo</button>
        <button onClick={redo} disabled={!undone.length} title="Redo (⇧⌘Z)">Redo</button>
        <button onClick={() => (setOps([]), setUndone([]))} disabled={!ops.length}>Discard</button>
        <button className="primary" onClick={save} disabled={!ops.length || errors.length > 0 || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>}
      <div className="compose-main">
        {view === "preview" ? (
          <div className="preview" aria-label="Preview of the draft">
            <p className="preview-note small" role="status">
              {errors.length
                ? "Fix the problems listed on the right to preview."
                : "Preview: your draft running on real data. It reads only what the saved app may read, and never writes or runs actions."}
            </p>
            {previewSession && previewGraph ? (
              <>
                <PreviewAccess session={previewSession} />
                {previewGraph.layout.panels.length ? <AppView graph={previewGraph} session={previewSession} /> : <p className="empty muted">No block has a panel yet.</p>}
              </>
            ) : preview && "error" in preview ? (
              <p className="error" role="alert">The preview couldn't start: {preview.error}</p>
            ) : !errors.length ? (
              <p className="muted">Starting the preview…</p>
            ) : null}
          </div>
        ) : (
        <div className="flow light" aria-label="Block graph">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={connect}
            onDelete={remove}
            onNodeClick={(_, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
            fitView
            minZoom={0.1}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} size={5} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        )}
        <aside className="inspector">
          {extracting ? (
            <Extract
              graph={draft.graph}
              picked={extracting}
              packages={packages}
              onCancel={() => setExtracting(null)}
              onDone={(swap, id) => {
                push(...swap);
                setExtracting(null);
                setSelected(id);
              }}
            />
          ) : (<>
          {access.length > 0 && (
            <div className="access">
              <strong>Saving will ask you to allow</strong>
              <ul>{access.map((a) => <li key={a}>{a}</li>)}</ul>
            </div>
          )}
          {(errors.length > 0 || error) && (
            <div className="problems" role="alert">
              <strong>{inside ? "To fix" : "Can't save yet"}</strong>
              <ul>
                {errors.map((d, i) => <li key={i}>{d.message}</li>)}
                {error && <li>{error}</li>}
              </ul>
            </div>
          )}
          {picked.length > 0 && !inside && (
            <div className="row">
              <button onClick={() => setExtracting(picked)} disabled={errors.length > 0}>Make a component from {picked.length === 1 ? "this" : `these ${picked.length}`}…</button>
            </div>
          )}
          {inst && selected ? (
            <Inspector
              key={`${selected}:${ops.length}`}
              id={selected}
              packageKey={inst.package}
              config={inst.config}
              panel={draft.graph.layout.panels.find((p) => p.instance === selected)}
              push={push}
              switchTo={(v) => push({ op: "setPackage", id: selected, package: `${inst.package.split("@")[0]}@${v}` })}
              carries={(dir, port) => (dir === "in" ? contracts.input(selected, port) : contracts.output(selected, port))}
              pickers={{ fields: fieldsOf(selected), collections: known.collections.map((c) => c.id), conditions: yesNoOutputs.filter((o) => !o.startsWith(`${selected}.`)) }}
              live={
                previewSession && previewSession.has(selected)
                  ? { session: previewSession, edited: false, preview: true }
                  : session && session.revision === head.graph.revision && head.graph.instances[selected] ? { session, edited: ops.length > 0 } : null
              }
            />
          ) : (
            <>
              <p className="muted small">Select a block to place it or change its settings. Drag from an output to an input to connect; select a link and press Delete to remove it. Hold Shift to pick several blocks.</p>
              {!inside && <LayoutSizes sizes={draft.graph.layout.sizes ?? {}} onApply={(sizes) => push({ op: "setLayout", sizes })} />}
            </>
          )}
          <h3>Add a block</h3>
          <input type="search" aria-label="Search blocks" placeholder="Search blocks" value={query} onChange={(e) => setQuery(e.target.value)} />
          {selected && !query && (() => {
            const suggested = newest.map((m) => [m, fits(m)] as const).filter((x): x is readonly [Manifest, PatchOp] => x[1] !== undefined);
            return suggested.length ? (
              <section aria-label={`Blocks that fit after ${selected}`}>
                <h4 className="small">Fits after {selected}</h4>
                <ul className="palette">
                  {suggested.slice(0, 6).map(([m, link]) => (
                    <li key={m.id}>
                      <button onClick={() => add(m, link)}>
                        <Brick of={m} />
                        <strong>{m.title}</strong>
                        <span className="muted small">Adds it and connects {(link as { from: string }).from} → {(link as { to: string }).to.replace("__new__.", "")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null;
          })()}
          {CATEGORIES.map(([kind, label]) => {
            const here = found.filter((m) => (m.kind === kind) || (kind === "transform" && !CATEGORIES.some(([k]) => k === m.kind)));
            return here.length ? (
              <section key={kind} aria-label={label}>
                <h4 className="small">{label}</h4>
                <ul className="palette">
                  {here.map((m) => (
                    <li key={m.id}>
                      <button onClick={() => add(m)} title={m.description}>
                        <Brick of={m} />
                        <strong>{m.title}</strong>
                        <span className="muted small">{m.description}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null;
          })}
          {found.length === 0 && <p className="muted small">No block matches “{query}”.</p>}
          </>)}
        </aside>
      </div>
    </div>
  );
};

const CATEGORIES: [string, string][] = [["component", "Components"], ["view", "Views and inputs"], ["transform", "Logic and transforms"], ["action", "Actions"], ["data", "Data"]];

/** Blocks the preview couldn't read for: what saving would have to ask for first. */
const PreviewAccess = ({ session }: { session: Session }) => {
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

const LayoutSizes = ({ sizes, onApply }: { sizes: NonNullable<Graph["layout"]["sizes"]>; onApply: (s: NonNullable<Graph["layout"]["sizes"]>) => void }) => {
  const [text, setText] = useState({ left: String(sizes.left ?? ""), right: String(sizes.right ?? ""), bottom: String(sizes.bottom ?? "") });
  const next = Object.fromEntries(Object.entries(text).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Math.round(Number(v))]));
  return (
    <details className="config">
      <summary className="small">Column sizes</summary>
      {(["left", "right", "bottom"] as const).map((k) => (
        <label key={k}>
          {k === "bottom" ? "Bottom row (% of height, 15–70)" : `${k[0]!.toUpperCase()}${k.slice(1)} column (px, 160–640)`}
          <input type="number" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
        </label>
      ))}
      <button disabled={JSON.stringify(next) === JSON.stringify(sizes)} onClick={() => onApply(next)}>Apply</button>
    </details>
  );
};

type Pickers = { fields: string[]; collections: string[]; conditions: string[] };

type InspectorProps = {
  id: string;
  packageKey: string;
  config?: Record<string, unknown>;
  panel?: Panel;
  push: (...o: PatchOp[]) => void;
  switchTo: (version: string) => void;
  carries: (dir: "in" | "out", port: string) => string | undefined;
  pickers: Pickers;
  live: { session: Session; edited: boolean; preview?: boolean } | null;
};

const Inspector = ({ id, packageKey, config, panel, push, switchTo, carries, pickers, live }: InspectorProps) => {
  const region = panel?.region;
  const manifest = packages.get(packageKey);
  const [, version = ""] = packageKey.split("@");
  const versions = versionsOf(packageKey, packages);
  const place = (to: string) =>
    push(...(region ? [{ op: "removePanel", instance: id } as const] : []), ...(to ? [{ op: "addPanel", instance: id, region: to as Region } as const] : []));
  return (
    <div className="inspect">
      <h3>{id}</h3>
      <p className="muted small">{packageKey}</p>
      {versions.length > 1 && (
        <label>
          Version
          <select value={version} onChange={(e) => switchTo(e.target.value)}>
            {[...new Set([version, ...versions])].map((v) => <option key={v} value={v}>{v}{v === versions[0] ? " (newest)" : ""}</option>)}
          </select>
        </label>
      )}
      {manifest?.documentation && <details className="config"><summary className="small">How to use it</summary><p className="small prose">{manifest.documentation}</p></details>}
      <label>
        Place in
        <select value={region ?? ""} onChange={(e) => place(e.target.value)}>
          {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
          <option value="">hidden</option>
        </select>
      </label>
      {panel && <PanelForm id={id} panel={panel} conditions={pickers.conditions} push={push} />}
      {manifest && (
        <details className="ports">
          <summary className="small">What it takes and gives</summary>
          <ul className="small">
            {Object.entries(manifest.ports.inputs ?? {}).map(([p, port]) => <li key={`in${p}`}>in <b>{p}</b>: {port.type} of {carries("in", p) ?? port.schema}</li>)}
            {Object.entries(manifest.ports.outputs ?? {}).map(([p, port]) => <li key={`out${p}`}>out <b>{p}</b>: {port.type} of {carries("out", p) ?? port.schema}</li>)}
          </ul>
        </details>
      )}
      {manifest && <ConfigForm manifest={manifest} config={config ?? {}} pickers={pickers} onApply={(next) => push({ op: "setConfig", id, config: next })} />}
      {live && <LiveState id={id} {...live} />}
      <p className="muted small">Removing a block keeps its records; put it back and they're still there.</p>
    </div>
  );
};

type Field = { type?: string | string[]; enum?: unknown[]; title?: string; pattern?: string; items?: Field; properties?: Record<string, Field> };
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
const Pick = ({ value, options, onChange, label }: { value: string; options: string[]; onChange: (v: string) => void; label: string }) => (
  <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="">—</option>
    {[...new Set([...(value ? [value] : []), ...options])].map((o) => <option key={o} value={o}>{options.includes(o) ? o : `${o} (not found)`}</option>)}
  </select>
);

/**
 * Settings from the block's own config schema, with pickers for collections and fields where the
 * schema says a value is one. Lists of rules stay JSON, under Advanced. The draft checks the result.
 */
const ConfigForm = ({ manifest, config, pickers, onApply }: { manifest: Manifest; config: Record<string, unknown>; pickers: Pickers; onApply: (c: Record<string, unknown>) => void }) => {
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
          <option value="" />
          {f.enum.map((o) => <option key={String(o)} value={shown(o)}>{String(o)}</option>)}
        </select>
      );
    }
    if (f.type === "boolean") return <input type="checkbox" checked={text[k] === "true"} onChange={(e) => setText({ ...text, [k]: String(e.target.checked) })} />;
    if (scalar(f.type)) return <input value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />;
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

const PanelForm = ({ id, panel, conditions, push }: { id: string; panel: Panel; conditions: string[]; push: (...o: PatchOp[]) => void }) => {
  const [title, setTitle] = useState(panel.title ?? "");
  const when = panel.when ? `${panel.when.instance}.${panel.when.port}` : "";
  return (
    <details className="config">
      <summary className="small">Panel</summary>
      <label>
        Title
        <input value={title} placeholder="The block's name" onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== (panel.title ?? "") && push({ op: "setPanel", instance: id, title: title.trim() || null })} />
      </label>
      <label>
        Size in its region
        <select value={panel.size ?? ""} onChange={(e) => push({ op: "setPanel", instance: id, size: (e.target.value || null) as Panel["size"] | null })}>
          <option value="">medium (default)</option>
          <option value="small">small</option>
          <option value="large">large</option>
        </select>
      </label>
      <label>
        Folding
        <select value={panel.collapsed === undefined ? "" : String(panel.collapsed)} onChange={(e) => push({ op: "setPanel", instance: id, collapsed: e.target.value === "" ? null : e.target.value === "true" })}>
          <option value="">can't fold</option>
          <option value="false">can fold, starts open</option>
          <option value="true">can fold, starts folded</option>
        </select>
      </label>
      <label>
        Show only while
        <Pick label="Show only while" value={when} options={conditions} onChange={(v) => push({ op: "setPanel", instance: id, when: v || null })} />
      </label>
    </details>
  );
};

/** What the saved revision's block is doing right now. Never record contents: counts and states only. */
const LiveState = ({ id, session, edited, preview }: { id: string; session: Session; edited: boolean; preview?: boolean }) => {
  const [, bump] = useState(0);
  useEffect(() => {
    const stop = session.watch(id, () => bump((n) => n + 1));
    bump((n) => n + 1); // catch anything that changed between render and subscribe
    return stop;
  }, [session, id]);
  const d = session.diagnostics().find((x) => x.instance === id);
  if (!d) return <p className="error small">Not running: {session.problems.map((p) => p.message).join(" ") || "its package can't run here."}</p>;
  const row = (dir: string, ports: Record<string, string>) => Object.entries(ports).map(([p, s]) => <li key={dir + p}><b>{dir} {p}</b>: {s}</li>);
  return (
    <div className="live">
      <h4>{preview ? "In the preview (your draft)" : `Running now${edited ? " (saved version, not your draft)" : ""}`}</h4>
      <p className="small">State: {d.lifecycle}</p>
      <ul className="small">{row("in", d.inputs)}{row("out", d.outputs)}</ul>
      {d.lastResult && <p className="small">Last action: {d.lastResult.ok ? "done" : d.lastResult.message}</p>}
      {d.log.length > 0 && <ul className="small muted">{d.log.slice(-5).map((e, i) => <li key={i}>{e.code}: {e.message}</li>)}</ul>}
    </div>
  );
};
