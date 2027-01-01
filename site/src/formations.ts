// Every picture on the stage is drawn with one shared box of bricks.
// A row reads left to right: "R4" is a red brick four studs long, "_2" skips two studs,
// and a trailing "~" marks a proposed (ghost) brick.

export const COLS = 20;
export const ROWS = 11;
const BOX_Y = ROWS + 4; // below the stage edge, where spare bricks wait out of sight

export const COLORS = {
  M: "#3fc1f0", // sky
  G: "#2fb36d",
  W: "#ffffff",
  Y: "#ffc22e",
  R: "#ff5b47",
  B: "#3a73ff",
} as const;
export type Color = keyof typeof COLORS;

export type Placement = { x: number; y: number; len: number; color: Color; ghost: boolean };
// `on` is a label printed on a brick rather than beside it
export type Label = { x: number; y: number; text: string; chip?: boolean; on?: boolean };
export type Wire = { from: [number, number]; to: [number, number]; refused?: boolean };
export type Formation = { id: string; rows: Record<number, string>; labels?: Label[]; wires?: Wire[] };

export type Brick = { id: number; len: number; color: Color };
export type Pose = { x: number; y: number; ghost: boolean; hidden: boolean };

const TOKEN = /^([A-Z_])(\d+(?:\.\d+)?)(~?)$/;

export function parseRows(rows: Record<number, string>): Placement[] {
  const out: Placement[] = [];
  for (const [y, row] of Object.entries(rows)) {
    let x = 0;
    for (const token of row.trim().split(/\s+/)) {
      const m = TOKEN.exec(token);
      if (!m) throw new Error(`bad brick token "${token}" in row ${y}`);
      const len = Number(m[2]);
      if (m[1] !== "_") {
        if (!(m[1] in COLORS)) throw new Error(`unknown colour "${m[1]}" in row ${y}`);
        out.push({ x, y: Number(y), len, color: m[1] as Color, ghost: m[3] === "~" });
      }
      x += len;
    }
    if (x > COLS) throw new Error(`row ${y} runs to ${x}, past the ${COLS}-stud stage`);
  }
  return out;
}

/** Higher rows stack in front, so a brick hides the studs of the one under it. */
export const stackOrder = (y: number) => 20 - Math.round(y);

const keyOf = (len: number, color: Color) => `${color}${len}`;

/** Enough bricks of each length and colour for the hungriest formation. */
export function buildInventory(formations: Formation[]): Brick[] {
  const need = new Map<string, { len: number; color: Color; count: number }>();
  for (const f of formations) {
    const here = new Map<string, number>();
    for (const p of parseRows(f.rows)) here.set(keyOf(p.len, p.color), (here.get(keyOf(p.len, p.color)) ?? 0) + 1);
    for (const [k, count] of here) {
      const [color, len] = [k[0] as Color, Number(k.slice(1))];
      need.set(k, { len, color, count: Math.max(count, need.get(k)?.count ?? 0) });
    }
  }
  const bricks: Brick[] = [];
  for (const { len, color, count } of need.values())
    for (let i = 0; i < count; i++) bricks.push({ id: bricks.length, len, color });
  return bricks;
}

/**
 * Pose of every brick in every formation. Each placement takes the matching brick that
 * sat closest to it in the previous picture, so bricks travel short distances and the
 * logo visibly turns into the next scene. Bricks a picture doesn't need drop into the box.
 */
export function assignPoses(formations: Formation[], bricks: Brick[]): Pose[][] {
  let prev: Pose[] = bricks.map((b, i) => ({ x: (i * 3) % COLS, y: BOX_Y, ghost: false, hidden: true }));
  return formations.map((f) => {
    const next: (Pose | undefined)[] = new Array(bricks.length);
    for (const p of parseRows(f.rows)) {
      let best = -1;
      let bestDist = Infinity;
      for (const b of bricks) {
        if (next[b.id] || b.len !== p.len || b.color !== p.color) continue;
        const d = Math.hypot(prev[b.id].x - p.x, prev[b.id].y - p.y);
        if (d < bestDist) [best, bestDist] = [b.id, d];
      }
      if (best < 0) throw new Error(`formation ${f.id} ran out of ${keyOf(p.len, p.color)} bricks`);
      next[best] = { x: p.x, y: p.y, ghost: p.ghost, hidden: false };
    }
    prev = bricks.map((b) => next[b.id] ?? { x: prev[b.id].x, y: BOX_Y, ghost: false, hidden: true });
    return prev;
  });
}

