import { describe, expect, it } from "vitest";
import { COLS, FORMATIONS, isStorey, LOOKS, POSES, parseRows, WINDOW } from "./formations";

describe("stage formations", () => {
  it("never puts two bricks on the same stud", () => {
    for (const f of FORMATIONS) {
      const taken = new Set<string>();
      for (const p of parseRows(f.rows))
        for (let s = 0; s < p.len; s++) {
          const cell = `${p.y}:${p.x + s}`;
          expect(taken.has(cell), `${f.id} doubles up at ${cell}`).toBe(false);
          taken.add(cell);
        }
    }
  });

  it("gives every placement exactly one visible brick", () => {
    FORMATIONS.forEach((f, i) => {
      const visible = POSES[i].filter((p) => !p.hidden);
      expect(visible).toHaveLength(parseRows(f.rows).length);
      for (const p of visible) expect(p.x).toBeLessThanOrEqual(COLS);
    });
  });

  it("reuses logo bricks in the scene after it", () => {
    const logo = new Set(POSES[0].flatMap((p, id) => (p.hidden ? [] : [id])));
    const reused = POSES[1].filter((p, id) => !p.hidden && logo.has(id));
    expect(reused.length).toBeGreaterThan(5);
  });

  it("has a side and a colour for every picture", () => {
    expect(LOOKS).toHaveLength(FORMATIONS.length);
  });

  it("keeps the app's window clear of bricks, apart from the walls behind its edges", () => {
    for (const f of FORMATIONS.slice(1, -1))
      for (const p of parseRows(f.rows))
        if (p.y >= WINDOW.top && p.y <= WINDOW.bottom) expect(p.x === 0 || p.x + p.len === COLS, `${f.id} row ${p.y}`).toBe(true);
  });

  it("gives every section with the app bricks to land", () => {
    for (const [i, f] of FORMATIONS.entries()) {
      if (i === 0 || i === FORMATIONS.length - 1) continue;
      expect(POSES[i].filter(isStorey).length).toBeGreaterThan(1);
    }
  });

  it("rejects a row that runs off the stage", () => {
    expect(() => parseRows({ 0: "M4 M4 M4 M4 M4 M4" })).toThrow(/past the 20-stud stage/);
  });
});
