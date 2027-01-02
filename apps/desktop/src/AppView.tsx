// An app as a person sees it: its panels in their regions, each drawing its block from one
// session. The workspace shows the saved revision this way; Compose shows a draft's preview.
import { useContext, useEffect, useMemo, useState, type ComponentType } from "react";
import { resolveBlock, type Session } from "@matter/runtime";
import type { Graph, Manifest, Panel as PanelSpec } from "@matter/protocol";
import { errorText, type ScopedHost } from "./host";
import { BlockBoundary, Ground, Panel, useBlock, type BlockProps } from "./blocks/shared";
import { Sources } from "./blocks/Sources";
import { PdfViewer } from "./blocks/PdfViewer";
import { Notes } from "./blocks/Notes";
import { Tasks } from "./blocks/Tasks";
import { Citations } from "./blocks/Citations";
import { declarativeView } from "./blocks/Declarative";
import { genericViews, inspectView } from "./blocks/Generic";
import { generalViews } from "./blocks/General";
import { ComponentView } from "./blocks/Component";
import { implementations, openSession } from "./runtime";
import { gridFor, REGIONS } from "./layout";
import { fills, tint, tintOf } from "./bricks";

const handlers = new Map<string, ComponentType<BlockProps>>([
  ["sources", Sources],
  ["pdfViewer", PdfViewer],
  ["notes", Notes],
  ["notesBySource", Notes],
  ["tasks", Tasks],
  ["citations", Citations],
  ...generalViews,
]);

// Built-in handlers by name; declarative entries get one of the app's fixed views, and components
// draw theirs from data. A block the
// session runs but that has nothing to draw shows what it's doing.
export const blockFor = (m: Manifest): ComponentType<BlockProps> | undefined =>
  m.entry.type === "builtin" ? handlers.get(m.entry.handler) ?? genericViews.get(m.entry.handler) ?? inspectView
  : m.entry.type === "declarative" ? declarativeView(m.entry.view)
  : ComponentView;

/** One session per graph: a new graph, or leaving, disposes the old one, and its late replies go nowhere. */
export const useSession = (graph: Graph | null, mode: "live" | "preview" = "live") => {
  const [live, setLive] = useState<{ session: Session } | { error: string } | null>(null);
  useEffect(() => {
    let close: (() => void) | undefined;
    let gone = false;
    setLive(null);
    if (!graph) return;
    openSession(graph, mode).then(
      (s) => (gone ? s.close() : ((close = s.close), setLive({ session: s.session }))),
      (e) => !gone && setLive({ error: errorText(e) }),
    );
    return () => {
      gone = true;
      close?.();
    };
  }, [graph, mode]);
  return live;
};

const FLEX = { small: 1, medium: 2, large: 3 } as const;

/** A panel that shows only while a yes/no output says yes. */
const ShownWhen = ({ session, when, children }: { session: Session; when: NonNullable<PanelSpec["when"]>; children: React.ReactNode }) => {
  useBlock(session, when.instance);
  const s = session.has(when.instance) ? session.output(when.instance, when.port) : { status: "unset" as const };
  return s.status === "ready" && s.value === true ? <>{children}</> : null;
};

/** How much of its region a panel takes: blocks that fill their space share what's left, the rest are as tall as they need. */
export const shapeOf = (panel: PanelSpec, manifest?: Manifest) => {
  const roomy = panel.size !== undefined || fills(manifest) || !manifest;
  return { className: roomy ? "slot roomy" : "slot", flex: roomy ? `${FLEX[panel.size ?? "medium"]} 1 0` : "none" };
};

export const Slot = ({ panel, graph, session, host }: { panel: PanelSpec; graph: Graph; session: Session; host: ScopedHost }) => {
  const { packages } = useContext(Ground);
  const id = panel.instance;
  const instance = graph.instances[id];
  const manifest = instance && packages.get(instance.package);
  const Block = manifest && blockFor(manifest);
  const resolved = instance ? resolveBlock(packages, implementations, instance.package) : undefined;
  const title = panel.title ?? manifest?.title ?? id;
  const body =
    manifest && Block && session.has(id) ? (
      <BlockBoundary title={title}>
        <Block instanceId={id} title={title} manifest={manifest} config={instance.config ?? {}} session={session} host={host} />
      </BlockBoundary>
    ) : (
      <Panel title={id}>
        <div className="empty">
          <p>{resolved && !resolved.ok ? resolved.message : `${instance?.package ?? id} can't run here.`}</p>
          <p className="muted">Its settings and data are kept until it's back.</p>
        </div>
      </Panel>
    );
  const { className: shape, flex } = shapeOf(panel, manifest);
  const style = { ...tint(tintOf(manifest)), flex };
  const slot =
    panel.collapsed === undefined ? (
      <div className={shape} style={style}>{body}</div>
    ) : (
      // Folding is the person's, for this sitting; `collapsed` is only how it starts.
      <details className={`${shape} fold`} style={style} open={!panel.collapsed}>
        <summary>{title}</summary>
        {body}
      </details>
    );
  return panel.when ? <ShownWhen session={session} when={panel.when}>{slot}</ShownWhen> : slot;
};

export const AppView = ({ graph, session }: { graph: Graph; session: Session }) => {
  const { hostFor } = useContext(Ground);
  const hosts = useMemo(() => new Map(Object.keys(graph.instances).map((id) => [id, hostFor(graph.appId, id)] as const)), [graph, hostFor]);
  const used = new Set(graph.layout.panels.map((p) => p.region));
  return (
    <div className="workspace" style={gridFor(used, graph.layout.sizes)}>
      {session.problems.length > 0 && <p className="error banner" role="alert">{session.problems.map((p) => p.message).join(" ")}</p>}
      {REGIONS.filter((r) => used.has(r)).map((region) => (
        <div key={region} className={`region region-${region}`}>
          {graph.layout.panels.filter((p) => p.region === region).map((p) => (
            <Slot key={p.instance} panel={p} graph={graph} session={session} host={hosts.get(p.instance)!} />
          ))}
        </div>
      ))}
    </div>
  );
};