const LOGO: Formation = {
  id: "logo",
  rows: {
    2: "_3.5 R4 Y4 B3 G2",
    3: "_3.5 G2 R4 Y4 B3",
    4: "_3.5 R3 _2 Y3 _2 B3",
    5: "_3.5 R3 _2 Y3 _2 B3",
    6: "_3.5 R3 _2 Y3 _2 B3",
    7: "_3.5 R3 _2 Y3 _2 B3",
    8: "_3.5 R3 _2 Y3 _2 B3",
  },
};

export const FORMATIONS: Formation[] = [
  LOGO,
  {
    id: "make",
    rows: {
      2: "_0.5 W6 _1.5 R4 Y4 B3",
      3: "_8 W4 G2 W2 W3",
      4: "_0.5 R4 _3.5 W4 Y2 W2 W3",
      5: "_0.5 Y4 _3.5 W4 G2 W2 W3",
      6: "_0.5 B3 _4.5 W4 Y2 W2 W3",
      8: "_0.5 G5 _2.5 M2",
    },
    labels: [
      { x: 0.5, y: 1, text: "Keep track of" },
      { x: 0.5, y: 2, text: "Stories", on: true },
      { x: 0.5, y: 3, text: "Write down" },
      { x: 0.5, y: 4, text: "Headline", on: true },
      { x: 0.5, y: 5, text: "Status", on: true },
      { x: 0.5, y: 6, text: "Deadline", on: true },
      { x: 0.5, y: 8, text: "Make my app", on: true },
      { x: 8, y: 1, text: "Stories" },
      { x: 8, y: 2, text: "Headline", on: true },
      { x: 12, y: 2, text: "Status", on: true },
      { x: 16, y: 2, text: "Deadline", on: true },
      { x: 10.3, y: 8, text: "4 stories" },
    ],
  },
  {
    id: "research",
    rows: {
      0: "_1 R4 Y4 R4 Y4 G2",
      2: "_1 B1 B3 _2 W4 W2 _2 Y3",
      3: "_1 B1 B3 _2 W2 W4 _2 Y3",
      4: "_1 B1 B3 _2 W1 Y4 W1 _2 Y3",
      5: "_1 B1 B3 _2 W4 W2",
      6: "_7 W2 W4 _2 R4",
      7: "_7 W4 W2 _2 R4",
    },
    labels: [
      { x: 1, y: 1, text: "Sources" },
      { x: 7, y: 1, text: "Reader" },
      { x: 15, y: 1, text: "Notes" },
      { x: 15, y: 5, text: "Tasks" },
      { x: 7, y: 8.2, text: "Quote linked to page 3" },
    ],
  },
  {
    id: "apps",
    rows: {
      2: "_1 M4 M4 _2 M4 M4",
      3: "_1 W4 W2 Y2 _2 W4 W2 B2",
      4: "_1 W4 W2 Y2 _2 W4 W2 R2",
      5: "_1 W4 W2 R2 _2 W4 W2 B2",
      6: "_1 W4 W2 Y2 _2 W4 W2 B2",
      8: "_1 M2 _8 M2",
    },
    labels: [
      { x: 1, y: 1, text: "Student planner" },
      { x: 11, y: 1, text: "CRM" },
      { x: 3.4, y: 8, text: "Count" },
      { x: 13.4, y: 8, text: "Number Summary" },
    ],
  },
  {
    id: "compose",
    rows: {
      2: "_1 M4",
      3: "_13 W4 W2",
      4: "_7 Y4 _2 W2 W4",
      5: "_13 W4 W2",
      6: "_7 Y4",
      8: "_13 R4",
    },
    labels: [
      { x: 1, y: 1, text: "Collection Query" },
      { x: 7, y: 3, text: "Filter" },
      { x: 7, y: 7, text: "Sort" },
      { x: 13, y: 2, text: "Collection Table" },
      { x: 13, y: 7, text: "Value Display" },
      { x: 13, y: 9.1, text: "Refused: wrong kind", chip: true },
    ],
    wires: [
      { from: [5, 2.5], to: [7, 4.5] },
      { from: [9, 5], to: [9, 6] },
      { from: [11, 6.5], to: [13, 4.5] },
      { from: [11, 6.5], to: [13, 8.5], refused: true },
    ],
  },
  {
    id: "assistant",
    rows: {
      0: "_1 M4 M4 M4 M4 M2",
      2: "_1 B1 M3 _2 W4 W2 _2 Y4",
      3: "_1 B1 M3 _2 W2 W4 _2 Y4",
      4: "_1 B1 M3 _2 W4 W2 _2 Y4",
      5: "_7 W2 W4",
      7: "_7 Y4~ Y2~",
      8: "_7 Y2~ Y4~",
    },
    labels: [
      { x: 1, y: 1, text: "Sources" },
      { x: 7, y: 1, text: "Reader" },
      { x: 15, y: 1, text: "Notes" },
      { x: 7, y: 6, text: "Proposed: second Notes block" },
      { x: 7, y: 9.3, text: "Approve", chip: true },
      { x: 10.6, y: 9.3, text: "Decline", chip: true },
    ],
  },
  {
    id: "history",
    rows: {
      4: "_0.5 B2 W3 _2 R2 W3 _2 R2 W3",
      5: "_0.5 R2 W3 _2 B2 W3 _2 B2 W3",
      6: "_0.5 M2 Y3 _2 M2 Y3 _2 M2 Y3",
      9: "_6.5 G1 G1 G1 G1 G1 G1 G1",
    },
    labels: [
      { x: 0.5, y: 3, text: "Saved" },
      { x: 7.5, y: 3, text: "Saved" },
      { x: 14.5, y: 3, text: "Current" },
      { x: 0.5, y: 7.2, text: "Restore", chip: true },
      { x: 6.5, y: 8, text: "Daily backups, last seven kept" },
    ],
  },
  {
    id: "local",
    rows: {
      1: "_8 W3 _1 W3",
      2: "_3 M4 _1 W3 _1 W3",
      3: "_3 M6 M4 M4",
      4: "_3 M4 M4 M6",
      5: "_3 M6 M4 M4",
      6: "_3 M4 M4 M6",
      7: "_3 M6 M4 M4",
    },
    labels: [{ x: 3, y: 8.4, text: "workspace.json, PDFs, notes.md" }],
  },
  { ...LOGO, id: "install" },
];

export const BRICKS = buildInventory(FORMATIONS);
export const POSES = assignPoses(FORMATIONS, BRICKS);

/**
 * Where the board sits and what colour the page turns for each formation.
 * side: 0 is the left edge, 1 the right edge. lift: 0 centres the board, 1 pushes it to the top
 * so the text can sit underneath. Text goes on the side the board leaves free.
 */
export type Look = { side: 0 | 0.5 | 1; lift: 0 | 1; bg: string };
export const LOOKS: Look[] = [
  { side: 1, lift: 0, bg: "#ebf2fc" }, // logo
  { side: 0, lift: 0, bg: "#eef7e6" }, // make
  { side: 1, lift: 0, bg: "#fdf6e3" }, // research
  { side: 0, lift: 0, bg: "#fcefea" }, // apps
  { side: 0.5, lift: 1, bg: "#eaf5ef" }, // compose
  { side: 1, lift: 0, bg: "#e9f4f8" }, // assistant
  { side: 0, lift: 0, bg: "#fcf2e6" }, // history
  { side: 0.5, lift: 1, bg: "#eff5e9" }, // local
  { side: 0, lift: 0, bg: "#ebf2fc" }, // waitlist
];
