import { useState } from "react";
import type { Source } from "../builtins";
import { collectionOf, ErrorLine, Panel, useRecords, type BlockProps } from "./shared";

export type Style = "apa" | "mla" | "chicago";
const STYLES: Style[] = ["apa", "mla", "chicago"];

// Authors are kept as the person typed them ("Smith, J."), so styles differ only in joining and order.
export const formatReference = (s: Source, style: Style) => {
  const year = s.date?.slice(0, 4);
  const a = s.authors;
  if (style === "apa") {
    const who = a.length > 1 ? `${a.slice(0, -1).join(", ")}, & ${a.at(-1)}` : a[0];
    return who ? `${who} (${year ?? "n.d."}). ${s.title}.` : `${s.title}. (${year ?? "n.d."}).`;
  }
  const who = a.length > 1 ? `${a.slice(0, -1).join(", ")}, and ${a.at(-1)}` : a[0];
  const parts = style === "mla" ? [who, s.title, year] : [who, year, s.title];
  return parts.filter(Boolean).map((p) => p!.replace(/\.+$/, "")).join(". ") + ".";
};

export const Citations = ({ title, config, host }: BlockProps) => {
  const collectionId = collectionOf(config);
  const { records, error, setError } = useRecords<Source>(host, collectionId);
  const [style, setStyle] = useState<Style>(STYLES.includes(config.style as Style) ? (config.style as Style) : "apa");
  const [copied, setCopied] = useState(false);
  const refs = (records ?? []).map((r) => formatReference(r.values, style)).sort((x, y) => x.localeCompare(y));

  const copy = async () => {
    await navigator.clipboard.writeText(refs.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Panel
      title={title}
      actions={
        <>
          <select aria-label="Citation style" value={style} onChange={(e) => setStyle(e.target.value as Style)}>
            {STYLES.map((s) => <option key={s} value={s}>{s.toUpperCase()}</option>)}
          </select>
          <button onClick={copy} disabled={!refs.length}>{copied ? "Copied" : "Copy all"}</button>
        </>
      }
    >
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {records === null ? (
        <p className="muted">Loading…</p>
      ) : refs.length === 0 ? (
        <p className="empty muted">Import sources and their references appear here.</p>
      ) : (
        <ol className="refs">{refs.map((r, i) => <li key={i}>{r}</li>)}</ol>
      )}
    </Panel>
  );
};
