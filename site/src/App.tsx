import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Stage } from "./Stage";
import { useStoryMotion } from "./motion";

type Scene = { id: string; title: string; body: ReactNode };

// One scene per stage picture, in FORMATIONS order after the hero.
const SCENES: Scene[] = [
  {
    id: "research",
    title: "The Research Workspace template",
    body: (
      <>
        <p>
          The first template is built for reading. Import PDFs and Matter keeps its own copy, so your originals are
          never changed. Select a passage in the Reader to quote it into a note, and the note remembers the source and
          the page it came from.
        </p>
        <p>Tasks sit beside your notes, with due dates.</p>
      </>
    ),
  },
  {
    id: "apps",
    title: "Same blocks, different apps",
    body: (
      <>
        <p>
          Collection Query, Filter, Sort, Count, Collection Table, Record Detail, Button and a dozen more blocks work on
          any kind of data. A student planner and a CRM are the same blocks, wired differently.
        </p>
        <p>
          Each app has a Data tab where you define your own kind of data from plain fields: text, numbers, dates,
          yes/no, choices, lists and links. Matter builds the forms from that definition, and every app keeps its own
          records.
        </p>
      </>
    ),
  },
  {
    id: "compose",
    title: "Wiring blocks in Compose",
    body: (
      <>
        <p>
          Add, remove, wire and move blocks on one canvas. Every port shows its kind and what it carries. A connection
          that can't work is refused, and Compose tells you why.
        </p>
        <p>
          Select a block to change its settings, see what it's doing right now, or upgrade it to a newer version.{" "}
          <kbd className="font-sans">⌘Z</kbd> undoes.
        </p>
      </>
    ),
  },
  {
    id: "assistant",
    title: "An assistant that can only propose",
    body: (
      <>
        <p>
          Connect an Anthropic API key and ask for layout changes in plain words, like a second notes panel. The
          assistant drafts a proposal, and you approve or decline it. Nothing changes before you do.
        </p>
        <p>It sees your layout, not the contents of your notes, and it has no way to commit a change itself.</p>
      </>
    ),
  },
  {
    id: "history",
    title: "History and daily backups",
    body: (
      <>
        <p>
          Every saved layout is kept, and History restores any of them. Your data is backed up once a day, and the last
          seven backups stay on disk.
        </p>
        <p>If Matter ever opens to a repair screen, pick the newest backup. The damaged copy is kept too.</p>
      </>
    ),
  },
  {
    id: "local",
    title: "Your data stays on your Mac",
    body: (
      <>
        <p>
          Records, layouts and imported PDFs live in Matter's own folder on your computer. The app window can't reach
          the network, and there is no telemetry, analytics or crash reporting.
        </p>
        <p>
          Only the assistant talks to the internet, only to Anthropic, and only when you send it a message. Export
          writes a plain folder with workspace.json, your PDFs and notes.md, readable without Matter.
        </p>
      </>
    ),
  },
];

function Mark() {
  // The app icon's block "m", drawn as three studs-up bricks.
  return (
    <svg viewBox="0 0 13 9" className="h-5 w-auto" aria-hidden="true">
      <path d="M0 0h13v3H0zM0 3h3v6H0zM5 3h3v6H5zM10 3h3v6h-3z" fill="currentColor" />
    </svg>
  );
}

function Nav() {
  return (
    <header className="relative z-20 mx-auto max-w-[90rem] px-5 pt-5 md:px-10">
      <div className="plate flex items-center justify-between px-4 py-1.5 md:px-6">
      <a href="#top" className="flex min-h-11 items-center gap-2.5 text-mint">
        <Mark />
        <span className="text-xl font-bold tracking-tight text-ink">Matter</span>
      </a>
      <nav aria-label="Sections" className="flex items-center gap-1 text-[0.9375rem] font-medium text-muted md:gap-6">
        <a href="#research" className="text-link hidden min-h-11 items-center md:flex">
          How it works
        </a>
        <a href="#local" className="text-link hidden min-h-11 items-center md:flex">
          Privacy
        </a>
        <a href="#waitlist" className="text-link flex min-h-11 items-center px-2 text-ink">
          Waitlist
        </a>
      </nav>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section id="top" data-scene aria-labelledby="hero-title" className="scene">
      <div className="plate px-6 pt-7 pb-8 md:px-9 md:pt-9 md:pb-10">
      <h1
        id="hero-title"
        data-hero-title
        className="text-[clamp(2.5rem,5vw,4.75rem)] leading-[0.98] font-[760] tracking-[-0.035em]"
      >
        Build your own Mac apps from blocks
      </h1>
      <p className="mt-6 max-w-[34rem] text-lg leading-relaxed text-muted md:text-xl">
        Matter is a local-first app builder. Arrange blocks in Compose, start from a template or a blank app, and keep
        every record on your own computer.
      </p>
      <div className="mt-9 flex flex-wrap items-center gap-3">
        <a href="#waitlist" className="brick-button">
          Join the waitlist
        </a>
        <a href="#research" className="brick-button" data-quiet>
          See how it works
        </a>
      </div>
      <p className="mt-6 text-sm text-muted">Beta for macOS 12 or later on Apple Silicon.</p>
      </div>
    </section>
  );
}

