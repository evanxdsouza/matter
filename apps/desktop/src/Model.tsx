// Which model Matter asks, and with whose key. Shared by everything that uses one.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, modelHost, type ModelStatus } from "./host";
import { Icon } from "./icons";

const OPENAI = "https://api.openai.com/v1";

export const useModel = () => {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    modelHost.status().then(setStatus, (e) => setError(errorText(e)));
  }, []);
  return { status, error, set: useCallback((s: ModelStatus) => setStatus(s), []) };
};

export const Connect = ({ status, needs, onDone, onCancel }: { status: ModelStatus; needs?: string; onDone: (s: ModelStatus) => void; onCancel?: () => void }) => {
  const [provider, setProvider] = useState(status.provider);
  const [model, setModel] = useState(status.model);
  const [endpoint, setEndpoint] = useState(status.endpoint ?? "");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const theirs = provider === "compatible";
  // The key already kept only works where it was given for.
  const kept = status.connected && provider === status.provider && (!theirs || endpoint.trim() === status.endpoint);

  const act = async (job: () => Promise<ModelStatus>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await job();
      setKey("");
      onDone(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="connect"
      onSubmit={(e) => {
        e.preventDefault();
        void act(() => modelHost.connect({ provider, model, ...(theirs ? { endpoint } : {}), ...(key.trim() ? { key } : {}) }));
      }}
    >
      <label>
        Provider
        <select value={provider} onChange={(e) => {
          const next = e.target.value === "compatible" ? "compatible" : "anthropic";
          setProvider(next);
          if (next === "compatible") setEndpoint((e) => e || OPENAI);
          setModel(next === status.provider ? status.model : next === "anthropic" ? status.models[0] ?? "" : "");
        }}>
          <option value="anthropic">Anthropic</option>
          <option value="compatible">OpenAI, or a server that works like it</option>
        </select>
      </label>
      {theirs && <label>Address<input type="url" required placeholder={OPENAI} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} /></label>}
      <label>
        Model
        {theirs ? <input required placeholder="The name that server uses" value={model} onChange={(e) => setModel(e.target.value)} />
          : <select value={model} onChange={(e) => setModel(e.target.value)}>{status.models.map((m) => <option key={m}>{m}</option>)}</select>}
      </label>
      <label>API key<input type="password" autoComplete="off" autoFocus placeholder={kept ? "Keep the one you have" : ""} value={key} onChange={(e) => setKey(e.target.value)} /></label>
      <p className="muted small">
        Kept in your macOS Keychain and sent only to {theirs ? "that address, which Matter asks you to confirm. A model on this Mac may not need one" : "Anthropic"}.
        {theirs && needs && ` ${needs}`}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || (!theirs && !kept && !key.trim())}>{status.connected ? "Save" : "Connect"}</button>
        {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
        {status.connected && <button type="button" className="link danger" disabled={busy} onClick={() => void act(async () => (await modelHost.forget(), modelHost.status()))}>Forget every key</button>}
      </div>
    </form>
  );
};

/** The way to the key from anywhere, once the first screen is gone. */
export const ModelButton = ({ className }: { className?: string }) => {
  const box = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) box.current?.showModal();
  }, [open]);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}><Icon name="key" />AI key</button>
      {open && <dialog ref={box} className="model-box" aria-labelledby="model-box" onClose={() => setOpen(false)}><h2 id="model-box">Your AI key</h2><Settings onClose={() => setOpen(false)} /></dialog>}
    </>
  );
};

const Settings = ({ onClose }: { onClose: () => void }) => {
  const { status, error, set } = useModel();
  if (error) return <><p className="error" role="alert">{error}</p><button onClick={onClose}>Close</button></>;
  if (!status) return <p className="muted">Loading…</p>;
  // Remade when the key is forgotten, so the form starts over.
  return <Connect key={String(status.connected)} status={status} onCancel={onClose} onDone={(s) => (s.connected ? onClose() : set(s))} />;
};
