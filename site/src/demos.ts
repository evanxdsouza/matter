// What the bricks act out once a scene has settled. Each demo starts and ends on the scene's own
// picture, so it can loop, and rewinding it always puts the picture back.
import { FORMATIONS, POSES, stackOrder, type Color, type Wire } from "./formations";

/** Something only the demo needs: a spare brick, a few words or the pointer. Hidden until its cue. */
export type Actor = { id: string; x: number; y: number; len?: number; color?: Color; text?: string; chip?: boolean; on?: boolean };

type Spot = [number, number];
type Cast = {
  actor: (id: string) => HTMLElement;
  brick: (...spots: Spot[]) => HTMLElement[];
  label: (...spots: Spot[]) => HTMLElement[];
};
type Timeline = gsap.core.Timeline;
type Demo = { actors?: Actor[]; play: (tl: Timeline, cast: Cast) => void };

export const POINTER = "pointer";
const pointer = (x: number, y: number): Actor => ({ id: POINTER, x, y });

/** A point on the curve Stage draws for this wire, so records ride along the line. */
export function onWire({ from: [x1, y1], to: [x2, y2] }: Wire, t: number): Spot {
  const u = 1 - t;
  if (x1 === x2) return [x1, y1 + (y2 - y1) * t];
  const mid = (x1 + x2) / 2;
  return [
    u ** 3 * x1 + 3 * u * t * mid + t ** 3 * x2,
    (u ** 3 + 3 * u * u * t) * y1 + (3 * u * t * t + t ** 3) * y2,
  ];
}

// The scroll timeline owns a picture brick's place and opacity, so a demo only nudges and sizes it.
const lift = (tl: Timeline, bricks: HTMLElement[], at?: string) =>
  tl.to(bricks, { "--dy": -1.4, "--s": 0, duration: 0.35, ease: "power2.in", stagger: 0.03 }, at);
const snap = (tl: Timeline, bricks: HTMLElement[], at?: string, stagger = 0.05) =>
  tl.to(bricks, { "--dy": 0, "--s": 1, duration: 0.45, ease: "back.out(1.5)", stagger }, at);
const show = (tl: Timeline, els: HTMLElement | HTMLElement[], at?: string) => tl.to(els, { opacity: 1, duration: 0.2 }, at);
const hide = (tl: Timeline, els: HTMLElement | HTMLElement[], at?: string) => tl.to(els, { opacity: 0, duration: 0.2 }, at);

const type = (tl: Timeline, el: HTMLElement, at?: string) =>
  tl
    .set(el, { "--clip": 100, opacity: 1 }, at)
    .to(el, { "--clip": 0, duration: el.textContent!.length * 0.07, ease: `steps(${el.textContent!.length})` });

const click = (tl: Timeline, hand: HTMLElement, [x, y]: Spot, at?: string) =>
  tl
    .to(hand, { opacity: 1, "--x": x, "--y": y, duration: 0.7, ease: "power2.inOut" }, at)
    .to(hand, { "--s": 0.78, duration: 0.1, yoyo: true, repeat: 1 });

/** Carries a spare brick to a new spot in an arc. */
const carry = (tl: Timeline, el: HTMLElement, [x, y]: Spot, at?: string) =>
  tl
    .to(el, { "--x": x, duration: 0.7, ease: "power2.inOut" }, at)
    .to(el, { "--y": y, duration: 0.7, ease: "back.in(1.2)" }, "<")
    .set(el, { zIndex: stackOrder(y) });

const ride = (tl: Timeline, el: HTMLElement, wire: Wire, upTo = 1, at?: string) => {
  const stops = Array.from({ length: 9 }, (_, i) => onWire(wire, (i / 8) * upTo));
  return tl
    .set(el, { "--x": stops[0][0] - 0.5, "--y": stops[0][1] - 0.5 }, at)
    .to(el, { opacity: 1, duration: 0.1 })
    .to(el, { keyframes: { "--x": stops.map(([x]) => x - 0.5), "--y": stops.map(([, y]) => y - 0.5), easeEach: "none" }, duration: 0.6, ease: "power1.inOut" }, "<");
};

const LOGO_BEAMS: Spot[] = [[3.5, 2], [7.5, 2], [11.5, 2], [14.5, 2], [3.5, 3], [5.5, 3], [9.5, 3], [13.5, 3]];

