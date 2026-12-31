import type { Graph, Region } from "@matter/protocol";

export const REGIONS: Region[] = ["left", "main", "right", "bottom"];

// Panels grouped by region, in layout order. A region may hold several blocks (stacked).
export const panelsByRegion = (graph: Graph) => {
  const out = new Map<Region, string[]>();
  for (const p of graph.layout.panels) out.set(p.region, [...(out.get(p.region) ?? []), p.instance]);
  return out;
};

// CSS grid for whichever regions are in use, so empty regions take no space.
export const gridFor = (used: ReadonlySet<Region>, sizes: Graph["layout"]["sizes"] = {}) => {
  const center = used.has("main") || used.has("bottom");
  const centerRows = used.has("main") && used.has("bottom") ? ["main", "bottom"] : used.has("main") ? ["main"] : ["bottom"];
  const rows = center ? centerRows.length : 1;
  const columns: { area: string[]; size: string }[] = [];
  if (used.has("left")) columns.push({ area: Array(rows).fill("left"), size: center ? (sizes.left ? `${sizes.left}px` : "minmax(180px, 240px)") : "1fr" });
  if (center) columns.push({ area: centerRows, size: "minmax(300px, 1fr)" });
  if (used.has("right")) columns.push({ area: Array(rows).fill("right"), size: center ? (sizes.right ? `${sizes.right}px` : "minmax(220px, 320px)") : "1fr" });
  return {
    gridTemplateColumns: columns.map((c) => c.size).join(" "),
    gridTemplateRows: rows === 2 ? `minmax(0, 1fr) minmax(150px, ${sizes.bottom ?? 30}%)` : "minmax(0, 1fr)",
    gridTemplateAreas: Array.from({ length: rows }, (_, i) => `"${columns.map((c) => c.area[i]).join(" ")}"`).join(" "),
  };
};
