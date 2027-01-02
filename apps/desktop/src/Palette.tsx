// ⌘K: everything there is to do from here, by typing a few letters of it. What's offered comes from
// whichever screen is open, so nothing is listed that wouldn't work.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { packageRef, type Manifest } from "@matter/protocol";
import { Markdown } from "./blocks/Markdown";
import { Brick } from "./bricks";
import { takesAndGives } from "./catalog";
import { errorText } from "./host";
import { Icon } from "./icons";

export type Command = {
  label: string;
  group: string;
  /** Other words someone might type for it. */
  words?: string;
  /** Kept out of the way until something is typed: there can be a great many of these. */
  quiet?: boolean;
} & ({ run: () => unknown } | { about: Manifest });

const SHOWN = 40;

/** What was typed, best first: the start of a name, then the start of a word in it, then anywhere. */
export const narrow = (all: Command[], query: string): Command[] => {
  const typed = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return all.filter((c) => !c.quiet);
  const rank = (c: Command) => {
    const label = c.label.toLowerCase();
    if (!typed.every((w) => `${label} ${c.group} ${c.words ?? ""}`.toLowerCase().includes(w))) return 0;
    if (label.startsWith(typed.join(" "))) return 3;
    return typed.every((w) => label.split(/\s+/).some((part) => part.startsWith(w))) ? 2 : 1;
  };
  return all.map((c) => [rank(c), c] as const).filter(([r]) => r).sort(([a], [b]) => b - a).slice(0, SHOWN).map(([, c]) => c);
};

export const Palette = ({ className, load }: { className?: string; load: () => Promise<Command[]> }) => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const keys = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      // Another box is waiting for an answer; this one doesn't go on top of it.
      if (!document.querySelector("dialog[open]")) setOpen(true);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)} aria-keyshortcuts="Meta+K"><Icon name="search" />Find <kbd>⌘K</kbd></button>
      {open && <Box load={load} onClose={() => setOpen(false)} />}
    </>
  );
};

const Box = ({ load, onClose }: { load: () => Promise<Command[]>; onClose: () => void }) => {
  const box = useRef<HTMLDialogElement>(null);
  const [all, setAll] = useState<Command[] | null>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [about, setAbout] = useState<Manifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    box.current?.showModal();
    load().then(setAll, (e) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- what there is to do is read once, as it opens
  }, []);
  const found = narrow(all ?? [], query);
  const on = Math.min(at, found.length - 1);
  useEffect(() => void document.getElementById(`do-${on}`)?.scrollIntoView({ block: "nearest" }), [on]);

  const choose = (c: Command | undefined) => {
    if (!c) return;
    if ("about" in c) return setAbout(c.about);
    box.current?.close(); // first, so the focus goes back before the command moves it
    c.run();
  };
  const keys = (e: KeyboardEvent) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (by && found.length) {
      e.preventDefault();
      setAt((on + by + found.length) % found.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      choose(found[on]);
    }
  };
  return (
    <dialog ref={box} className="command-box" aria-label="Find something to do" onClose={onClose} onClick={(e) => e.target === box.current && box.current.close()}>
      {about ? (
        <article className="command-about">
          <button className="back" autoFocus onClick={() => setAbout(null)}><Icon name="back" />Back</button>
          <h2><Brick of={about} /> {about.title}</h2>
          <p>{about.description}</p>
          <p className="muted small">{takesAndGives(about)}</p>
          {about.documentation && <Markdown text={about.documentation} empty="" />}
          <p className="muted small">{packageRef(about)}</p>
        </article>
      ) : (
        <>
          <input type="text" role="combobox" aria-expanded aria-controls="command-list" aria-activedescendant={found.length ? `do-${on}` : undefined} aria-label="What do you want to do?" placeholder="What do you want to do?" autoFocus autoComplete="off" spellCheck={false} value={query} onChange={(e) => (setQuery(e.target.value), setAt(0))} onKeyDown={keys} />
          {error && <p className="error" role="alert">{error}</p>}
          <ul id="command-list" role="listbox" aria-label="Things to do">
            {found.map((c, i) => (
              <li key={`${c.group}:${c.label}:${i}`} id={`do-${i}`} role="option" aria-selected={i === on} onPointerMove={() => setAt(i)} onClick={() => choose(c)}>
                <span>{c.label}</span><span className="muted small">{c.group}</span>
              </li>
            ))}
          </ul>
          {all && !found.length && <p className="muted small" role="status">Nothing here is called that.</p>}
        </>
      )}
    </dialog>
  );
};