/** The logo takes its top bricks off and clicks them back on. */
const logo: Demo = {
  play: (tl, { brick }) => {
    const beams = brick(...LOGO_BEAMS);
    tl.to(beams, { "--dy": -1.1, "--r2": (i: number) => (i % 2 ? 5 : -5), duration: 0.4, ease: "power2.out", stagger: 0.07 }, 1.2)
      .to(beams, { "--dy": 0, "--r2": 0, duration: 0.35, ease: "power3.in", stagger: { each: 0.07, from: "end" } }, "+=0.15")
      .to({}, { duration: 2 });
  },
};

const DETAILS: Spot[] = [[0.5, 4], [0.5, 5], [0.5, 6]];
const HEADINGS: Spot[] = [[8, 2], [12, 2], [16, 2]];
const ROWS_OF_APP: Spot[] = [3, 4, 5, 6].flatMap((y) => [[8, y], [12, y], [14, y], [16, y]] as Spot[]);
const EXPENSES = ["What for", "Amount", "Paid on"];

const make: Demo = {
  actors: [
    { id: "typed", x: 0.5, y: 2, text: "Expenses", on: true },
    { id: "title", x: 8, y: 1, text: "Expenses" },
    { id: "count", x: 10.3, y: 8, text: "4 expenses" },
    ...EXPENSES.flatMap((text, i) => [
      { id: `detail${i}`, x: DETAILS[i][0], y: DETAILS[i][1], text, on: true },
      { id: `heading${i}`, x: HEADINGS[i][0], y: HEADINGS[i][1], text, on: true },
    ]),
    pointer(6, 10),
  ],
  play: (tl, { actor, brick, label }) => {
    const hand = actor(POINTER);
    const details = brick(...DETAILS);
    const headings = brick(...HEADINGS);
    const rows = brick(...ROWS_OF_APP);
    const total = brick([8, 8]);
    const stories = { typed: label([0.5, 2])[0], details: label(...DETAILS), headings: label(...HEADINGS), rest: label([8, 1], [10.3, 8]) };
    const expenses = {
      typed: actor("typed"),
      details: EXPENSES.map((_, i) => actor(`detail${i}`)),
      headings: EXPENSES.map((_, i) => actor(`heading${i}`)),
      rest: [actor("title"), actor("count")],
    };

    for (const [old, next] of [[stories, expenses], [expenses, stories]]) {
      tl.to({}, { duration: 2 });
      hide(tl, [old.typed, ...old.details, ...old.headings, ...old.rest]);
      lift(tl, [...headings, ...rows, ...total, ...details], "<");
      type(tl, next.typed, "+=0.2");
      next.details.forEach((words, i) => {
        snap(tl, [details[i]], "+=0.1");
        show(tl, words, "<0.15");
      });
      click(tl, hand, [3.4, 8.5]);
      snap(tl, headings, ">", 0.08);
      show(tl, next.headings, "<0.3");
      snap(tl, [...total, ...rows], "<", 0.04);
      hide(tl, hand, "<");
      show(tl, next.rest, ">-0.3");
    }
  },
};

const research: Demo = {
  actors: [
    { id: "quote", x: 8, y: 4, len: 3, color: "Y" },
    { id: "page", x: 15.3, y: 4, text: "Page 3", on: true },
    { id: "done", x: 15, y: 6, len: 4, color: "G" },
    { id: "tick", x: 15, y: 6, text: "Done", on: true },
    pointer(12, 9.5),
  ],
  play: (tl, { actor, brick }) => {
    const [note] = brick([15, 4]);
    const quote = actor("quote");
    const hand = actor(POINTER);
    tl.to({}, { duration: 0.8 });
    lift(tl, [note]);
    click(tl, hand, [10, 4.6]);
    show(tl, quote).to(quote, { "--y": 3.2, duration: 0.25, ease: "power2.out" }, "<");
    carry(tl, quote, [15, 4]);
    tl.to(hand, { "--x": 17, "--y": 4.8, duration: 0.7, ease: "power2.inOut" }, "<");
    show(tl, actor("page"));
    click(tl, hand, [17.5, 6.6], "+=0.6");
    show(tl, [actor("done"), actor("tick")]);
    hide(tl, hand, "+=0.3");
    tl.to({}, { duration: 1.6 });
    // the real note takes over from the spare one in the same spot
    tl.set(note, { "--dy": 0, "--s": 1 });
    hide(tl, [quote, actor("page"), actor("done"), actor("tick")]);
    tl.to({}, { duration: 0.6 });
  },
};

