// Changing an app while looking at it. The blocks on the page are the draft's own, running as a
// preview; the app people use stays as it was until Save. Compose shows the same draft as a graph.
import { useContext, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Graph, Manifest, Panel as PanelSpec, Region } from "@matter/protocol";
import type { Revision, Session } from "@matter/runtime";
import { AppView, shapeOf, Slot } from "./AppView";
import { Ground } from "./blocks/shared";
import { Brick, tint, tintOf } from "./bricks";
import { packages } from "./builtins";
import { addOps, copyOps, placeOps, stepIn, swapOps, type Spot } from "./connect";
import { fieldLabel } from "./data/fields";
import { versionsOf } from "./draft";
import { Extras } from "./Extras";
import { errorText } from "./host";
import { Icon } from "./icons";
import { gridFor, REGIONS } from "./layout";
import { Picker } from "./Picker";
import { Behind, ConfigForm, Connections, PanelForm, PreviewAccess, usePickers } from "./settings";
import { nameOf, removeOps, renameOps } from "./simple";
import { useNewAccess, usePreview, useUndoKeys, type DraftTools } from "./useDraft";

export const PLACES: Record<Region, string> = { left: "Left", main: "Middle", right: "Right", bottom: "Bottom" };
const ALL = new Set(REGIONS);

type Props = { draft: DraftTools; list: string; adding?: boolean; onSaved: (r: Revision) => void; onLeave: () => void; onCompose: () => void; onData: () => void };
type Side = { kind: "add"; at?: Spot } | { kind: "block"; id: string; swapping?: boolean };

