// Rows of plain data as a table. Matter's own lists have a table that can edit; this one only shows.
import { useState } from "react";
import { asText } from "@matter/runtime";

const STEP = 100;
const MAX_COLUMNS = 40;
const isRow = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every column any row has, in the order they first turn up. */
export const columnsOf = (rows: unknown[]) => [...new Set(rows.flatMap((r) => (isRow(r) ? Object.keys(r) : ["value"])))];

export const DataTable = ({ rows, columns, empty }: { rows: unknown; columns?: string[]; empty: string }) => {
  const [shown, setShown] = useState(STEP);
  if (rows !== null && !Array.isArray(rows)) return <p className="error" role="alert">What's connected here isn't a list of rows.</p>;
  if (!rows?.length) return empty ? <p className="empty muted">{empty}</p> : null;
  const all = columns?.length ? columns : columnsOf(rows);
  const cols = all.slice(0, MAX_COLUMNS);
  const first = rows.find(isRow);
  const numeric = (c: string) => typeof first?.[c] === "number";
  return (
    <div className="data-scroll">
      <table className="dtable plain-table">
        <thead><tr>{cols.map((c) => <th key={c} scope="col" className={numeric(c) ? "num" : undefined}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.slice(0, shown).map((r, i) => (
            <tr key={i}>{cols.map((c) => { const v = isRow(r) ? (Object.hasOwn(r, c) ? r[c] : "") : r; return <td key={c} className={typeof v === "number" ? "num" : undefined}>{asText(v)}</td>; })}</tr>
          ))}
        </tbody>
      </table>
      {all.length > cols.length && <p className="muted small">The first {cols.length} of {all.length} columns.</p>}
      {rows.length > shown && <p className="row small"><span className="muted">{shown} of {rows.length} rows</span><button onClick={() => setShown(shown + STEP)}>Show more</button></p>}
    </div>
  );
};
