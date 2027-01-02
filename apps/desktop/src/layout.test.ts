import { describe, expect, it } from "vitest";
import type { Region } from "@matter/protocol";
import { gridFor, panelsByRegion } from "./layout";
import { researchKit } from "./testing";

const grid = (...r: Region[]) => gridFor(new Set(r));

describe("gridFor", () => {
  it("lays out the full research kit as three columns over two rows", () => {
    expect(grid("left", "main", "right", "bottom").gridTemplateAreas).toBe(`"left main right" "left bottom right"`);
  });

  it("drops regions nobody uses", () => {
    expect(grid("left", "main")).toMatchObject({ gridTemplateAreas: `"left main"`, gridTemplateRows: "minmax(0, 1fr)" });
    expect(grid("bottom", "right").gridTemplateAreas).toBe(`"bottom right"`);
  });

  it("lets side panels fill the window when there is no centre", () => {
    expect(grid("left", "right")).toMatchObject({ gridTemplateAreas: `"left right"`, gridTemplateColumns: "1fr 1fr" });
  });

  it("uses each size someone set for its own side, and its own sizes for the rest", () => {
    const all = new Set<Region>(["left", "main", "right", "bottom"]);
    expect(gridFor(all, { left: 210, right: 330, bottom: 45 })).toMatchObject({ gridTemplateColumns: "210px minmax(300px, 1fr) 330px", gridTemplateRows: "minmax(0, 1fr) minmax(150px, 45%)" });
    expect(gridFor(all, { left: 210 })).toMatchObject({ gridTemplateColumns: "210px minmax(300px, 1fr) minmax(220px, 320px)", gridTemplateRows: "minmax(0, 1fr) minmax(150px, 30%)" });
    expect(gridFor(all).gridTemplateColumns).toBe("minmax(180px, 240px) minmax(300px, 1fr) minmax(220px, 320px)");
    expect(gridFor(new Set<Region>(["left", "right"]), { left: 210, right: 330 }).gridTemplateColumns).toBe("1fr 1fr");
  });
});

describe("panelsByRegion", () => {
  it("stacks two blocks placed in one region", () => {
    const g = researchKit();
    g.layout.panels.push({ instance: "tasks", region: "right" });
    g.layout.panels = g.layout.panels.filter((p, i) => !(p.instance === "tasks" && i === 3));
    expect(panelsByRegion(g).get("right")).toEqual(["notes", "tasks"]);
  });
});
