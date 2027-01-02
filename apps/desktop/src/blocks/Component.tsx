// Draws a component: its own view if it has one, else the blocks inside it. A view is data made of
// the node types below (protocol/src/component.ts). It can't carry markup or code, and text is
// always text.
import { useContext, useMemo, useState, type ComponentType } from "react";
import type { Manifest, UiNode } from "@matter/protocol";
import { asText } from "@matter/runtime";
import { blockFor } from "../AppView";
import { Chart } from "./Chart";
import { DataTable } from "./DataTable";
import { Trouble } from "./Generic";
import { Items, TextBlock } from "./General";
import { Markdown } from "./Markdown";
import { BlockBoundary, Ground, Panel, useBlock, type BlockProps } from "./shared";

type Draw = BlockProps & { manifest: Manifest };

/** What a node's `from` says right now; null when there's nothing. */
const read = ({ session, instanceId, config }: Draw, from: string): unknown => {
  const [kind, name = ""] = from.split(/:(.*)/s);
  if (kind === "config") return config[name] ?? null;
  if (kind === "state") {
    const s = session.shown(instanceId);
    return s.status === "ready" ? (s.value as Record<string, unknown>)[name] ?? null : null;
  }
  const [inner = "", port = ""] = name.split(".");
  const s = kind === "input" ? session.input(instanceId, name) : kind === "output" ? session.output(instanceId, name) : session.output(`${instanceId}/${inner}`, port);
  return s.status === "ready" ? s.value ?? null : null;
};

const Inner = ({ p, name }: { p: Draw; name: string }) => {
  const { packages, hostFor } = useContext(Ground);
  const id = `${p.instanceId}/${name}`;
  const nested = p.session.components.get(id);
  const spec = p.manifest.entry.type === "composite" ? p.manifest.entry.graph.instances[name] : undefined;
  const manifest = nested?.manifest ?? (spec && packages.get(spec.package));
  const host = useMemo(() => hostFor(p.session.appId, id), [hostFor, p.session.appId, id]);
  const View = manifest && blockFor(manifest);
  if (!View || !p.session.has(id)) return <p className="error">{name} can't be shown here.</p>;
  return (
    <BlockBoundary title={manifest.title}>
      <View instanceId={id} title={manifest.title} manifest={manifest} config={nested?.config ?? p.session.graph.instances[id]?.config ?? {}} session={p.session} host={host} />
    </BlockBoundary>
  );
};

const Tabs = ({ p, tabs }: { p: Draw; tabs: { title: string; child: UiNode }[] }) => {
  const [open, setOpen] = useState(0);
  return (
    <div>
      <div className="row" role="tablist">
        {tabs.map((t, i) => <button key={i} role="tab" aria-selected={i === open} className={i === open ? "primary" : undefined} onClick={() => setOpen(i)}>{t.title}</button>)}
      </div>
      <div role="tabpanel" aria-label={tabs[open]!.title}><Node p={p} node={tabs[open]!.child} /></div>
    </div>
  );
};

const Field = ({ p, node }: { p: Draw; node: Extract<UiNode, { type: "input" }> }) => {
  const value = read(p, `state:${node.state}`);
  const set = (v: unknown) => p.session.change(p.instanceId, node.state, v);
  const text = value === null ? "" : String(value);
  const arrived = node.choices ? read(p, node.choices) : null;
  const options = [...(node.options ?? []), ...(Array.isArray(arrived) ? arrived.map(String) : [])];
  return (
    <label className="form-field">
      <span>{node.label}</span>
      {node.as === "checkbox" ? <input type="checkbox" checked={value === true} onChange={(e) => set(e.target.checked)} />
        : node.as === "select" ? <select value={text} onChange={(e) => set(e.target.value)}>{!options.includes(text) && <option value={text}>{text || "—"}</option>}{options.map((o) => <option key={o}>{o}</option>)}</select>
        : node.as === "area" ? <textarea className="text-area" rows={6} value={text} onChange={(e) => set(e.target.value)} />
        : node.as === "number" ? <input type="number" value={text} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))} />
        : node.as === "date" ? <input type="date" value={text} onChange={(e) => set(e.target.value)} />
        : <input type="text" value={text} onChange={(e) => set(e.target.value)} />}
      {node.hint && <span className="muted small">{node.hint}</span>}
    </label>
  );
};

