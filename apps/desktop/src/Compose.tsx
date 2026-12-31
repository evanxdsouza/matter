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
import { effectiveContracts, type Manifest, type Region } from "@matter/protocol";
import { describeGrant, type PatchOp, type Revision, type Session } from "@matter/runtime";
import { revisionStore } from "./host";
import { packages } from "./builtins";
import { REGIONS } from "./layout";
import { autoLayout, defaultConfig, draftOf, freshId, prepareProposal, saveDraft, upgradeOps, upgradesFor } from "./draft";

// `carries`: each port's effective contract in this draft, e.g. a generic record port narrowed to assignments.
type BlockData = { title: string; manifest?: Manifest; region?: Region; carries: Record<string, string> };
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

export const Compose = ({ head, session, onSaved }: { head: Revision; session: Session | null; onSaved: (r: Revision) => void }) => {
  const [ops, setOps] = useState<PatchOp[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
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
    setOps((o) => [...o, ...more]);
  };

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
          selected: id === selected,
          data: {
            title: manifest ? `${manifest.title} · ${id}` : `${id} (not installed)`,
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

  const add = (m: Manifest) => {
    const pkg = `${m.id}@${m.version}`;
    const id = freshId(draft.graph, m.id.split(".").pop()!.replace(/-./g, (s) => s[1]!.toUpperCase()));
    const config = defaultConfig(packages.get(pkg));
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
        <span className="muted">
          {ops.length ? `Draft: ${ops.length} unsaved change${ops.length > 1 ? "s" : ""}. Nothing runs until you save.` : `Live: revision ${head.graph.revision}`}
        </span>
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
          {access.length > 0 && (
            <div className="access">
              <strong>Saving will ask you to allow</strong>
              <ul>{access.map((a) => <li key={a}>{a}</li>)}</ul>
            </div>
          )}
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
            <Inspector
              key={`${selected}:${ops.length}`}
              id={selected}
              packageKey={inst.package}
              config={inst.config}
              region={draft.graph.layout.panels.find((p) => p.instance === selected)?.region}
              push={push}
              upgrade={(v) => push(...upgradeOps(draft.graph, selected, v))}
              live={session && session.revision === head.graph.revision && head.graph.instances[selected] ? { session, edited: ops.length > 0 } : null}
            />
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

type InspectorProps = {
  id: string;
  packageKey: string;
  config?: Record<string, unknown>;
  region?: Region;
  push: (...o: PatchOp[]) => void;
  upgrade: (version: string) => void;
  live: { session: Session; edited: boolean } | null;
};

const Inspector = ({ id, packageKey, config, region, push, upgrade, live }: InspectorProps) => {
  const manifest = packages.get(packageKey);
  const newer = upgradesFor(packageKey, packages);
  const place = (to: string) =>
    push(...(region ? [{ op: "removePanel", instance: id } as const] : []), ...(to ? [{ op: "addPanel", instance: id, region: to as Region } as const] : []));
  return (
    <div className="inspect">
      <h3>{id}</h3>
      <p className="muted small">{packageKey}</p>
      {newer[0] && (
        <p className="small">
          {newer[0]} of this block is available. <button className="link" onClick={() => upgrade(newer[0]!)}>Upgrade</button>
        </p>
      )}
      <label>
        Place in
        <select value={region ?? ""} onChange={(e) => place(e.target.value)}>
          {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
          <option value="">hidden</option>
        </select>
      </label>
      {manifest && <ConfigForm manifest={manifest} config={config ?? {}} onApply={(next) => push({ op: "setConfig", id, config: next })} />}
      {live && <LiveState id={id} {...live} />}
      <p className="muted small">Removing a block keeps its records; put it back and they're still there.</p>
    </div>
  );
};

type Field = { type?: string | string[]; enum?: unknown[]; title?: string };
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

/** Settings from the block's own config schema. The draft checks the result against that schema. */
const ConfigForm = ({ manifest, config, onApply }: { manifest: Manifest; config: Record<string, unknown>; onApply: (c: Record<string, unknown>) => void }) => {
  const fields = Object.entries((manifest.configSchema?.properties ?? {}) as Record<string, Field>);
  const [text, setText] = useState(() => Object.fromEntries(fields.map(([k]) => [k, shown(config[k])])));
  if (!fields.length) return null;
  const next = () => {
    const out: Record<string, unknown> = {};
    for (const [k, f] of fields) {
      const v = f.type === "boolean" ? text[k] === "true" : read(text[k] ?? "", f);
      if (v !== undefined) out[k] = v;
    }
    return out;
  };
  return (
    <form
      className="config"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(next());
      }}
    >
      {fields.map(([k, f]) => (
        <label key={k}>
          {f.title ?? k}
          {f.enum ? (
            <select value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })}>
              <option value="" />
              {f.enum.map((o) => <option key={String(o)} value={shown(o)}>{String(o)}</option>)}
            </select>
          ) : f.type === "boolean" ? (
            <input type="checkbox" checked={text[k] === "true"} onChange={(e) => setText({ ...text, [k]: String(e.target.checked) })} />
          ) : scalar(f.type) ? (
            <input value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
          ) : (
            <textarea rows={2} placeholder="JSON" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
          )}
        </label>
      ))}
      <button disabled={JSON.stringify(next()) === JSON.stringify(config)}>Apply</button>
    </form>
  );
};

/** What the saved revision's block is doing right now. Never record contents: counts and states only. */
const LiveState = ({ id, session, edited }: { id: string; session: Session; edited: boolean }) => {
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
      <h4>Running now{edited ? " (saved version, not your draft)" : ""}</h4>
      <p className="small">State: {d.lifecycle}</p>
      <ul className="small">{row("in", d.inputs)}{row("out", d.outputs)}</ul>
      {d.lastResult && <p className="small">Last action: {d.lastResult.ok ? "done" : d.lastResult.message}</p>}
      {d.log.length > 0 && <ul className="small muted">{d.log.slice(-5).map((e, i) => <li key={i}>{e.code}: {e.message}</li>)}</ul>}
    </div>
  );
};
