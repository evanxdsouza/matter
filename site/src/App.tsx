import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { COLORS, type Color } from "./formations";
import { Stage } from "./Stage";
import { useStoryMotion } from "./motion";

type Scene = {
  id: string;
  title: string;
  body: ReactNode;
  // which side of the screen the text takes; the board takes the other (see LOOKS)
  align: "left" | "right";
  chips?: [string, Color][];
  figure?: [string, string];
};

// One scene per board picture, in FORMATIONS order after the logo and the hero.
const SCENES: Scene[] = [
  {
    id: "make",
    align: "right",
    title: "Say what you want to keep track of",
    body: (
      <>
        <p>
          Stories, expenses, assignments: name it, then list what to write down about each one. Matter makes the app,
          with the list, the form and the search already connected.
        </p>
        <p>Change it later in plain words. If you'd rather wire the blocks yourself, Compose is there for that.</p>
      </>
    ),
  },
  {
    id: "research",
    align: "left",
    chips: [["Research Workspace", "B"], ["Document workspace", "M"], ["Feed reader", "Y"], ["Text bench", "R"]],
    title: "Start from a ready-made app",
    body: (
      <>
        <p>
          Research Workspace is built for reading. Import PDFs and Matter keeps its own copy, so your originals are
          never changed. Select a passage to quote it into a note, and the note remembers the source and the page.
        </p>
        <p>
          There are three more: Document workspace reads a PDF or text file and saves your edited copy, Feed reader
          follows one site, and Text bench cleans up whatever you paste. Each is only blocks, so you can change it.
        </p>
      </>
    ),
  },
  {
    id: "apps",
    align: "right",
    chips: [["Text", "R"], ["Numbers", "Y"], ["Dates", "B"], ["Yes/no", "G"], ["Choices", "M"], ["Lists", "R"], ["Links", "Y"]],
    title: "Same blocks, different apps",
    body: (
      <>
        <p>
          Collection Query, Filter, Sort, Count, Collection Table, Record Detail, Button and a dozen more blocks work on
          any kind of data. A student planner and a CRM are the same blocks, wired differently.
        </p>
        <p>
          An app that keeps a list has a Data tab, where you say what to write down: text, numbers, dates, yes/no,
          choices, lists and links. Matter builds the forms from that, and every app keeps its own records. Some
          apps keep nothing at all.
        </p>
      </>
    ),
  },
  {
    id: "compose",
    align: "left",
    title: "Wire blocks together, or make your own",
    body: (
      <>
        <p>
          In Compose, blocks sit on one canvas. Every port shows what it carries. A connection that can't work is
          refused, and Compose tells you why.
        </p>
        <p>
          Select a few blocks to turn them into one you can use anywhere, or write one in a little JavaScript. Blocks
          with code run sealed off from your files, your data and the web.
        </p>
      </>
    ),
  },
  {
    id: "evolve",
    align: "right",
    title: "Say what it should do differently",
    body: (
      <>
        <p>
          When an app falls short, tell Matter what you need. It looks for a block that already does it, makes one if
          nothing does, and tests the change on sample data. You see what changes, what stays and what access it needs
          before you approve it.
        </p>
        <p>
          Don't like it? Turn it down, or undo just that change later. Evolve uses your own model: Anthropic, or any
          server that works like OpenAI's, including one on your Mac. It sees how the app is built, not your entries or
          files.
        </p>
      </>
    ),
  },
  {
    id: "history",
    align: "left",
    figure: ["7", "daily backups kept on disk"],
    title: "Undo one change, or go back to any version",
    body: (
      <>
        <p>
          Every saved layout is kept, and History restores any of them. A change made with Evolve can be undone on its
          own, keeping the ones after it. Your data is backed up once a day, and the last seven backups stay on disk.
        </p>
        <p>If Matter ever opens to a repair screen, pick the newest backup. The damaged copy is kept too.</p>
      </>
    ),
  },
  {
    id: "local",
    align: "right",
    chips: [["No telemetry", "G"], ["No analytics", "B"], ["No crash reporting", "R"]],
    title: "Your data stays on your Mac",
    body: (
      <>
        <p>
          Records, layouts and imported PDFs live in Matter's own folder on your computer. The app window can't reach
          the network, and there is no telemetry, analytics or crash reporting.
        </p>
        <p>
          Matter itself goes online for two things: the model you connect, when you ask it something, and a web address
          you've allowed an app to load. Export writes a plain folder with workspace.json, your PDFs and notes.md,
          readable without Matter.
        </p>
      </>
    ),
  },
];

