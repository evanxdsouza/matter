import { useEffect, useState } from "react";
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
import { effectiveContracts, type Graph, type Manifest, type Region } from "@matter/protocol";
import type { PatchOp, Revision, Session } from "@matter/runtime";
import { AppView } from "./AppView";
import { packages } from "./builtins";
import { addOps, placeOps } from "./connect";
import { REGIONS } from "./layout";
import { tint, tintOf } from "./bricks";
import { autoLayout, versionsOf } from "./draft";
import { Picker } from "./Picker";
import { Behind, ConfigForm, Connections, PanelForm, PreviewAccess, usePickers, type Pickers } from "./settings";
import { Extract } from "./studio/Extract";
import { useNewAccess, usePreview, useUndoKeys, type DraftTools } from "./useDraft";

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
  draft: DraftTools;
  session: Session | null;
  onSaved: (r: Revision) => void;
  onEdit?: () => void;
  /** Editing what's inside a component: its draft is saved in the workshop, not from here. */
  inside?: boolean;
};

export const Compose = ({ draft, session, onSaved, onEdit, inside }: Props) => {
  const { head, count, errors, error, setError, push, connect: link, undo, redo, discard } = draft;
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"graph" | "preview">("graph");
  const access = useNewAccess(draft);
  const preview = usePreview(draft, view === "preview");
  const { contracts, pickersFor } = usePickers(head.appId, draft.graph);
  useUndoKeys(draft);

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

  const connect = (c: Connection) => {
    if (c.sourceHandle && c.targetHandle) link(`${c.source}.${c.sourceHandle}`, `${c.target}.${c.targetHandle}`);
  };

  const remove = ({ nodes: gone, edges: cut }: { nodes: BlockNode[]; edges: Edge[] }) => {
    const ids = new Set(gone.map((n) => n.id));
    // removeInstance already drops its edges and panel; disconnect only the rest.
    push([
      ...gone.map((n): PatchOp => ({ op: "removeInstance", id: n.id })),
      ...cut.filter((e) => !ids.has(e.source) && !ids.has(e.target)).map((e): PatchOp => ({ op: "disconnect", id: e.id })),
    ]);
    if (selected && ids.has(selected)) setSelected(null);
  };

  const add = (m: Manifest) => {
    const { id, ops } = addOps(draft.graph, packages, m, { region: m.kind === "view" ? "main" : "right", ...(selected ? { near: selected } : {}) });
    if (push(ops)) setSelected(id);
  };
  const save = async () => {
    const r = await draft.save();
    if (r) onSaved(r);
  };

  const picked = nodes.filter((n) => n.selected).map((n) => n.id);
  const inst = selected ? draft.graph.instances[selected] : undefined;

  return (
    <div className="compose">
      {!inside && <div className="compose-bar" data-tauri-drag-region>
        <span className="muted">
          {count ? `${count} change${count > 1 ? "s" : ""} not saved yet. Nothing runs until you save.` : `Version ${head.graph.revision}, as it runs now`}
        </span>
        {onEdit && <button onClick={onEdit}>Back to editing</button>}
        <div className="seg" role="group" aria-label="Show">
          <button aria-pressed={view === "graph"} onClick={() => setView("graph")}>Blocks</button>
          <button aria-pressed={view === "preview"} onClick={() => setView("preview")}>Preview</button>
        </div>
        <button onClick={undo} disabled={!count || draft.saving} title="Undo (⌘Z)">Undo</button>
        <button onClick={redo} disabled={!draft.canRedo} title="Redo (⇧⌘Z)">Redo</button>
        <button onClick={discard} disabled={!count || draft.saving}>Discard</button>
        <button className="primary" onClick={save} disabled={!count || errors.length > 0 || draft.behind || draft.saving}>
          {draft.saving ? "Saving…" : "Save"}
        </button>
      </div>}
      <Behind draft={draft} />
      <div className="compose-main">
        {view === "preview" ? (
          <div className="preview" aria-label="Preview of the draft">
            <p className="preview-note small" role="status">
              {errors.length
                ? "Fix the problems listed on the right to preview."
                : "Preview: your draft running on real data. It reads only what the saved app may read, and never writes or runs actions."}
            </p>
            {preview.session ? (
              <>
                <PreviewAccess session={preview.session} />
                {draft.graph.layout.panels.length ? <AppView graph={draft.graph} session={preview.session} /> : <p className="empty muted">No block has a panel yet.</p>}
              </>
            ) : preview.error ? (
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
                push(swap);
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
              <strong>{inside ? "To fix" : errors.length ? "Can't save yet" : "That didn't work"}</strong>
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
              key={`${selected}:${draft.count}`}
              id={selected}
              draft={draft}
              onSelect={setSelected}
              carries={(dir, port) => (dir === "in" ? contracts.input(selected, port) : contracts.output(selected, port))}
              pickers={pickersFor(selected)}
              live={
                preview.session?.has(selected)
                  ? { session: preview.session, edited: false, preview: true }
                  : session && session.revision === head.graph.revision && head.graph.instances[selected] ? { session, edited: count > 0 } : null
              }
            />
          ) : (
            <>
              <p className="muted small">Select a block to place it or change its settings. Drag from an output to an input to connect; select a link and press Delete to remove it. Hold Shift to pick several blocks.</p>
              {!inside && <LayoutSizes sizes={draft.graph.layout.sizes ?? {}} onApply={(sizes) => push([{ op: "setLayout", sizes }])} />}
            </>
          )}
          <h3>Add a block</h3>
          <Picker graph={draft.graph} near={selected ?? undefined} onPick={add} />
          </>)}
        </aside>
      </div>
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

type InspectorProps = {
  id: string;
  draft: DraftTools;
  onSelect: (id: string) => void;
  carries: (dir: "in" | "out", port: string) => string | undefined;
  pickers: Pickers;
  live: { session: Session; edited: boolean; preview?: boolean } | null;
};

const Inspector = ({ id, draft, onSelect, carries, pickers, live }: InspectorProps) => {
  const { graph, push } = draft;
  const { package: packageKey, config } = graph.instances[id]!;
  const panel = graph.layout.panels.find((p) => p.instance === id);
  const region = panel?.region;
  const manifest = packages.get(packageKey);
  const [pkg, version = ""] = packageKey.split("@");
  const versions = versionsOf(packageKey, packages);
  const place = (to: string) => {
    const where = REGIONS.find((r) => r === to);
    if (!where) push([{ op: "removePanel", instance: id }]);
    else push(panel ? placeOps(graph, id, where) : [{ op: "addPanel", instance: id, region: where }]);
  };
  return (
    <div className="inspect">
      <h3>{id}</h3>
      <p className="muted small">{packageKey}</p>
      {versions.length > 1 && (
        <label>
          Version
          <select value={version} onChange={(e) => push([{ op: "setPackage", id, package: `${pkg}@${e.target.value}` }])}>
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
      <details className="config"><summary className="small">Connections</summary><Connections id={id} draft={draft} onSelect={onSelect} /></details>
      {manifest && (
        <details className="ports">
          <summary className="small">What it takes and gives</summary>
          <ul className="small">
            {Object.entries(manifest.ports.inputs ?? {}).map(([p, port]) => <li key={`in${p}`}>in <b>{p}</b>: {port.type} of {carries("in", p) ?? port.schema}</li>)}
            {Object.entries(manifest.ports.outputs ?? {}).map(([p, port]) => <li key={`out${p}`}>out <b>{p}</b>: {port.type} of {carries("out", p) ?? port.schema}</li>)}
          </ul>
        </details>
      )}
      {manifest && <ConfigForm manifest={manifest} config={config ?? {}} pickers={pickers} onApply={(next) => push([{ op: "setConfig", id, config: next }])} />}
      {live && <LiveState id={id} {...live} />}
      <p className="muted small">Removing a block keeps its records; put it back and they're still there.</p>
    </div>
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
