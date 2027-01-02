// Markdown as React elements. Nothing here ever becomes HTML text, so a document can't bring a
// script, a style or an image from the web with it.
import { createElement, type ReactNode } from "react";

// Every run here is bounded or stops at its own opening mark, so no document can make it crawl.
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\s][^*\n]*\*|\b_[^_\n]+_\b|\[[^[\]\n]{0,500}\]\([^()\s]{1,500}\))/;

const inline = (text: string): ReactNode[] =>
  text.split(INLINE).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part[0] === "`") return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") || part.startsWith("__")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part[0] !== "[") return <em key={i}>{part.slice(1, -1)}</em>;
    // An app can't open a web page by itself, so a link shows where it leads.
    const [, name, to] = /^\[(.*)\]\((.*)\)$/.exec(part)!;
    return <span key={i}>{name} <span className="muted">({to})</span></span>;
  });

const ITEM = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

// shortcut: lists are one level deep and there are no footnotes, nest them when someone's document needs it.
export const Markdown = ({ text, empty }: { text: string; empty: string }) => {
  if (!text.trim()) return <p className="empty muted">{empty}</p>;
  const lines = text.split(/\r?\n/);
  const out: ReactNode[] = [];
  let i = 0;
  const gather = (fits: (line: string) => boolean) => {
    const from = i;
    while (i < lines.length && fits(lines[i]!)) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const key = i;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = ITEM.exec(line);
    if (!line.trim()) i++;
    else if (/^\s*```/.test(line)) {
      i++;
      const code = gather((l) => !/^\s*```/.test(l));
      i++; // the closing fence, or past the end if it never closed
      out.push(<pre key={key} className="text-code">{code.join("\n")}</pre>);
    } else if (heading) {
      i++;
      // The panel's own title is an h2, so a document's headings start below it.
      out.push(createElement(`h${Math.min(6, heading[1]!.length + 2)}`, { key, className: `md-${heading[1]!.length}` }, inline(heading[2]!)));
    } else if (RULE.test(line)) {
      i++;
      out.push(<hr key={key} />);
    } else if (/^\s*>/.test(line)) {
      out.push(<blockquote key={key}>{inline(gather((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, "")).join("\n"))}</blockquote>);
    } else if (item) {
      const numbered = item[1] !== undefined;
      const items = gather((l) => { const m = ITEM.exec(l); return !!m && (m[1] !== undefined) === numbered; }).map((l) => ITEM.exec(l)![2]!);
      out.push(createElement(numbered ? "ol" : "ul", { key, ...(numbered ? { start: Number(item[1]) } : {}) }, items.map((t, n) => <li key={n}>{inline(t)}</li>)));
    } else if (line.includes("|") && /^[\s|:-]*$/.test(lines[i + 1] ?? "") && ["-", "|"].every((c) => lines[i + 1]?.includes(c))) {
      const [head, , ...rows] = gather((l) => l.includes("|"));
      out.push(
        <div key={key} className="data-scroll"><table className="dtable plain-table">
          <thead><tr>{cells(head!).map((c, n) => <th key={n} scope="col">{inline(c)}</th>)}</tr></thead>
          <tbody>{rows.map((r, n) => <tr key={n}>{cells(r).map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody>
        </table></div>,
      );
    } else {
      i++;
      const more = gather((l) => !!l.trim() && !/^(#{1,6}\s|\s*>|\s*```)/.test(l) && !ITEM.test(l) && !RULE.test(l));
      out.push(<p key={key}>{inline([line, ...more].join("\n"))}</p>);
    }
  }
  return <div className="markdown">{out}</div>;
};