function Mark() {
  // The app icon's block "m", in the logo's three colours.
  return (
    <svg viewBox="0 0 13 9" className="h-5 w-auto" aria-hidden="true">
      <path d="M0 0h13v3H0z" fill={COLORS.Y} />
      <path d="M0 3h3v6H0z" fill={COLORS.R} />
      <path d="M5 3h3v6H5z" fill={COLORS.Y} />
      <path d="M10 3h3v6h-3z" fill={COLORS.B} />
    </svg>
  );
}

type DemoSwitch = { playing: boolean; onToggle: () => void };

function Nav({ playing, onToggle }: DemoSwitch) {
  return (
    <header className="fixed inset-x-0 top-0 z-30 px-[clamp(1.25rem,3vw,3rem)] pt-3">
      <div className="tile mx-auto flex max-w-[90rem] items-center justify-between rounded-[12px] px-4 py-1 md:px-6">
        <a href="#top" className="flex min-h-11 items-center gap-2.5">
          <Mark />
          <span className="text-xl font-bold tracking-tight">Matter</span>
        </a>
        <nav aria-label="Sections" className="flex items-center gap-1 text-[0.9375rem] font-medium md:gap-6">
          <button
            type="button"
            onClick={onToggle}
            className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 text-muted"
          >
            <svg viewBox="0 0 12 12" className="size-3" fill="currentColor" aria-hidden="true">
              <path d={playing ? "M1 0h3.5v12H1zM7.5 0H11v12H7.5z" : "M1.5 0 11.5 6 1.5 12z"} />
            </svg>
            <span className="text-link max-md:sr-only">{playing ? "Pause demos" : "Play demos"}</span>
          </button>
          <a href="#make" className="text-link hidden min-h-11 items-center text-muted md:flex">
            How it works
          </a>
          <a href="#local" className="text-link hidden min-h-11 items-center text-muted md:flex">
            Privacy
          </a>
          <a href="#waitlist" className="text-link flex min-h-11 items-center px-2 font-semibold">
            Join the waitlist
          </a>
        </nav>
      </div>
    </header>
  );
}

const h2 = "text-[clamp(1.9rem,3.2vw,3rem)] leading-[1.04] font-[720] tracking-[-0.03em]";
const sideTile = "tile w-full px-6 py-7 md:w-[min(32rem,40vw)] md:px-9 md:py-9";

function Hero() {
  return (
    <section id="top" data-scene data-align="left" aria-labelledby="hero-title" className="scene">
      <div className="w-full md:w-[min(36rem,42vw)]">
        <h1
          id="hero-title"
          data-hero-title
          className="text-[clamp(2.6rem,5.4vw,5.25rem)] leading-[0.96] font-[780] tracking-[-0.04em]"
        >
          Build your own Mac apps from blocks
        </h1>
        <p className="mt-6 max-w-[30rem] text-lg leading-relaxed text-muted md:text-xl">
          Put blocks together, start from a ready-made app, or make a block of your own. When an app falls short, say
          what it should do differently. Your data stays on your computer.
        </p>
        <div className="mt-9 flex flex-wrap items-center gap-3">
          <a href="#waitlist" className="brick-button">
            Join the waitlist
          </a>
          <a href="#make" className="brick-button" data-quiet>
            See how it works
          </a>
        </div>
        <p className="mt-6 text-sm text-muted">
          Beta for macOS 12 or later on Apple Silicon. The window here is the real app on sample data, with the model's answers written in advance.
        </p>
      </div>
    </section>
  );
}

function Chips({ chips }: { chips: [string, Color][] }) {
  return (
    <ul className="mt-6 flex flex-wrap gap-2">
      {chips.map(([text, c]) => (
        <li key={text} className="chip" style={{ "--c": COLORS[c] } as React.CSSProperties}>
          {text}
        </li>
      ))}
    </ul>
  );
}

function SceneText({ scene }: { scene: Scene }) {
  const title = (
    <h2 id={`${scene.id}-title`} className={h2}>
      {scene.title}
    </h2>
  );
  const body = <div className="space-y-4 text-[1.0625rem] leading-relaxed text-muted md:text-lg">{scene.body}</div>;

  return (
    <section id={scene.id} data-scene data-align={scene.align} aria-labelledby={`${scene.id}-title`} className="scene">
      <div className={sideTile}>
        {scene.figure && (
          <p className="mb-5 flex items-end gap-3">
            <span className="text-[5rem] leading-[0.8] font-[800] tracking-[-0.05em] text-blue tabular-nums">
              {scene.figure[0]}
            </span>
            <span className="max-w-[9rem] pb-1 text-sm leading-snug font-semibold text-muted">{scene.figure[1]}</span>
          </p>
        )}
        {title}
        <div className="mt-5">{body}</div>
        {scene.chips && <Chips chips={scene.chips} />}
      </div>
    </section>
  );
}

