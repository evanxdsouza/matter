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
import type { Manifest, Region } from "@matter/protocol";
import type { PatchOp, Revision } from "@matter/runtime";
import { revisionStore } from "./host";
import { packages, researchKit } from "./kit";
import { REGIONS } from "./layout";
import { autoLayout, defaultConfig, draftOf, freshId, saveDraft } from "./draft";

type BlockData = { title: string; manifest?: Manifest; region?: Region };
type BlockNode = Node<BlockData, "block">;

const Block = ({ data, selected }: NodeProps<BlockNode>) => {
  const inputs = Object.entries(data.manifest?.ports.inputs ?? {});
  const outputs = Object.entries(data.manifest?.ports.outputs ?? {});
  return (
    <div className={`flow-block${selected ? " selected" : ""}${data.manifest ? "" : " missing"}`}>
      <div className="flow-head">
        <strong>{data.title}</strong>
        <span className="muted small">{data.region ?? "hidden"}</span>
      </div>
      <div className="flow-ports">
        <ul>
          {inputs.map(([name, p]) => (
            <li key={name} title={`${p.type} · ${p.schema}`}>
              <Handle type="target" position={Position.Left} id={name} />
              {name}
            </li>
          ))}
        </ul>
        <ul className="out">
          {outputs.map(([name, p]) => (
            <li key={name} title={`${p.type} · ${p.schema}`}>
              {name}
              <Handle type="source" position={Position.Right} id={name} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

const nodeTypes = { block: Block };

const takesCollection = (m?: Manifest) => {
  const props = m?.configSchema?.properties;
  return typeof props === "object" && props !== null && "collectionId" in props;
};

export const Compose = ({ head, onSaved }: { head: Revision; onSaved: (r: Revision) => void }) => {
  const [ops, setOps] = useState<PatchOp[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = useMemo(() => draftOf(head.graph, ops, packages), [head, ops]);
  const errors = draft.diagnostics.filter((d) => d.severity === "error");
  const push = (...more: PatchOp[]) => {
    setError(null);
    setOps((o) => [...o, ...more]);
  };

  const [nodes, setNodes, onNodesChange] = useNodesState<BlockNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    const placed = autoLayout(draft.graph);
    const region = new Map(draft.graph.layout.panels.map((p) => [p.instance, p.region]));
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return Object.entries(draft.graph.instances).map(([id, inst]): BlockNode => {
        const manifest = packages.get(inst.package);
        return {
          id,
          type: "block",
          position: old.get(id)?.position ?? placed.get(id)!,
          selected: id === selected,
          data: { title: manifest ? `${manifest.title} · ${id}` : `${id} (not installed)`, manifest, region: region.get(id) },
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
    if (c.sourceHandle && c.targetHandle) push({ op: "connect", from: `${c.source}.${c.sourceHandle}`, to: `${c.target}.${c.targetHandle}` });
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

  const add = (m: Manifest) => {
    const pkg = `${m.id}@${m.version}`;
    const id = freshId(draft.graph, m.id.split(".").pop()!.replace(/-./g, (s) => s[1]!.toUpperCase()));
    const config = defaultConfig(researchKit(), pkg);
    push({ op: "addInstance", id, package: pkg, ...(config ? { config } : {}) }, { op: "addPanel", instance: id, region: "right" });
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
    const undo = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "z" && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        setOps((o) => o.slice(0, -1));
      }
    };
    window.addEventListener("keydown", undo);
    return () => window.removeEventListener("keydown", undo);
  }, []);

  const inst = selected ? draft.graph.instances[selected] : undefined;

  return (
    <div className="compose">
      <div className="compose-bar">
        <span className="muted">{ops.length ? `${ops.length} unsaved change${ops.length > 1 ? "s" : ""}` : "No changes"}</span>
        <button onClick={() => setOps((o) => o.slice(0, -1))} disabled={!ops.length} title="Undo (⌘Z)">Undo</button>
        <button onClick={() => setOps([])} disabled={!ops.length}>Discard</button>
        <button className="primary" onClick={save} disabled={!ops.length || errors.length > 0 || saving}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <div className="compose-main">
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
            proOptions={{ hideAttribution: true }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <aside className="inspector">
          {(errors.length > 0 || error) && (
            <div className="problems" role="alert">
              <strong>Can't save yet</strong>
              <ul>
                {errors.map((d, i) => <li key={i}>{d.message}</li>)}
                {error && <li>{error}</li>}
              </ul>
            </div>
          )}
          {inst && selected ? (
            <Inspector key={`${selected}:${ops.length}`} id={selected} config={inst.config} takesCollection={takesCollection(packages.get(inst.package))} region={draft.graph.layout.panels.find((p) => p.instance === selected)?.region} push={push} />
          ) : (
            <p className="muted small">Select a block to place it or change its settings. Drag from an output to an input to connect; select a link and press Delete to remove it.</p>
          )}
          <h3>Add a block</h3>
          <ul className="palette">
            {[...packages.values()].map((m) => (
              <li key={`${m.id}@${m.version}`}>
                <button onClick={() => add(m)}>
                  <strong>{m.title}</strong>
                  <span className="muted small">{m.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
};

const Inspector = ({ id, config, takesCollection, region, push }: { id: string; config?: Record<string, unknown>; takesCollection: boolean; region?: Region; push: (...o: PatchOp[]) => void }) => {
  const [collection, setCollection] = useState(typeof config?.collectionId === "string" ? config.collectionId : "");
  const place = (to: string) =>
    push(...(region ? [{ op: "removePanel", instance: id } as const] : []), ...(to ? [{ op: "addPanel", instance: id, region: to as Region } as const] : []));
  return (
    <div className="inspect">
      <h3>{id}</h3>
      <label>
        Place in
        <select value={region ?? ""} onChange={(e) => place(e.target.value)}>
          {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
          <option value="">hidden</option>
        </select>
      </label>
      {takesCollection && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            push({ op: "setConfig", id, config: { ...(config ?? {}), collectionId: collection.trim() } });
          }}
        >
          <label>
            Collection
            <input value={collection} onChange={(e) => setCollection(e.target.value)} />
          </label>
          <button disabled={!collection.trim() || collection.trim() === config?.collectionId}>Apply</button>
        </form>
      )}
      <p className="muted small">Removing a block keeps its records; put it back and they're still there.</p>
    </div>
  );
};
