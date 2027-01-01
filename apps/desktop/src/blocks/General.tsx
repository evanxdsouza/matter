// Views for the blocks that aren't about records: text, lists of anything, files, the web, a model.
import { useState, type ComponentType } from "react";
import { asText } from "@matter/runtime";
import { Result, Status } from "./Generic";
import { Panel, useBlock, useInput, type BlockProps } from "./shared";

const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

const TextEditor = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const s = session.output(instanceId, "text");
  const name = str(config.label, title);
  return (
    <Panel title={name}>
      <textarea
        aria-label={name}
        className="text-area"
        rows={typeof config.rows === "number" ? config.rows : 8}
        placeholder={str(config.placeholder, "")}
        value={s.status === "ready" ? String(s.value) : ""}
        onChange={(e) => void session.dispatch(instanceId, "text", e.target.value)}
      />
    </Panel>
  );
};

export const TextBlock = ({ text, code }: { text: string; code?: boolean }) => (code ? <pre className="text-code">{text}</pre> : <div className="text-plain">{text}</div>);

const TextView = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const s = session.input(instanceId, "text");
  const text = s.status === "ready" ? asText(s.value) : "";
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied("yes"), () => setCopied("no"));
  return (
    <Panel title={str(config.label, title)} actions={<button disabled={!text} onClick={() => void copy()} onBlur={() => setCopied(null)}>{copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy"}</button>}>
      {s.status === "failed" ? <p className="error" role="alert">{s.error}</p>
        : s.status === "loading" ? <p className="muted">Loading…</p>
        : text ? <TextBlock text={text} code={config.format === "code"} />
        : <p className="empty muted">{str(config.empty, "Nothing to show yet.")}</p>}
    </Panel>
  );
};

const fieldOf = (item: unknown, field: unknown) =>
  typeof item === "object" && item !== null && typeof field === "string" && Object.hasOwn(item, field) ? asText((item as Record<string, unknown>)[field]) : "";

export const Items = ({ items, title, subtitle, empty, selected, onPick }: { items: unknown[]; title?: unknown; subtitle?: unknown; empty: string; selected?: unknown; onPick?: (index: number) => void }) => {
  if (!items.length) return <p className="empty muted">{empty}</p>;
  const now = JSON.stringify(selected ?? null);
  return (
    <ul className="list">
      {items.map((item, i) => {
        const inside = (
          <>
            <span className="row-title">{fieldOf(item, title) || (typeof item === "object" ? JSON.stringify(item) : String(item))}</span>
            {fieldOf(item, subtitle) && <span className="muted small">{fieldOf(item, subtitle)}</span>}
          </>
        );
        return <li key={i}>{onPick ? <button className="row" aria-pressed={selected != null && JSON.stringify(item) === now} onClick={() => onPick(i)}>{inside}</button> : <div className="row">{inside}</div>}</li>;
      })}
    </ul>
  );
};

const ItemList = ({ instanceId, title, config, session }: BlockProps) => {
  const items = useInput<unknown>(session, instanceId, "items");
  const s = session.input(instanceId, "items");
  const picked = session.output(instanceId, "selected");
  return (
    <Panel title={title}>
      {s.status === "failed" ? <p className="error" role="alert">{s.error}</p> : s.status === "loading" ? <p className="muted">Loading…</p> : null}
      {Array.isArray(items) || items == null ? (
        s.status !== "failed" && s.status !== "loading" && (
          <Items items={items ?? []} title={config.titleField ?? "title"} subtitle={config.subtitleField} empty={str(config.empty, "Nothing here yet.")} selected={picked.status === "ready" ? picked.value : null} onPick={(i) => session.change(instanceId, "picked", i)} />
        )
      ) : (
        <p className="error" role="alert">What's connected here isn't a list.</p>
      )}
    </Panel>
  );
};

/** A block whose whole face is one button that runs its action. */
const pressable = (port: string, fallback: string, ready: (p: BlockProps) => string | null) =>
  function Pressable(p: BlockProps) {
    const { instanceId, title, config, session } = p;
    useBlock(session, instanceId);
    const note = ready(p);
    const busy = session.lifecycle(instanceId) === "running";
    return (
      <Panel title={title}>
        <button className="primary" disabled={busy || session.mode === "preview"} onClick={() => void session.invoke(instanceId, port)}>{busy ? "Working…" : str(config.label, fallback)}</button>
        {note && <p className="muted small">{note}</p>}
        <Result result={session.lastResult(instanceId)} />
      </Panel>
    );
  };

const fileName = ({ session, instanceId }: BlockProps) => {
  const s = session.output(instanceId, "file");
  return s.status === "ready" && s.value ? (s.value as { name: string }).name : "No file chosen yet.";
};

const Fetch = ({ instanceId, title, config, session }: BlockProps) => {
  useBlock(session, instanceId);
  const s = session.output(instanceId, "info");
  const info = s.status === "ready" ? (s.value as { url: string; status: number }) : null;
  return (
    <Panel title={title} actions={<button disabled={session.mode === "preview"} onClick={() => void session.send(instanceId, "refresh")}>Refresh</button>}>
      <p className="muted small">{str(config.url, "Set an address.")}</p>
      {info && <p className="small" role="status">Loaded ({info.status}).</p>}
      <Status session={session} instanceId={instanceId} />
    </Panel>
  );
};

export const generalViews: [string, ComponentType<BlockProps>][] = [
  ["textEditor", TextEditor],
  ["textView", TextView],
  ["itemList", ItemList],
  ["filePicker", pressable("pick", "Choose a file", fileName)],
  ["saveFile", pressable("save", "Save…", () => null)],
  ["askModel", pressable("ask", "Ask", () => "Sends the connected text to your model provider.")],
  ["fetch", Fetch],
];