// The waitlist server in site/server, e.g. https://waitlist.example.com/waitlist. Any endpoint that takes a JSON POST of { email } works.
const WAITLIST_URL = import.meta.env.VITE_WAITLIST_URL as string | undefined;

type Status = "idle" | "sending" | "done" | "error";

function Waitlist() {
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");

  const join = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!WAITLIST_URL) {
      setStatus("error");
      setError("The waitlist isn't open yet. Try again soon.");
      return;
    }
    setStatus("sending");
    try {
      const res = await fetch(WAITLIST_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setStatus("done");
    } catch {
      setStatus("error");
      setError("Couldn't add you just now. Check your connection and try again.");
    }
  };

  return (
    <section id="waitlist" data-scene data-align="left" aria-labelledby="waitlist-title" className="scene">
      <div className={sideTile}>
      <h2 id="waitlist-title" className={h2}>
        Join the waitlist
      </h2>
      <p className="mt-5 text-[1.0625rem] leading-relaxed text-muted md:text-lg">
        Matter is in beta for macOS 12 or later on Apple Silicon. Leave your email and we'll send you a download link
        when there's room for you.
      </p>

      <div aria-live="polite" className="mt-7">
        {status === "done" ? (
          <p className="text-lg text-ink">
            You're on the list. We'll write to <span className="font-semibold break-all">{email}</span>.
          </p>
        ) : (
          <form onSubmit={join} noValidate={false}>
            <label htmlFor="waitlist-email" className="block font-semibold text-ink">
              Email
            </label>
            <div className="mt-2 flex flex-col gap-3 sm:flex-row">
              <input
                id="waitlist-email"
                type="email"
                required
                autoComplete="email"
                inputMode="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={status === "error" || undefined}
                aria-describedby={status === "error" ? "waitlist-error" : undefined}
                className="min-h-12 min-w-0 flex-1 rounded-[7px] bg-field px-4 text-ink shadow-[inset_0_2px_0_rgb(20_30_60/0.08)] placeholder:text-muted/70"
              />
              <button type="submit" className="brick-button" disabled={status === "sending"}>
                {status === "sending" ? "Joining" : "Join the waitlist"}
              </button>
            </div>
            {status === "error" && (
              <p id="waitlist-error" className="mt-3 text-error">
                {error}
              </p>
            )}
          </form>
        )}
      </div>

      <div className="mt-8">
        <div className="rounded-[10px] bg-ink p-5">
          <h3 className="font-semibold text-white">Or build it from source now</h3>
          <p className="mt-1 text-sm text-[#b9bfcc]">You need Node 22 or later and stable Rust.</p>
          <pre className="mt-4 overflow-x-auto font-mono text-sm leading-7 text-yellow">
            <code>
              npm install{"\n"}cd apps/desktop &amp;&amp; npm run tauri dev
            </code>
          </pre>
        </div>
      </div>
      </div>
    </section>
  );
}

export function App() {
  const root = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useStoryMotion(root, playing);

  return (
    <div ref={root} className="overflow-x-clip">
      <a
        href="#content"
        className="sr-only z-50 rounded bg-yellow px-4 py-3 font-semibold text-ink focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <Nav playing={playing} onToggle={() => setPlaying((on) => !on)} />
      <Stage />
      <main
        id="content"
        tabIndex={-1}
        className="relative z-[1] mx-auto max-w-[90rem] px-[clamp(1.25rem,3vw,3rem)] pt-[var(--band)] outline-none"
      >
        <Hero />
        {SCENES.map((s) => (
          <SceneText key={s.id} scene={s} />
        ))}
        <Waitlist />
      </main>
      <footer className="relative z-[1] mx-auto max-w-[90rem] px-[clamp(1.25rem,3vw,3rem)] pb-8">
        <div className="flex flex-col gap-2 border-t border-ink/10 pt-5 text-sm text-muted md:flex-row md:items-center md:justify-between">
          <p>Matter is a local-first platform for building desktop apps from blocks.</p>
          <a href="#top" className="text-link flex min-h-11 items-center">
            Back to top
          </a>
        </div>
      </footer>
    </div>
  );
}