const Node = ({ p, node }: { p: Draw; node: UiNode }) => {
  const send = (port: string, payload?: unknown) => void p.session.send(p.instanceId, port, payload);
  switch (node.type) {
    case "column": case "row": return <div className={node.type === "row" ? "row" : "stack"}>{node.children.map((c, i) => <Node key={i} p={p} node={c} />)}</div>;
    case "tabs": return <Tabs p={p} tabs={node.tabs} />;
    case "text": {
      const said = node.from ? asText(read(p, node.from)) : node.text;
      if (!said && node.empty) return <p className="empty muted">{node.empty}</p>;
      return <p className={node.style === "muted" ? "muted" : node.style === "title" ? "row-title" : undefined}>{said}</p>;
    }
    case "code": return <TextBlock code text={asText(read(p, node.from))} />;
    case "list": {
      const items = read(p, node.from);
      return <Items items={Array.isArray(items) ? items : []} title={node.title ?? "title"} subtitle={node.subtitle} empty={node.empty ?? "Nothing here yet."} onPick={node.send && Array.isArray(items) ? (i) => send(node.send!, items[i]) : undefined} />;
    }
    case "image": {
      const a = p.manifest.assets?.[node.asset];
      return a ? <img className="component-image" alt={node.alt} src={`data:${a.mime};base64,${a.data}`} /> : null;
    }
    case "progress": {
      const n = Number(read(p, node.from) ?? 0);
      return <progress aria-label={node.label ?? "Progress"} max={node.max ?? 100} value={Number.isFinite(n) ? n : 0} />;
    }
    case "when": return read(p, node.from) === (node.is ?? true) ? <Node p={p} node={node.child} /> : null;
    case "input": return <Field p={p} node={node} />;
    case "button": return <button disabled={p.session.mode === "preview"} onClick={() => send(node.send)}>{node.label}</button>;
    case "block": return <Inner p={p} name={node.block} />;
    case "table": {
      const columns = node.columns ? read(p, node.columns) : null;
      return <DataTable rows={read(p, node.from)} columns={Array.isArray(columns) ? columns.map(String) : undefined} empty={node.empty ?? "No rows yet."} />;
    }
    case "chart": return <Chart as={node.as} points={read(p, node.from)} label={node.label ?? "label"} value={node.value ?? "value"} title={node.title ?? p.title} empty={node.empty ?? "Nothing to draw yet."} />;
    case "markdown": return <Markdown text={asText(read(p, node.from))} empty={node.empty ?? "Nothing to show yet."} />;
    case "section": return <details className="section" open={node.open}><summary>{node.title}</summary><Node p={p} node={node.child} /></details>;
    case "status": {
      const said = node.from ? asText(read(p, node.from)) : node.text;
      const tone = node.tone ?? "info";
      return said ? <p className={`message ${tone}`} role={tone === "error" ? "alert" : "status"}>{said}</p> : null;
    }
    case "metric": return <p className="metric"><span className="muted small">{node.label}</span><span className="big">{asText(read(p, node.from)) || "—"}</span></p>;
  }
};

export const ComponentView: ComponentType<BlockProps> = (props) => {
  useBlock(props.session, props.instanceId);
  const { manifest, title, session, instanceId } = props;
  if (!manifest) return null;
  const p = { ...props, manifest, config: session.components.get(instanceId)?.config ?? session.graph.instances[instanceId]?.config ?? props.config };
  const inside = manifest.entry.type === "composite" ? Object.keys(manifest.entry.graph.instances) : [];
  return (
    <Panel title={title}>
      <div className="component stack">
        {manifest.ui ? <Node p={p} node={manifest.ui} />
          : inside.length ? inside.map((name) => <Inner key={name} p={p} name={name} />)
          : Object.keys(manifest.ports.outputs ?? {}).map((o) => <p key={o} className="small"><b>{o}</b>: {asText(read(p, `output:${o}`)).slice(0, 300)}</p>)}
        <Trouble session={session} instanceId={instanceId} />
      </div>
    </Panel>
  );
};