const apps: Demo = {
  actors: [
    { id: "planA", x: 1, y: 7, len: 4, color: "W" },
    { id: "planB", x: 5, y: 7, len: 2, color: "W" },
    { id: "planC", x: 7, y: 7, len: 2, color: "R" },
    { id: "crmA", x: 11, y: 7, len: 4, color: "W" },
    { id: "crmB", x: 15, y: 7, len: 2, color: "W" },
    { id: "crmC", x: 17, y: 7, len: 2, color: "B" },
    { id: "four", x: 1, y: 8, text: "4", on: true },
    { id: "five", x: 1, y: 8, text: "5", on: true },
    { id: "before", x: 11, y: 8, text: "120", on: true },
    { id: "after", x: 11, y: 8, text: "150", on: true },
  ],
  play: (tl, { actor, brick }) => {
    const add = (ids: string[], counter: Spot, was: string, now: string) => {
      const row = ids.map(actor);
      show(tl, actor(was), "+=0.5");
      tl.fromTo(row, { "--dy": -2.2, opacity: 0 }, { "--dy": 0, opacity: 1, duration: 0.5, ease: "bounce.out", stagger: 0.12, immediateRender: false }, "+=0.5");
      tl.set(row, { zIndex: stackOrder(7) });
      tl.to(brick(counter), { "--s": 1.18, duration: 0.14, yoyo: true, repeat: 1 });
      hide(tl, actor(was), "<");
      show(tl, actor(now), "<");
    };
    add(["planA", "planB", "planC"], [1, 8], "four", "five");
    add(["crmA", "crmB", "crmC"], [11, 8], "before", "after");
    tl.to({}, { duration: 1.8 });
    hide(tl, ["planA", "planB", "planC", "crmA", "crmB", "crmC", "five", "after"].map(actor));
  },
};

const compose: Demo = {
  actors: [
    { id: "one", x: 4, y: 2, len: 1, color: "M" },
    { id: "odd", x: 4, y: 2, len: 1, color: "R" },
    { id: "two", x: 4, y: 2, len: 1, color: "M" },
    { id: "three", x: 4, y: 2, len: 1, color: "M" },
    { id: "lost", x: 4, y: 2, len: 1, color: "M" },
  ],
  play: (tl, { actor, brick, label }) => {
    const [toFilter, toSort, toTable, refused] = FORMATIONS.find((f) => f.id === "compose")!.wires!;
    const rows = [brick([13, 3], [17, 3]), brick([13, 4], [15, 4]), brick([13, 5], [17, 5])];
    tl.to({}, { duration: 1 });
    lift(tl, rows.flat());
    const send = (id: string, row: HTMLElement[]) => {
      const record = actor(id);
      ride(tl, record, toFilter, 1, "+=0.1");
      ride(tl, record, toSort);
      ride(tl, record, toTable);
      tl.set(record, { opacity: 0 });
      snap(tl, row, "<");
    };
    send("one", rows[0]);
    // the Filter keeps this one out
    const odd = actor("odd");
    ride(tl, odd, toFilter);
    tl.to(odd, { "--x": 5.6, duration: 0.5, ease: "power1.out" })
      .to(odd, { "--y": 9, "--r2": -140, duration: 0.5, ease: "power2.in" }, "<")
      .to(odd, { opacity: 0, duration: 0.15 });
    send("two", rows[1]);
    send("three", rows[2]);
    const lost = actor("lost");
    ride(tl, lost, refused, 0.4, "+=0.3");
    tl.to(lost, { "--x": "-=1", "--y": "-=0.4", duration: 0.25, ease: "power2.out" })
      .fromTo(label([13, 9.1]), { "--r2": 0 }, { "--r2": 3, duration: 0.07, yoyo: true, repeat: 5, immediateRender: false }, "<")
      .to(lost, { opacity: 0, duration: 0.2 })
      .to({}, { duration: 1.5 });
  },
};

const GHOSTS: [string, number, Spot, Spot][] = [
  ["noteA", 4, [7, 7], [15, 7]],
  ["noteB", 2, [11, 7], [15, 8]],
  ["noteC", 2, [7, 8], [17, 8]],
  ["noteD", 4, [9, 8], [15, 9]],
];

