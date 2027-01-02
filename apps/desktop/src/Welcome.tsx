// What a new download opens to: start, or connect your own AI key first, then one look at how apps are made.
// There's no account. Picking the first app is the library's job, and the tour takes over inside it.
import { useEffect, useRef, useState } from "react";
import type { Template } from "./apps";
import { Cover, tint } from "./bricks";
import { Connect, useModel } from "./Model";

export type Profile = { name: string };

const KINDS = [
  ["--blue", "Data", "holds your records"],
  ["--sky", "Input", "takes what you type and pick"],
  ["--green", "View", "shows things on screen"],
  ["--yellow", "Logic", "filters, counts and adds up"],
  ["--red", "Action", "changes or saves records"],
] as const;

export const Welcome = ({ example, onDone }: { example?: Template; onDone: () => void }) => {
  const [ready, setReady] = useState(false);
  const model = useModel();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready]);

  return (
    <main className="welcome">
      <section className="welcome-side" data-tauri-drag-region>
        <p className="brand">matter.</p>
        {ready ? (
          <div className="welcome-step">
            <h1 ref={heading} tabIndex={-1}>Everything is a block</h1>
            <p className="lede">An app is a few blocks on a baseplate. You pick them, Matter joins up the ones that fit, and you can change any of it later.</p>
            <ul className="kinds">
              {KINDS.map(([c, name, does]) => (
                <li key={name}><span className="brick" style={tint(`var(${c})`)} aria-hidden /><span><strong>{name}</strong> {does}</span></li>
              ))}
            </ul>
            <p className="muted">When blocks need your records or files, Matter asks you first.</p>
            <button className="primary" onClick={() => onDone()}>Build my first app</button>
          </div>
        ) : (
          <div className="welcome-step">
            <h1>Build the app you wish existed</h1>
            <p className="lede">Put a few blocks together and it runs on your Mac. No account, no sign-up.</p>
            <button className="primary" onClick={() => setReady(true)}>Start building</button>
            <details className="welcome-key">
              <summary>Connect an AI key first (optional)</summary>
              {model.error && <p className="error" role="alert">{model.error}</p>}
              {model.status && <Connect key={String(model.status.connected)} status={model.status} onDone={(s) => (s.connected ? setReady(true) : model.set(s))} />}
            </details>
            <p className="muted small">Most blocks never ask a model anything. The ones that do say so, and you can add a key later.</p>
          </div>
        )}
      </section>
      <div className="welcome-plate" data-tauri-drag-region><Cover key={String(ready)} graph={example?.graph} named={ready} /></div>
    </main>
  );
};
