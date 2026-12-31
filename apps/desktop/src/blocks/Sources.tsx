import { useState } from "react";
import { errorText } from "../host";
import type { FileRef, Selection, Source } from "../builtins";
import { collectionOf, ErrorLine, Panel, useShownRecords, useWrite, type BlockProps, type ShownRecord } from "./shared";

export const Sources = ({ instanceId, title, config, session, host }: BlockProps) => {
  const collectionId = collectionOf(config);
  const { records, error, setError, reload } = useShownRecords<Source>(session, instanceId);
  const write = useWrite(reload, setError);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [refused, setRefused] = useState<{ name: string; reason: string }[]>([]);

  const select = (r: ShownRecord<Source>) => {
    setSelectedId(r.id);
    void session.dispatch(instanceId, "selected", { collectionId, recordIds: [r.id] } satisfies Selection);
    if (r.values.assetId) {
      void session.dispatch(instanceId, "file", { assetId: r.values.assetId, mime: "application/pdf", name: r.values.title } satisfies FileRef);
    }
  };

  const importPdfs = async () => {
    setImporting(true);
    try {
      const report = await host.importSources<Source>(collectionId);
      setRefused(report.rejected);
      await reload();
      const first = report.records[0];
      if (first) select(first);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setImporting(false);
    }
  };

  const selected = records?.find((r) => r.id === selectedId);

  return (
    <Panel
      title={title}
      actions={
        <button onClick={importPdfs} disabled={importing}>
          {importing ? "Importing…" : "Import PDFs"}
        </button>
      }
    >
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      {refused.length > 0 && (
        <div className="notice" role="status">
          <p>Some files weren't imported:</p>
          <ul>
            {refused.map((r) => (
              <li key={r.name}>
                {r.name}: {r.reason}
              </li>
            ))}
          </ul>
          <button className="link" onClick={() => setRefused([])}>OK</button>
        </div>
      )}
      {records === null ? (
        <p className="muted">Loading…</p>
      ) : records.length === 0 ? (
        <div className="empty">
          <p>No sources yet.</p>
          <p className="muted">Import PDFs to read them and take linked notes. Matter keeps its own copy; your files aren't changed.</p>
        </div>
      ) : (
        <ul className="list" role="listbox" aria-label="Sources">
          {records.map((r) => (
            <li key={r.id}>
              <button
                role="option"
                aria-selected={r.id === selectedId}
                className={r.id === selectedId ? "row selected" : "row"}
                onClick={() => select(r)}
              >
                <span className="row-title">{r.values.title}</span>
                <span className="muted small">{r.values.authors.length ? r.values.authors.join(", ") : "No authors yet"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && <SourceDetails key={`${selected.id}:${selected.version}`} record={selected} onSave={(v) => write(() => host.update(collectionId, selected, v))} />}
    </Panel>
  );
};

const SourceDetails = ({ record, onSave }: { record: ShownRecord<Source>; onSave: (v: Source) => void }) => {
  const [draft, setDraft] = useState({
    title: record.values.title,
    authors: record.values.authors.join("; "),
    date: record.values.date ?? "",
  });
  const dirty =
    draft.title !== record.values.title || draft.authors !== record.values.authors.join("; ") || draft.date !== (record.values.date ?? "");

  return (
    <form
      className="details"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          ...record.values,
          title: draft.title.trim(),
          authors: draft.authors.split(";").map((a) => a.trim()).filter(Boolean),
          date: draft.date.trim() || null,
        });
      }}
    >
      <label>
        Title
        <input value={draft.title} required onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label>
        Authors <span className="muted small">(separate with ;)</span>
        <input value={draft.authors} onChange={(e) => setDraft({ ...draft, authors: e.target.value })} />
      </label>
      <label>
        Year or date
        <input value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
      </label>
      <button type="submit" disabled={!dirty || !draft.title.trim()}>Save details</button>
    </form>
  );
};
