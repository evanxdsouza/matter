// What a new download opens to: sign up, then one look at how apps are made. Picking the first
// app is the library's job, and the tour takes over inside it.
import { useEffect, useRef, useState } from "react";
import type { Template } from "./apps";
import { Cover, tint } from "./bricks";

export type Profile = { name: string; email: string };

const KINDS = [
  ["--blue", "Data", "holds your records"],
  ["--sky", "Input", "takes what you type and pick"],
  ["--green", "View", "shows things on screen"],
  ["--yellow", "Logic", "filters, counts and adds up"],
  ["--red", "Action", "changes or saves records"],
] as const;

export const Welcome = ({ example, onDone }: { example?: Template; onDone: (p: Profile) => void }) => {
  const [profile, setProfile] = useState<Profile>({ name: "", email: "" });
  const [signedUp, setSignedUp] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (signedUp) heading.current?.focus();
  }, [signedUp]);

  return (
    <main className="welcome">
      <section className="welcome-side" data-tauri-drag-region>
        <p className="brand">matter.</p>
        {signedUp ? (
          <div className="welcome-step">
            <h1 ref={heading} tabIndex={-1}>Everything is a block</h1>
            <p className="lede">An app is a few blocks on a baseplate. You say what you need, and Matter puts them together for you.</p>
            <ul className="kinds">
              {KINDS.map(([c, name, does]) => (
                <li key={name}><span className="brick" style={tint(`var(${c})`)} aria-hidden /><span><strong>{name}</strong> {does}</span></li>
              ))}
            </ul>
            <p className="muted">When blocks need your records or files, Matter asks you first.</p>
            <button className="primary" onClick={() => onDone(profile)}>Build my first app</button>
          </div>
        ) : (
          <form
            className="welcome-step"
            onSubmit={(e) => {
              e.preventDefault();
              setProfile({ name: profile.name.trim(), email: profile.email.trim() });
              setSignedUp(true);
            }}
          >
            <h1>Build the app you wish existed</h1>
            <p className="lede">Sign up, and you'll have your first one running in a few minutes.</p>
            <label>
              Name
              <input autoComplete="name" required pattern=".*\S.*" title="Your name" maxLength={80} autoFocus value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
            </label>
            <label>
              Email
              <input type="email" autoComplete="email" required maxLength={254} value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
            </label>
            <button className="primary">Sign up</button>
            <p className="muted small">Your details are saved on this Mac and aren't sent anywhere.</p>
          </form>
        )}
      </section>
      <div className="welcome-plate" data-tauri-drag-region><Cover key={String(signedUp)} graph={example?.graph} named={signedUp} /></div>
    </main>
  );
};
