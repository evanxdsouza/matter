// Matter's visual language: a block's colour says what it does, and an app's cover is its own
// layout seen from above, drawn in those colours.
import type { CSSProperties } from "react";
import type { Graph, Manifest } from "@matter/protocol";
import { packages } from "./builtins";
import { shelf } from "./install";
import { nameOf } from "./simple";

type Look = Pick<Manifest, "kind" | "entry" | "ui">;
const handlerOf = (m: Look) => (m.entry.type === "builtin" ? m.entry.handler : "declarative");

const INPUTS = ["input", "form", "recordSelector", "button", "tasks"];
// Blocks with a lot to show take the room in their region; the rest are only as tall as they need.
const FILLS = ["sources", "pdfViewer", "notes", "notesBySource", "tasks", "citations", "table", "recordDetail", "declarative", "textView", "textEditor", "itemList"];

// A component that draws a chart, a table or a page is there to be looked at, whatever it works out.
const shows = (m: Look) => m.kind === "component" && /"type":"(chart|table|markdown|code)"/.test(JSON.stringify(m.ui ?? null));

/** Blue holds data, yellow works on it, red changes it; on screen, sky takes input and green shows. */
export const tintOf = (m: Look | undefined) => {
  if (!m) return "var(--grey)";
  const handler = handlerOf(m);
  if (m.kind === "data" || handler === "sources") return "var(--blue)";
  if (m.kind === "action") return "var(--red)";
  if (m.kind === "view" && !handler.startsWith("notes")) return INPUTS.includes(handler) ? "var(--sky)" : "var(--green)";
  return shows(m) ? "var(--green)" : "var(--yellow)";
};
// One that only asks a question or gives a figure is as tall as it needs to be.
export const fills = (m: Look | undefined) => !!m && (m.kind === "component" ? shows(m) || /"type":"(list|image|block)"/.test(JSON.stringify(m.ui ?? null)) : FILLS.includes(handlerOf(m)));
export const tint = (c: string) => ({ "--c": c }) as CSSProperties;

export const Brick = ({ of }: { of: Look | undefined }) => <span className="brick" style={tint(tintOf(of))} aria-hidden />;

// A template can show a component before it's installed.
const known = (ref = "") => packages.get(ref) ?? shelf.get(ref);

const COLS = 12;
const ROWS = 7;
type Plate = { id: string; x: number; y: number; w: number; h: number };

/** The app's panels as plates on a 12 × 7 stud baseplate, in the places they have on screen. */
export const plates = (graph: Pick<Graph, "instances" | "layout">): Plate[] => {
  const inRegion = (r: string) => graph.layout.panels.filter((p) => p.region === r).map((p) => p.instance);
  const [left, main, right, bottom] = [inRegion("left"), inRegion("main"), inRegion("right"), inRegion("bottom")];
  const center = main.length + bottom.length > 0;
  const side = center ? 3 : left.length && right.length ? COLS / 2 : COLS;
  const x = left.length ? side : 0;
  const w = COLS - x - (right.length ? side : 0);
  const split = main.length && bottom.length ? 5 : main.length ? ROWS : 0;

  const stack = (ids: string[], at: number, y: number, width: number, height: number) => {
    const shown = ids.slice(0, height);
    const look = (id: string) => known(graph.instances[id]?.package);
    const big = shown.filter((id) => fills(look(id)));
    // A form is a few fields tall, when there's room for it.
    const rows = shown.map((id) => { const m = look(id); return m && handlerOf(m) === "form" ? 3 : 1; });
    const fits = rows.reduce((a, b) => a + b, 0) <= height;
    const spare = height - (fits ? rows.reduce((a, b) => a + b, 0) : shown.length);
    let top = y;
    return shown.map((id, i): Plate => {
      const nth = big.indexOf(id);
      const h = nth < 0 ? (fits ? rows[i]! : 1) : 1 + Math.floor(spare / big.length) + (nth < spare % big.length ? 1 : 0);
      top += h;
      return { id, x: at, y: top - h, w: width, h };
    });
  };
  return [...stack(left, 0, 0, side, ROWS), ...stack(main, x, 0, w, split), ...stack(bottom, x, split, w, ROWS - split), ...stack(right, COLS - side, 0, side, ROWS)];
};

export const Cover = ({ graph, named }: { graph?: Pick<Graph, "instances" | "layout">; named?: boolean }) => (
  <span className="cover" aria-hidden>
    <span className="cover-plates">
      {graph && plates(graph).map((p, i) => (
        <span
          key={p.id}
          className="plate"
          style={{ ...tint(tintOf(known(graph.instances[p.id]?.package))), "--x": p.x, "--y": p.y, "--w": p.w, "--h": p.h, "--i": i } as CSSProperties}
        >
          {named && <b>{nameOf(graph, p.id)}</b>}
        </span>
      ))}
    </span>
  </span>
);
