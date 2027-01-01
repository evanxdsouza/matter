import { useEffect, useState } from "react";
import type { Note, Passage, Selection } from "../builtins";
import { collectionOf, ErrorLine, Panel, useInput, useShownRecords, useWrite, type BlockProps } from "./shared";

export const Notes = ({ instanceId, title, config, session, host, manifest }: BlockProps) => {
  const collectionId = collectionOf(config);
  const { records, error, setError, reload } = useShownRecords<Note>(session, instanceId);
  // 1.2.0 asks the host for the selected source's notes, newest first; older versions load all.
  const bySource = manifest?.entry.type === "builtin" && manifest.entry.handler === "notesBySource";
  const write = useWrite(reload, setError);
  const source = useInput<Selection>(session, instanceId, "source");
  const passage = useInput<Passage>(session, instanceId, "passage");
  const [draft, setDraft] = useState("");
  const [quote, setQuote] = useState<string | null>(null);

  const sourceId = source?.recordIds[0] ?? null;
  useEffect(() => setQuote(null), [sourceId]);
  useEffect(() => {
    if (passage?.text) setQuote(passage.text);
  }, [passage]);

  const save = async () => {
    const content = draft.trim();
    if (!content) return;
    const page = sourceId && passage ? passage.page : null;
    await write(() => host.create<Note>(collectionId, "matter.note@1", { content, sourceId, page, quote: sourceId ? quote : null }));
    setDraft("");
    setQuote(null);
  };

  const shown = bySource ? records ?? undefined : records?.filter((n) => !sourceId || n.values.sourceId === sourceId).reverse();

  return (
    <Panel title={title}>
      <ErrorLine error={error} onDismiss={() => setError(null)} />
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {sourceId && quote && (
          <blockquote>
            <span className="muted small">p. {passage?.page}</span> {quote}
            <button type="button" className="link" onClick={() => setQuote(null)} aria-label="Remove quote">Remove</button>
          </blockquote>
        )}
        <textarea
          aria-label="New note"
          placeholder={sourceId ? `Note on page ${passage?.page ?? 1}…` : "Write a note…"}
          value={draft}
          rows={3}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save();
          }}
        />
        <button className="primary" type="submit" disabled={!draft.trim()}>Add note</button>
      </form>
      {shown === undefined ? (
        <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="empty muted">{sourceId ? "No notes on this source yet." : "No notes yet."}</p>
      ) : (
        <ul className="notes">
          {shown.map((n) => (
            <li key={n.id}>
              {n.values.quote && <blockquote>{n.values.quote}</blockquote>}
              <p>{n.values.content}</p>
              <footer className="muted small">
                {n.values.page ? `p. ${n.values.page}` : ""}
                <button className="link" onClick={() => write(() => host.remove(collectionId, n))}>Delete</button>
              </footer>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};
