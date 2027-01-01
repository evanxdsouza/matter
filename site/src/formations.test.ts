import { describe, expect, it } from "vitest";
import { onWire } from "./demos";
import { BRICKS, COLS, FORMATIONS, LOOKS, POSES, parseRows } from "./formations";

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

  it("starts and ends a demo record on the blocks its wire joins", () => {
    for (const w of FORMATIONS.flatMap((f) => f.wires ?? [])) {
      expect(onWire(w, 0)).toEqual(w.from);
      expect(onWire(w, 1)).toEqual(w.to);
    }
  });

  it("rejects a row that runs off the stage", () => {
    expect(() => parseRows({ 0: "M4 M4 M4 M4 M4 M4" })).toThrow(/past the 20-stud stage/);
  });
});