const assistant: Demo = {
  actors: [
    { id: "ask", x: 1, y: 7, text: "Add more notes", chip: true },
    { id: "notes", x: 15, y: 6, text: "Notes" },
    ...GHOSTS.map(([id, len, [x, y]]): Actor => ({ id, x, y, len, color: "Y" })),
    pointer(13, 10.4),
  ],
  play: (tl, { actor, brick, label }) => {
    const ghosts = brick(...GHOSTS.map(([, , from]) => from));
    const offer = label([7, 6], [7, 9.3], [10.6, 9.3]);
    const notes = GHOSTS.map(([id]) => actor(id));
    const hand = actor(POINTER);
    tl.to({}, { duration: 0.8 });
    hide(tl, offer);
    lift(tl, ghosts, "<");
    type(tl, actor("ask"), "+=0.2");
    show(tl, offer[0], "+=0.5");
    snap(tl, ghosts, "<", 0.15);
    show(tl, offer.slice(1));
    click(tl, hand, [8.2, 9.9], "+=0.4");
    show(tl, notes);
    tl.set(ghosts, { "--dy": -1.4, "--s": 0 });
    hide(tl, offer, "<");
    GHOSTS.forEach(([, , , to], i) => carry(tl, notes[i], to, i ? "<0.1" : undefined));
    hide(tl, hand, "<");
    show(tl, actor("notes"));
    tl.to({}, { duration: 1.8 });
    hide(tl, [...notes, actor("notes"), actor("ask")]);
    snap(tl, ghosts, "<");
    show(tl, offer, "<");
  },
};

const SAVED: [string, number, Color, Spot][] = [
  ["saveA", 2, "B", [0.5, 4]],
  ["saveB", 3, "W", [2.5, 4]],
  ["saveC", 2, "R", [0.5, 5]],
  ["saveD", 3, "W", [2.5, 5]],
];

const history: Demo = {
  actors: [...SAVED.map(([id, len, color, [x, y]]): Actor => ({ id, x, y, len, color })), pointer(5, 10)],
  play: (tl, { actor, brick }) => {
    const days = brick(...Array.from({ length: 7 }, (_, i): Spot => [6.5 + i, 9]));
    const saved = SAVED.map(([id]) => actor(id));
    const current = brick(...SAVED.map(([, , , [x, y]]): Spot => [x + 14, y]));
    const hand = actor(POINTER);
    tl.to({}, { duration: 0.8 });
    lift(tl, days);
    snap(tl, days, "+=0.2", 0.22);
    click(tl, hand, [1.8, 7.7], "+=0.3");
    show(tl, saved);
    lift(tl, current, "<");
    SAVED.forEach(([, , , [x, y]], i) => carry(tl, saved[i], [x + 14, y], i ? "<0.08" : undefined));
    hide(tl, hand, "<");
    tl.to({}, { duration: 1.8 });
    hide(tl, saved);
    snap(tl, current, "<");
  },
};

const local: Demo = {
  actors: [{ id: "snoop", x: 19, y: 4, len: 2, color: "R" }],
  play: (tl, { actor, brick }) => {
    const fresh = brick([3, 2], [8, 2], [12, 2], [8, 1], [12, 1]);
    const snoop = actor("snoop");
    tl.to({}, { duration: 0.8 });
    lift(tl, fresh);
    snap(tl, fresh, "+=0.3", 0.25);
    // something from outside tries the wall, twice
    show(tl, snoop, "+=0.3");
    for (let knock = 0; knock < 2; knock++)
      tl.to(snoop, { "--x": 17, duration: 0.3, ease: "power3.in" }).to(snoop, { "--x": 18.6, "--r2": knock ? 50 : 12, duration: 0.35, ease: "power2.out" });
    tl.to(snoop, { "--y": 9, "--r2": 130, duration: 0.45, ease: "power2.in" });
    hide(tl, snoop, "<0.3");
    tl.to({}, { duration: 1.4 });
  },
};

export const DEMOS: Record<string, Demo> = { logo, make, research, apps, compose, assistant, history, local, install: logo };

/** Builds the demo for picture `i`, paused on its first frame. */
export function buildDemo(tl: Timeline, i: number, stage: HTMLElement) {
  const { id } = FORMATIONS[i];
  const find = (selector: string) => {
    const el = stage.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`the ${id} demo has no ${selector}`);
    return el;
  };
  DEMOS[id].play(tl, {
    actor: (name) => find(`[data-demo="${i}"] [data-actor="${name}"]`),
    brick: (...spots) => spots.map(([x, y]) => find(`[data-brick="${POSES[i].findIndex((p) => !p.hidden && p.x === x && p.y === y)}"]`)),
    label: (...spots) => spots.map(([x, y]) => find(`[data-layer="${i}"] [data-at="${x}:${y}"]`)),
  });
  return tl;
}
