// Every picture on the stage is drawn with one shared box of bricks.
// A row reads left to right: "R4" is a red brick four studs long, and "_2" skips two studs.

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

export type Placement = { x: number; y: number; len: number; color: Color };
export type Formation = { id: string; rows: Record<number, string> };

export type Brick = { id: number; len: number; color: Color };
export type Pose = { x: number; y: number; hidden: boolean };

const TOKEN = /^([A-Z_])(\d+(?:\.\d+)?)$/;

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
        out.push({ x, y: Number(y), len, color: m[1] as Color });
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
  let prev: Pose[] = bricks.map((b, i) => ({ x: (i * 3) % COLS, y: BOX_Y, hidden: true }));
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
      next[best] = { x: p.x, y: p.y, hidden: false };
    }
    prev = bricks.map((b) => next[b.id] ?? { x: prev[b.id].x, y: BOX_Y, hidden: true });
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

/** The app's window fills these rows, and the bricks are built around it. styles.css places it to match. */
export const WINDOW = { top: 1, bottom: 9 };
/** Bricks up here land one by one, each time something happens in the app. */
export const isStorey = (p: Pose) => !p.hidden && p.y < 0;

/** A frame: loose-laid bricks on top, a course the window hangs from, a base, and a wall up each side. */
const frame = (id: string, storey: string, course: string, base: string, left: string[], right: string[]): Formation => {
  const rows: Record<number, string> = { [-1]: storey, 0: course, 10: base };
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const [l, r] = [left[i], right[i]];
    const gap = COLS - (l ? Number(l.slice(1)) : 0) - (r ? Number(r.slice(1)) : 0);
    rows[WINDOW.bottom - i] = [l, r && `_${gap}`, r].filter(Boolean).join(" ");
  }
  return { id, rows };
};

// The sections that show the app, in page order. The first is the logo's own bricks.
export const FORMATIONS: Formation[] = [
  LOGO,
  frame("home", "_3 B3 _1 R4 _2 Y4", "_2 R4 Y4 B3 G2 G2", "_2.5 Y3 Y3 Y3 Y3 Y3", ["R3", "R3", "R3", "R3", "R3"], ["B3", "B3", "B3", "B3", "B3"]),
  frame("make", "_2 R3 Y3 B3 _1 G2 _1 Y4", "_1.5 G4 W4 G4 W3 G2", "_2 W3 G4 W3 G4 W3", ["G4", "W3", "G4"], ["W3", "G4", "W3", "G4", "W3", "G4", "W3"]),
  frame("research", "_2 B3 _1 Y4 _1 Y2 _2 R4", "_2 R4 Y4 R4 Y4", "_2.5 R3 Y3 R3 Y3 R3", ["B3", "B3", "B3", "B3", "B3", "B3"], ["Y3", "Y3", "R3"]),
  frame("apps", "_2 Y2 _1 R2 _4 B2 _1 M2", "_1 M4 W4 M4 W4 M2", "_2 M4 M4 M4 M4", ["Y3", "R3", "Y3", "R3"], ["B3", "R3", "B3", "R3"]),
  frame("compose", "_3 M4 _1 Y4 _1 R2 _1 G2", "_2 M4 Y4 M4 Y4", "_1.5 Y4 Y3 M4 Y3 R3", ["M4", "M4"], ["Y3", "Y3", "Y3", "W3", "W3", "W3"]),
  frame("assistant", "_4 Y4 _3 G4", "_1 M4 M4 M4 M4 M2", "_2 M4 W3 M4 W3 M2", ["B3", "M4", "B3", "M4", "B3"], ["Y3", "Y3", "Y3"]),
  // seven green studs for the seven backups
  frame("history", "_4 R3 _5 B3", "_6.5 G1 G1 G1 G1 G1 G1 G1", "_2.5 R3 Y3 B3 Y3 R3", ["R3", "B3", "R3", "B3", "R3"], ["B3", "R3", "B3", "R3", "B3"]),
  frame("local", "_3 W3 _2 G2 _2 W3", "_1 M4 M4 M4 M4 M2", "_2 M4 M4 M4 M4", ["M4", "M4", "M4", "M4"], ["M4", "M4", "M4", "M4"]),
  { ...LOGO, id: "install" },
];

export const BRICKS = buildInventory(FORMATIONS);
export const POSES = assignPoses(FORMATIONS, BRICKS);

/** Which side of the screen the board takes, 0 left or 1 right, and the page's colour. Text goes on the other side. */
export type Look = { side: 0 | 1; bg: string };
export const LOOKS: Look[] = [
  { side: 1, bg: "#ebf2fc" }, // logo
  { side: 1, bg: "#ebf2fc" }, // home
  { side: 0, bg: "#eef7e6" }, // make
  { side: 1, bg: "#fdf6e3" }, // research
  { side: 0, bg: "#fcefea" }, // apps
  { side: 1, bg: "#eaf5ef" }, // compose
  { side: 0, bg: "#e9f4f8" }, // assistant
  { side: 1, bg: "#fcf2e6" }, // history
  { side: 0, bg: "#eff5e9" }, // local
  { side: 1, bg: "#ebf2fc" }, // waitlist
];
