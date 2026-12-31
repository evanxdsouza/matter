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
});

describe("panelsByRegion", () => {
  it("stacks two blocks placed in one region", () => {
    const g = researchKit();
    g.layout.panels.push({ instance: "tasks", region: "right" });
    g.layout.panels = g.layout.panels.filter((p, i) => !(p.instance === "tasks" && i === 3));
    expect(panelsByRegion(g).get("right")).toEqual(["notes", "tasks"]);
  });
});
