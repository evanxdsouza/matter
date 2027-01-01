// Declarative views: a fixed set of renderers the app ships, configured by a package's manifest.
// A package can choose a view and its fields, never supply code (ADR 004).
import { useState } from "react";
import { cellText, fieldLabel } from "../data/fields";
import { ErrorLine, Panel, useShownRecords, type BlockProps } from "./shared";

const cell = (v: unknown) => (Array.isArray(v) ? v.join("; ") : v == null ? "" : String(v));

const Table = ({ instanceId, title, session, fields }: BlockProps & { fields: string[] }) => {
  const { records, error, setError } = useShownRecords<Record<string, unknown>>(session, instanceId);
  const [sort, setSort] = useState(fields[0] ?? "");
  const rows = [...(records ?? [])].sort((a, b) => cell(a.values[sort]).localeCompare(cell(b.values[sort])));
  return (
    <Panel title={title}>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {records === null ? (
        <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="empty muted">Nothing here yet.</p>
      ) : (
        <table className="dtable">
          <thead>
            <tr>
              {fields.map((f) => (
                <th key={f} aria-sort={f === sort ? "ascending" : "none"}>
                  <button className="link" onClick={() => setSort(f)}>{fieldLabel(f)}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>{fields.map((f) => <td key={f}>{Array.isArray(r.values[f]) ? cell(r.values[f]) : cellText(r.values[f])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
};

// "table:title,authors,date" → a table of those fields. Unknown views render nothing and say so.
export const declarativeView = (view: string) => {
  const [kind, spec = ""] = view.split(":", 2);
  const fields = spec.split(",").map((f) => f.trim()).filter((f) => /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(f)).slice(0, 12);
  if (kind === "table" && fields.length) return (props: BlockProps) => <Table {...props} fields={fields} />;
  return undefined;
};
