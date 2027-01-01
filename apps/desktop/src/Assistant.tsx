import { useEffect, useRef, useState } from "react";
import { describeGrant, type Revision } from "@matter/runtime";
import { describeOp, runTurn, warnings, type CollectionShape, type Pending, type Turn } from "./agent";
import { approve } from "./draft";
import { assistant, dataHost, errorText, revisionStore, schemaHost } from "./host";
import { packages } from "./builtins";
import { Icon } from "./icons";

type Line = { who: "you" | "assistant" | "note"; text: string };

export const Assistant = ({ head, onSaved, onClose }: { head: Revision; onSaved: (r: Revision) => void; onClose: () => void }) => {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Off until the person turns it on, and only for this conversation.
  const [shareStructure, setShareStructure] = useState(false);
  const history = useRef<Turn[]>([]);
  const log = useRef<HTMLOListElement>(null);

  useEffect(() => {
    assistant.status().then(setConnected, () => setConnected(false));
  }, []);
  // Braces matter: newer engines return a Promise from scrollIntoView, which React would call as cleanup.
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: "end" });
  }, [lines, pending]);

  // The model hears the outcome on its next turn, so it never assumes an unapproved change landed.
  const tellModel = (note: string) => {
    history.current.push({ role: "user", content: [{ type: "text", text: `[Matter] ${note}` }] });
    setLines((l) => [...l, { who: "note", text: note }]);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft("");
    setError(null);
    setLines((l) => [...l, { who: "you", text }]);
    setBusy(true);
    const before = history.current.length;
    try {
      const out = await runTurn(history.current, text, assistant.step, {
        store: revisionStore,
        packages,
        appId: head.appId,
        onPending: setPending,
        collections: shareStructure ? () => collectionShapes(head.appId) : undefined,
      });
      setLines((l) => [...l, ...out.said.map((t) => ({ who: "assistant" as const, text: t }))]);
    } catch (e) {
      history.current.length = before; // drop the half turn so the next request is well formed
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (yes: boolean) => {
    if (!pending) return;
    if (!yes) {
      setPending(null);
      return tellModel("The person declined that proposal. Nothing changed.");
    }
    setBusy(true);
    try {
      const done = await approve(revisionStore, packages, pending.proposal, pending.preview);
      if (!done.ok) return setError(done.error);
      setPending(null);
      tellModel(`The person approved it; it is now revision ${done.revision.graph.revision}.`);
      onSaved(done.revision);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="assistant" aria-label="Assistant">
      <div className="panel-head">
        <h2>Assistant</h2>
        <button className="icon-button" onClick={onClose} aria-label="Close assistant"><Icon name="close" /></button>
      </div>
      {connected === null ? (
        <p className="muted pad">Checking…</p>
      ) : !connected ? (
        <Connect onDone={() => setConnected(true)} />
      ) : (
        <>
          <ol className="chat" ref={log}>
            {lines.length === 0 && (
              <li className="muted small">
                Ask for a change to this app, like "move that block to the right column" or "add a block for to-dos". The assistant sees your layout, not
                the records in your blocks, and nothing changes until you approve.
              </li>
            )}
            {lines.map((l, i) => (
              <li key={i} className={`msg ${l.who}`}>{l.text}</li>
            ))}
            {busy && <li className="msg assistant muted">Thinking…</li>}
            {pending && (
              <li className="review">
                <strong>Proposed change</strong>
                <p>{pending.proposal.reason.replace(/^assistant: /, "")}</p>
                <ul>{pending.proposal.ops.map((op, i) => <li key={i}>{describeOp(op)}</li>)}</ul>
                {pending.preview.newAccess.length > 0 && (
                  <>
                    <p className="small">Needs new access. Matter will ask you to allow it:</p>
                    <ul className="small">{pending.preview.newAccess.map((g) => <li key={g}>{describeGrant(head.appId, g) ?? g}</li>)}</ul>
                  </>
                )}
                {warnings(pending.preview).map((w, i) => <p key={i} className="small muted">{w}</p>)}
                <div className="review-actions">
                  <button className="primary" onClick={() => decide(true)} disabled={busy}>Approve</button>
                  <button onClick={() => decide(false)} disabled={busy}>Decline</button>
                </div>
              </li>
            )}
          </ol>
          {error && <p className="error pad" role="alert">{error}</p>}
          <label className="small share">
            <input type="checkbox" checked={shareStructure} onChange={(e) => setShareStructure(e.target.checked)} /> Let the assistant see this app's
            collection names and fields (never the records)
          </label>
          <form
            className="ask"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              rows={2}
              value={draft}
              placeholder="Ask for a layout change…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button className="primary" disabled={busy || !draft.trim()}>Send</button>
          </form>
        </>
      )}
    </aside>
  );
};

const collectionShapes = async (appId: string): Promise<CollectionShape[]> => {
  const [collections, schemas] = await Promise.all([dataHost(appId).collections(), schemaHost.list()]);
  return collections.map((c) => ({ id: c.id, schema: c.schema, fields: Object.keys(schemas.find((s) => s.ref === c.schema)?.doc.definition.properties ?? {}) }));
};

const Connect = ({ onDone }: { onDone: () => void }) => {
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="connect pad"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await assistant.connect(key);
          setKey("");
          onDone();
        } catch (err) {
          setError(errorText(err));
        }
      }}
    >
      <p>The assistant uses Claude. Add an Anthropic API key from your Claude Console account.</p>
      <label>
        API key
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
      </label>
      <p className="muted small">Kept in your macOS Keychain and sent only to Anthropic. The assistant sees your layout, never the records in your blocks.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={!key.trim()}>Connect</button>
    </form>
  );
};
