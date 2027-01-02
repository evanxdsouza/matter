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

const WHOSE = { key: "your key", computer: "this Mac's Anthropic sign-in", open: "no key" } as const;

export const Connect = ({ status, needs, onDone, onCancel }: { status: ModelStatus; needs?: string; onDone: (s: ModelStatus) => void; onCancel?: () => void }) => {
  // What's saved, which a test may have moved on from `status`.
  const [now, setNow] = useState(status);
  const [provider, setProvider] = useState(status.provider);
  const [model, setModel] = useState(status.model);
  const [endpoint, setEndpoint] = useState(status.endpoint ?? "");
  const [key, setKey] = useState("");
  const [borrow, setBorrow] = useState(status.source === "computer");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const theirs = provider === "compatible";
  const borrowing = !theirs && borrow;
  const same = now.connected && provider === now.provider && (theirs ? endpoint.trim() === now.endpoint : borrow === (now.source === "computer"));
  // The key already kept only works where it was given for.
  const kept = same && !borrowing;
  const changed = !same || model !== now.model || !!key.trim();
  const ready = theirs ? !!endpoint.trim() && !!model.trim() : borrowing || kept || !!key.trim();

  const act = async (what: "save" | "test", job: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(stop.current?.signal.aborted ? "Stopped. The provider may still count it as used." : errorText(e));
    } finally {
      stop.current = null;
      setBusy(null);
    }
  };
  const save = async () => {
    const next = changed ? await modelHost.connect({ provider, model, ...(theirs ? { endpoint } : { borrow }), ...(key.trim() && !borrowing ? { key } : {}) }) : now;
    setKey("");
    setNow(next);
    return next;
  };
  const test = () =>
    act("test", async () => {
      await save();
      // Until it answers, a test that worked before says nothing about now.
      setNow((n) => ({ ...n, tested: false }));
      stop.current = new AbortController();
      setNow(await modelHost.test(stop.current.signal));
    });
  return (
    <form className="connect" onSubmit={(e) => (e.preventDefault(), void act("save", async () => onDone(await save())))}>
      {now.connected && (
        <p className={`standing${now.tested && !changed ? " ok" : ""}`} role="status">
          {busy === "test" ? `Asking ${now.model}…` : changed ? "These changes aren't saved yet." : now.tested ? `It works. ${now.model} answered, using ${WHOSE[now.source!]}.` : `Saved, not tested. Using ${now.model} with ${WHOSE[now.source!]}.`}
        </p>
      )}
      <label>
        Provider
        <select value={provider} onChange={(e) => {
          const next = e.target.value === "compatible" ? "compatible" : "anthropic";
          setProvider(next);
          if (next === "compatible") setEndpoint((e) => e || OPENAI);
          setModel(next === now.provider ? now.model : next === "anthropic" ? now.models[0] ?? "" : "");
        }}>
          <option value="anthropic">Anthropic</option>
          <option value="compatible">OpenAI, or a server that works like it</option>
        </select>
      </label>
      {theirs && <label>Address<input type="url" required placeholder={OPENAI} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} /></label>}
      <label>
        Model
        {theirs ? <input required placeholder="The name that server uses" value={model} onChange={(e) => setModel(e.target.value)} />
          : <select value={model} onChange={(e) => setModel(e.target.value)}>{now.models.map((m) => <option key={m}>{m}</option>)}</select>}
      </label>
      {!theirs && (now.found || borrow) && (
        <label>
          Whose key
          <select value={borrow ? "computer" : "key"} onChange={(e) => setBorrow(e.target.value === "computer")}>
            <option value="key">One I give Matter</option>
            <option value="computer">The Anthropic sign-in already on this Mac</option>
          </select>
        </label>
      )}
      {!borrowing && <label>API key<input type="password" autoComplete="off" autoFocus={!now.connected} placeholder={kept && now.source === "key" ? "Keep the one you have" : ""} value={key} onChange={(e) => setKey(e.target.value)} /></label>}
      <p className="muted small">
        {borrowing ? "Developer tools on this Mac left a key or sign-in for Anthropic. Matter uses it only if you choose it here, and never copies it."
          : <>Kept in your macOS Keychain and sent only to {theirs ? "that address, which Matter asks you to confirm. A model on this Mac may not need one" : "Anthropic"}.</>}
        {theirs && needs && ` ${needs}`}
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={!!busy || !ready}>{!changed ? "Done" : now.connected ? "Save" : "Connect"}</button>
        {busy === "test" ? <button type="button" onClick={() => stop.current?.abort()}>Stop</button>
          : <button type="button" disabled={!!busy || !ready} onClick={() => void test()}>{changed ? "Save and test" : "Test connection"}</button>}
        {onCancel && <button type="button" onClick={() => (now === status ? onCancel() : onDone(now))}>{now === status ? "Cancel" : "Close"}</button>}
      </div>
      <p className="muted small">A test sends one short question, which your provider may charge for. Nothing else is sent until you use a block that asks a model.</p>
      {now.connected && <button type="button" className="link danger" disabled={!!busy} onClick={() => void act("save", async () => (await modelHost.forget(), onDone(await modelHost.status())))}>Forget every key</button>}
    </form>
  );
};

export const ModelBox = ({ onClose }: { onClose: () => void }) => {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => box.current?.showModal(), []);
  const close = () => box.current?.close();
  return <dialog ref={box} className="model-box" aria-labelledby="model-box" onClose={onClose}><h2 id="model-box">Your AI key</h2><Settings onClose={close} /></dialog>;
};

/** The way to the key from anywhere, once the first screen is gone. */
export const ModelButton = ({ className }: { className?: string }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}><Icon name="key" />AI key</button>
      {open && <ModelBox onClose={() => setOpen(false)} />}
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