function SceneText({ scene }: { scene: Scene }) {
  return (
    <section id={scene.id} data-scene aria-labelledby={`${scene.id}-title`} className="scene">
      <div className="plate px-6 pt-7 pb-8 md:px-9 md:pt-9 md:pb-10">
      <h2 id={`${scene.id}-title`} className="text-[clamp(1.9rem,3.2vw,3rem)] leading-[1.04] font-[720] tracking-[-0.03em]">
        {scene.title}
      </h2>
      <div className="mt-5 max-w-[34rem] space-y-4 text-[1.0625rem] leading-relaxed text-muted md:text-lg">
        {scene.body}
      </div>
      </div>
    </section>
  );
}

// Any endpoint that takes a JSON POST of { email } works (Formspree, a Worker, your own server).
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
    <section id="waitlist" data-scene aria-labelledby="waitlist-title" className="scene">
      <div className="plate px-6 pt-7 pb-8 md:px-9 md:pt-9 md:pb-10">
      <h2 id="waitlist-title" className="text-[clamp(1.9rem,3.2vw,3rem)] leading-[1.04] font-[720] tracking-[-0.03em]">
        Join the waitlist
      </h2>
      <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-relaxed text-muted md:text-lg">
        Matter is in beta for macOS 12 or later on Apple Silicon. Leave your email and we'll send you a download link
        when there's room for you.
      </p>

      <div aria-live="polite" className="mt-7 max-w-[34rem]">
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
                className="min-h-12 flex-1 rounded-[3px] bg-ground/70 px-4 text-ink shadow-[inset_0_3px_0_rgb(0_0_0/0.35)] placeholder:text-muted/70"
              />
              <button type="submit" className="brick-button" disabled={status === "sending"}>
                {status === "sending" ? "Joining" : "Join the waitlist"}
              </button>
            </div>
            {status === "error" && (
              <p id="waitlist-error" className="mt-3 text-[#ffb4a2]">
                {error}
              </p>
            )}
          </form>
        )}
      </div>

      <div className="mt-9 max-w-[34rem]">
        <div className="rounded-[3px] bg-ground/70 p-5 shadow-[inset_0_3px_0_rgb(0_0_0/0.35)]">
          <h3 className="font-semibold text-ink">Or build it from source now</h3>
          <p className="mt-1 text-sm text-muted">You need Node 22 or later and stable Rust.</p>
          <pre className="mt-4 overflow-x-auto font-mono text-sm leading-7 text-mint">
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
  useStoryMotion(root);

  return (
    <div ref={root} className="overflow-x-clip">
      <a
        href="#content"
        className="sr-only z-50 rounded bg-mint px-4 py-3 font-semibold text-ground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <Nav />
      <main id="content" tabIndex={-1} className="mx-auto outline-none grid max-w-[90rem] px-5 md:grid-cols-12 md:gap-10 md:px-10">
        <div className="sticky top-0 z-10 -mx-5 flex h-[42svh] items-center wall px-6 pt-4 pb-2 md:order-2 md:col-span-7 md:mx-0 md:h-svh md:bg-none md:p-0">
          <Stage />
        </div>
        <div className="min-w-0 md:order-1 md:col-span-5">
          <Hero />
          {SCENES.map((s) => (
            <SceneText key={s.id} scene={s} />
          ))}
          <Waitlist />
        </div>
      </main>
      <footer className="mx-auto mt-16 max-w-[90rem] px-5 pb-8 md:px-10">
        <div className="plate flex flex-col gap-3 px-6 py-5 text-sm text-muted md:flex-row md:items-center md:justify-between">
        <p>Matter is a local-first platform for building desktop apps from blocks.</p>
        <a href="#top" className="text-link flex min-h-11 items-center">
          Back to top
        </a>
        </div>
      </footer>
    </div>
  );
}