export const Edit = ({ draft, list, adding, onSaved, onLeave, onCompose, onData }: Props) => {
  const { graph, errors, error, count, push } = draft;
  const [view, setView] = useState<"arrange" | "try">("arrange");
  const [side, setSide] = useState<Side>({ kind: "add" });
  const [said, setSaid] = useState("");
  const preview = usePreview(draft);
  const access = useNewAccess(draft);
  useUndoKeys(draft);

  // Undo can take away the block the side is about.
  const open = side.kind === "block" && !graph.instances[side.id] ? { kind: "add" as const } : side;
  const selected = open.kind === "block" ? open.id : undefined;
  const select = (id: string) => setSide({ kind: "block", id });

  const add = (m: Manifest) => {
    const at: Spot = (open.kind === "add" && open.at) || { region: "main", ...lastIn(graph, "main") };
    const { id, ops, link, choices } = addOps(graph, packages, m, at);
    if (!push(ops)) return;
    select(id);
    const from = link?.from.split(".") ?? [];
    setSaid(link ? `Added ${m.title}. It takes ${fieldLabel(from[1]!).toLowerCase()} from ${nameOf(graph, from[0]!)}.`
      : choices ? `Added ${m.title}. Choose what it's connected to on the right.`
      : `Added ${m.title}.`);
  };
  const swap = (id: string, m: Manifest) => {
    const { ops, lost } = swapOps(graph, packages, id, m);
    if (!push(ops)) return;
    select(id);
    setSaid(`Now it's ${m.title}.${lost ? ` ${lost} connection${lost > 1 ? "s" : ""} didn't fit and came off.` : ""}`);
  };
  const remove = (id: string) => {
    const name = nameOf(graph, id);
    if (!push(removeOps(graph, id))) return;
    setSide({ kind: "add" });
    setSaid(`Removed ${name}. Undo brings it back.`);
  };
  const copy = (id: string) => {
    const made = copyOps(graph, packages, id);
    if (!push(made.ops)) return;
    select(made.id);
    setSaid(`Made a copy of ${nameOf(graph, id)}.`);
  };
  const place = (id: string, region: Region, before?: string) => {
    if (push(placeOps(graph, id, region, before))) setSaid(`Moved ${nameOf(graph, id)} to the ${PLACES[region].toLowerCase()}.`);
  };
  const save = async () => {
    const r = await draft.save();
    if (r) onSaved(r);
  };

  return (
    <div className="compose edit">
      <div className="compose-bar" data-tauri-drag-region>
        <span className="muted" role="status">{said || (count ? "" : "Nothing changes in your app until you save.")}{count > 0 && ` ${count} change${count > 1 ? "s" : ""} not saved.`}</span>
        <div className="seg" role="group" aria-label="Show">
          <button aria-pressed={view === "arrange"} onClick={() => setView("arrange")}>Arrange</button>
          <button aria-pressed={view === "try"} onClick={() => setView("try")}>Try it</button>
        </div>
        <button onClick={draft.undo} disabled={!count || draft.saving} title="Undo (⌘Z)">Undo</button>
        <button onClick={draft.redo} disabled={!draft.canRedo} title="Redo (⇧⌘Z)">Redo</button>
        {count ? <button disabled={draft.saving} onClick={() => (draft.discard(), setSaid("Put back to the version you saved."))}>Discard</button> : <button onClick={onLeave}>Done</button>}
        <button className="primary" onClick={() => void save()} disabled={!count || errors.length > 0 || draft.behind || draft.saving}>{draft.saving ? "Saving…" : "Save"}</button>
      </div>
      {(error || preview.error) && <p className="message error" role="alert">{error ?? `The preview couldn't start: ${preview.error}`}</p>}
      <Behind draft={draft} />
      <div className="compose-main">
        {view === "try" ? (
          <div className="preview" aria-label="Your changes, running">
            <p className="preview-note small">This is your app with the changes in it. Look around and type: it reads your data, but it won't save, send or open anything.</p>
            {preview.session && <PreviewAccess session={preview.session} />}
            {errors.length ? <p className="muted">Fix what's listed on the right first.</p>
              : !preview.session ? <p className="muted">Starting…</p>
              : graph.layout.panels.length ? <AppView graph={graph} session={preview.session} /> : <p className="muted">There's nothing in it yet.</p>}
          </div>
        ) : (
          <Canvas graph={graph} session={preview.session} selected={selected} spot={open.kind === "add" ? open.at : undefined} onSelect={select} onAdd={(at) => setSide({ kind: "add", at })} onPlace={place} onCopy={copy} onRemove={remove} onSizes={(sizes) => push([{ op: "setLayout", sizes }])} />
        )}
        <aside className="inspector" aria-label={selected ? "This block" : "Add something"}>
          {access.length > 0 && <div className="access"><strong>Saving will ask you to allow</strong><ul>{access.map((a) => <li key={a}>{a}</li>)}</ul></div>}
          {errors.length > 0 && (
            <div className="problems" role="alert">
              <strong>Before you can save</strong>
              <ul>{errors.map((d, i) => {
                const id = d.path?.match(/^\/instances\/([^/]+)/)?.[1];
                return <li key={i}>{id && graph.instances[id] && <button className="link" onClick={() => select(id)}>{nameOf(graph, id)}</button>} {d.message}</li>;
              })}</ul>
            </div>
          )}
          {open.kind === "block" && open.swapping ? (
            <>
              <button className="back" onClick={() => select(open.id)}><Icon name="back" />Keep {nameOf(graph, open.id)}</button>
              <h2>Replace {nameOf(graph, open.id)} with</h2>
              <Picker onPick={(m) => swap(open.id, m)} autoFocus />
            </>
          ) : selected ? (
            <BlockSide key={`${selected}:${count}`} id={selected} draft={draft} onSelect={select} onBack={() => setSide({ kind: "add" })} onPlace={place} onCopy={copy} onRemove={remove} onSwap={() => setSide({ kind: "block", id: selected, swapping: true })} />
          ) : (
            <>
              <h2>Add something</h2>
              {open.kind === "add" && open.at && <p className="muted small">It goes {open.at.near ? `after ${nameOf(graph, open.at.near)}` : "first"}, {open.at.region === "main" ? "in the middle" : open.at.region === "bottom" ? "at the bottom" : `on the ${open.at.region}`}.</p>}
              <Picker key={open.kind === "add" ? `${open.at?.region}:${open.at?.near}` : ""} graph={graph} near={open.kind === "add" ? open.at?.near ?? lastIn(graph, open.at?.region ?? "main").near : undefined} onPick={add} autoFocus={adding || (open.kind === "add" && !!open.at)} />
              <Extras graph={graph} list={list} onAdd={(ops) => push(ops)} onData={onData} onError={(e) => draft.setError(errorText(e))} />
              <div className="advanced">
                <p className="muted small">See every block and connection at once. Your unsaved changes come along.</p>
                <button onClick={onCompose}>Open Compose</button>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
};

const lastIn = (graph: Graph, region: Region): { near?: string } => {
  const last = graph.layout.panels.filter((p) => p.region === region).at(-1)?.instance;
  return last ? { near: last } : {};
};

type SideProps = { id: string; draft: DraftTools; onSelect: (id: string) => void; onBack: () => void; onPlace: (id: string, region: Region, before?: string) => void; onCopy: (id: string) => void; onRemove: (id: string) => void; onSwap: () => void };

const BlockSide = ({ id, draft, onSelect, onBack, onPlace, onCopy, onRemove, onSwap }: SideProps) => {
  const { graph, push } = draft;
  const inst = graph.instances[id]!;
  const manifest = packages.get(inst.package);
  const panel = graph.layout.panels.find((p) => p.instance === id);
  const name = nameOf(graph, id);
  const pickers = usePickers(graph.appId, graph).pickersFor(id);
  const newest = versionsOf(inst.package, packages)[0];
  const [pkg, version] = inst.package.split("@");
  return (
    <div className="inspect">
      <button className="back" onClick={onBack}><Icon name="back" />Add something else</button>
      <div className="block-name">
        <Brick of={manifest} />
        <input aria-label="Its name" defaultValue={name} maxLength={80} disabled={!panel} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={(e) => {
          const to = e.target.value.trim();
          if (to && to !== name) push(renameOps(graph, id, to));
        }} />
      </div>
      <p className="muted small">{manifest?.description ?? "This block isn't installed. Its settings are kept."}</p>
      <div className="row">
        <button onClick={onSwap}>Replace…</button>
        <button onClick={() => onCopy(id)}>Duplicate</button>
        <button className="danger" onClick={() => onRemove(id)}>Remove</button>
      </div>
      {newest && newest !== version && <p className="small">There's a newer version. <button className="link" onClick={() => push([{ op: "setPackage", id, package: `${pkg}@${newest}` }])}>Use {newest}</button></p>}
      {manifest && <section><h3>Connections</h3><Connections id={id} draft={draft} onSelect={onSelect} /></section>}
      {manifest && Object.keys(manifest.configSchema?.properties ?? {}).length > 0 && (
        <section><h3>Settings</h3><ConfigForm manifest={manifest} config={inst.config ?? {}} pickers={pickers} onApply={(next) => push([{ op: "setConfig", id, config: next }])} /></section>
      )}
      {panel ? (
        <section>
          <h3>Where it goes</h3>
          <select aria-label={`Where ${name} goes`} value={panel.region} onChange={(e) => {
            const to = REGIONS.find((r) => r === e.target.value);
            if (to) onPlace(id, to);
          }}>{REGIONS.map((r) => <option key={r} value={r}>{PLACES[r]}</option>)}</select>
          <PanelForm id={id} panel={panel} conditions={pickers.conditions} push={push} />
        </section>
      ) : (
        <p className="small">It works out of sight. <button className="link" onClick={() => push([{ op: "addPanel", instance: id, region: "main" }])}>Show it in the app</button></p>
      )}
      {manifest?.documentation && <details className="config"><summary>How to use it</summary><p className="small prose">{manifest.documentation}</p></details>}
    </div>
  );
};

type CanvasProps = {
  graph: Graph; session: Session | null; selected?: string; spot?: Spot;
  onSelect: (id: string) => void; onAdd: (at: Spot) => void; onPlace: (id: string, region: Region, before?: string) => void;
  onCopy: (id: string) => void; onRemove: (id: string) => void; onSizes: (s: NonNullable<Graph["layout"]["sizes"]>) => void;
};
type Drop = { id: string; region: Region; before?: string };

/** The region under the pointer, and the panel there that the dragged one would go before. */
const dropAt = (id: string, x: number, y: number): Drop | null => {
  const box = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-region]");
  const region = REGIONS.find((r) => r === box?.dataset.region);
  if (!box || !region) return null;
  const next = [...box.querySelectorAll<HTMLElement>("[data-slot]")].find((s) => {
    const { top, height } = s.getBoundingClientRect();
    return y < top + height / 2;
  });
  return { id, region, ...(next?.dataset.slot ? { before: next.dataset.slot } : {}) };
};

const Canvas = ({ graph, session, selected, spot, onSelect, onAdd, onPlace, onCopy, onRemove, onSizes }: CanvasProps) => {
  const { hostFor } = useContext(Ground);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [sizes, setSizes] = useState<Graph["layout"]["sizes"] | null>(null);
  const { panels } = graph.layout;
  const hidden = Object.keys(graph.instances).filter((id) => !panels.some((p) => p.instance === id));

  const card = (p: PanelSpec, at: { up: { before?: string } | null; down: { before?: string } | null }) => {
    const id = p.instance;
    const name = nameOf(graph, id);
    const manifest = packages.get(graph.instances[id]?.package ?? "");
    const keys = (e: KeyboardEvent) => {
      const step = e.key === "ArrowUp" ? at.up : e.key === "ArrowDown" ? at.down : null;
      const across = ["left", "main", "right"] as const;
      const column = across.find((_, i) => across[i + (e.key === "ArrowLeft" ? 1 : -1)] === p.region);
      if (step) onPlace(id, p.region, step.before);
      else if (column && (e.key === "ArrowLeft" || e.key === "ArrowRight")) onPlace(id, column);
      else return;
      e.preventDefault();
    };
    // The pointer is followed by hand: a webview's own drag and drop also takes files, and fights over them.
    const drag = {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => e.currentTarget.setPointerCapture(e.pointerId),
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => e.currentTarget.hasPointerCapture(e.pointerId) && setDrop(dropAt(id, e.clientX, e.clientY)),
      onPointerUp: () => {
        if (drop) onPlace(id, drop.region, drop.before);
        setDrop(null);
      },
      onPointerCancel: () => setDrop(null),
    };
    const { flex } = shapeOf(p, manifest);
    return (
      <div className="edit-slot" data-slot={id} data-on={selected === id || undefined} data-lifted={drop?.id === id || undefined} style={{ ...tint(tintOf(manifest)), flex }}>
        <div className="edit-bar">
          <button className="icon-button grip" aria-label={`Move ${name}. Drag it, or use the arrow keys.`} title="Drag to move" onKeyDown={keys} {...drag}><Icon name="grip" /></button>
          <button className="edit-name" aria-pressed={selected === id} onClick={() => onSelect(id)}>{name}</button>
          {p.when && <span className="muted small">sometimes hidden</span>}
          <button className="icon-button" aria-label={`Move ${name} up`} title="Move up" disabled={!at.up} onClick={() => onPlace(id, p.region, at.up?.before)}><Icon name="up" /></button>
          <button className="icon-button" aria-label={`Move ${name} down`} title="Move down" disabled={!at.down} onClick={() => onPlace(id, p.region, at.down?.before)}><Icon name="down" /></button>
          <button className="icon-button" aria-label={`Duplicate ${name}`} title="Duplicate" onClick={() => onCopy(id)}><Icon name="copy" /></button>
          <button className="icon-button danger" aria-label={`Remove ${name}`} title="Remove" onClick={() => onRemove(id)}><Icon name="delete" /></button>
        </div>
        <div className="edit-body" onClick={() => onSelect(id)}>
          <div inert>
            {session?.has(id)
              // Shown open and always, so there's something to edit.
              ? <Slot panel={{ instance: id, region: p.region, ...(p.title ? { title: p.title } : {}), ...(p.size ? { size: p.size } : {}) }} graph={graph} session={session} host={hostFor(graph.appId, id)} />
              : <p className="empty muted">{session ? "Choose its settings on the right to see it here." : "Starting…"}</p>}
          </div>
        </div>
      </div>
    );
  };
  const gap = (region: Region, before: string | undefined, near: string | undefined, label: string) => {
    const here = spot?.region === region && spot.before === before && spot.near === near;
    const aimed = drop?.region === region && drop.before === before;
    return <button className="gap" data-on={here || aimed || undefined} aria-label={label} title="Add a block here" onClick={() => onAdd({ region, ...(before ? { before } : {}), ...(near ? { near } : {}) })}><Icon name="plus" />{!before && !near && <span>{PLACES[region]}</span>}</button>;
  };

  return (
    <div className="edit-page">
      <div className="workspace" style={gridFor(ALL, sizes ?? graph.layout.sizes)}>
        {REGIONS.map((region) => {
          const here = panels.filter((p) => p.region === region);
          return (
            <div key={region} className={`region region-${region}${here.length ? "" : " bare"}`} data-region={region} aria-label={PLACES[region]} role="group">
              {region !== "main" && <Sash region={region} sizes={graph.layout.sizes ?? {}} onMove={setSizes} onDone={(s) => (setSizes(null), onSizes(s))} />}
              {gap(region, here[0]?.instance, undefined, here.length ? `Add a block above ${nameOf(graph, here[0]!.instance)}` : `Add a block: ${PLACES[region].toLowerCase()}`)}
              {here.map((p, i) => (
                <div key={p.instance} style={{ display: "contents" }}>
                  {card(p, { up: stepIn(graph, p.instance, -1), down: stepIn(graph, p.instance, 1) })}
                  {gap(region, here[i + 1]?.instance, p.instance, `Add a block after ${nameOf(graph, p.instance)}`)}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {hidden.length > 0 && (
        <div className="offstage small">
          <span className="muted">Working out of sight:</span>
          {hidden.map((id) => <button key={id} aria-pressed={selected === id} onClick={() => onSelect(id)}>{nameOf(graph, id)}</button>)}
        </div>
      )}
    </div>
  );
};

const LIMITS = { left: [160, 640], right: [160, 640], bottom: [15, 70] } as const;

/** The edge of a side region, for making it wider or taller. */
const Sash = ({ region, sizes, onMove, onDone }: { region: keyof typeof LIMITS; sizes: NonNullable<Graph["layout"]["sizes"]>; onMove: (s: NonNullable<Graph["layout"]["sizes"]>) => void; onDone: (s: NonNullable<Graph["layout"]["sizes"]>) => void }) => {
  const held = useRef<{ x: number; y: number; from: number; tall: number; to: number } | null>(null);
  const [least, most] = LIMITS[region];
  const clamp = (n: number) => Math.round(Math.min(most, Math.max(least, n)));
  const measure = (el: HTMLElement) => {
    const box = el.parentElement!.getBoundingClientRect();
    const tall = el.closest(".workspace")!.clientHeight;
    return { tall, now: region === "bottom" ? (box.height / tall) * 100 : box.width };
  };
  const end = () => {
    const h = held.current;
    held.current = null;
    if (h && h.to !== clamp(h.from)) onDone({ ...sizes, [region]: h.to });
  };
  return (
    <div
      className="sash" role="separator" tabIndex={0} aria-orientation={region === "bottom" ? "horizontal" : "vertical"} aria-label={`Size of the ${PLACES[region].toLowerCase()} side. Use the arrow keys.`}
      aria-valuemin={least} aria-valuemax={most} aria-valuenow={sizes[region] ?? (region === "bottom" ? 30 : 240)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const { now, tall } = measure(e.currentTarget);
        held.current = { x: e.clientX, y: e.clientY, from: now, tall, to: clamp(now) };
      }}
      onPointerMove={(e) => {
        const h = held.current;
        if (!h) return;
        h.to = clamp(region === "left" ? h.from + e.clientX - h.x : region === "right" ? h.from - e.clientX + h.x : h.from + ((h.y - e.clientY) / h.tall) * 100);
        onMove({ ...sizes, [region]: h.to });
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        const grow = { left: "ArrowRight", right: "ArrowLeft", bottom: "ArrowUp" }[region];
        const shrink = { left: "ArrowLeft", right: "ArrowRight", bottom: "ArrowDown" }[region];
        if (e.key !== grow && e.key !== shrink) return;
        e.preventDefault();
        onDone({ ...sizes, [region]: clamp(measure(e.currentTarget).now + (e.key === grow ? 1 : -1) * (region === "bottom" ? 5 : 20)) });
      }}
    />
  );
};
