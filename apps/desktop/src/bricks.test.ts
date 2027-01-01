import { describe, expect, it } from "vitest";
import type { Region } from "@matter/protocol";
import { plates } from "./bricks";
import { researchKit } from "./testing";

const app = (...panels: [string, Region][]) => ({
  instances: Object.fromEntries(panels.map(([pkg], i) => [`b${i}`, { package: pkg }])),
  layout: { panels: panels.map(([, region], i) => ({ instance: `b${i}`, region })) },
});
const studs = (g: Parameters<typeof plates>[0]) => plates(g).map((p) => [p.x, p.y, p.w, p.h]);

describe("app covers", () => {
  it("puts the research kit's four blocks where they sit on screen, with no gaps", () => {
    expect(studs(researchKit())).toEqual([[0, 0, 3, 7], [3, 0, 6, 5], [3, 5, 6, 2], [9, 0, 3, 7]]);
  });

  it("gives small blocks one row and the table the rest", () => {
    expect(studs(app(["matter.search-input@1.0.0", "main"], ["matter.table@1.1.0", "main"]))).toEqual([[0, 0, 12, 1], [0, 1, 12, 6]]);
  });

  it("draws a form a few rows tall and leaves the rest of the baseplate bare", () => {
    expect(studs(app(["matter.select@1.0.0", "left"], ["matter.form@1.0.0", "left"]))).toEqual([[0, 0, 12, 1], [0, 1, 12, 3]]);
  });

  it("splits the plate in half when there is no centre", () => {
    expect(studs(app(["matter.table@1.1.0", "left"], ["matter.table@1.1.0", "right"]))).toEqual([[0, 0, 6, 7], [6, 0, 6, 7]]);
  });

  it("stays on the baseplate however many blocks are stacked", () => {
    const tall = plates(app(...Array.from({ length: 20 }, (): [string, Region] => ["matter.metric-card@1.0.0", "right"])));
    expect(Math.max(...tall.map((p) => p.y + p.h))).toBe(7);
  });

  it("an empty app is a bare baseplate", () => expect(plates(app())).toEqual([]));
});
