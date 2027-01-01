// The desktop app itself, on sample data, acting out one section of the site at a time.
// The site loads this page in a frame (LiveApp.tsx) and tells it which section is showing.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "../../../apps/desktop/src/styles.css";
import "./live.css";
import { App } from "../../../apps/desktop/src/App";
import { templates } from "../../../apps/desktop/src/templates";
import { freshWorld } from "./world";
import { LIVE } from "./scenes";
import { movedOn, takes } from "./hand";

export type Live = { play: (id: string) => void; stop: () => void; setPlaying: (on: boolean) => void };
declare global {
  interface Window {
    matterLive?: Live;
  }
}

// The app remembers things between visits. This page shares the site's storage and must leave nothing in it.
const memory = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  value: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v), removeItem: (k: string) => void memory.delete(k) },
});
// Nor may it take the reader's keyboard or scroll the page around it: the browser would do both through the frame.
HTMLElement.prototype.focus = () => {};
Element.prototype.scrollIntoView = function () {
  for (let box = this.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const [me, view] = [this.getBoundingClientRect(), box.getBoundingClientRect()];
    if (me.bottom > view.bottom) box.scrollTop += me.bottom - view.bottom + 12;
    else if (me.top < view.top) box.scrollTop -= view.top - me.top + 12;
  }
};

const stage = document.getElementById("root")!;
const root = createRoot(stage);
const lights = (
  <div className="lights" aria-hidden="true">
    {["#ff5f57", "#febc2e", "#28c840"].map((c) => <i key={c} style={{ "--c": c } as React.CSSProperties} />)}
  </div>
);

let playing = true;
let take: ReturnType<typeof takes> | undefined;
let runs = 0;
// A Mac being filled for a demo that was called off finishes first, so it never spills into the next one.
let filling: Promise<unknown> = Promise.resolve();

const perform = async (id: string) => {
  const { before, act } = LIVE[id]!;
  for (;;) {
    take?.end();
    const mine = (take = takes(() => playing));
    stage.dataset.away = "";
    await Promise.all([new Promise((done) => setTimeout(done, 250)), filling]);
    if (take !== mine) return;
    memory.clear();
    memory.set("matter.profile", JSON.stringify({ name: "Sam", email: "" }));
    const filled = before(freshWorld());
    filling = filled.catch(() => undefined);
    const open = await filled;
    if (take !== mine) return;
    if (open) memory.set("matter.lastApp", open);
    // With a single app Matter opens straight into it, so a run that starts at home has none or several.
    // Drawn at once, or the demo finds the last run's app still there and clicks that.
    flushSync(() => root.render(<>{lights}<App key={++runs} templates={templates} /></>));
    await mine.hand.find(() => document.querySelector(".library, .shell .panel"));
    delete stage.dataset.away;
    window.parent.dispatchEvent(new CustomEvent("matter:ready", { detail: id }));
    await act(mine.hand);
  }
};

window.matterLive = {
  play: (id) =>
    void perform(id).catch((e: unknown) => {
      if (!movedOn(e)) console.error(`the ${id} demo stopped:`, e);
    }),
  stop: () => {
    take?.end();
    take = undefined;
  },
  setPlaying: (on) => (playing = on),
};
window.parent.dispatchEvent(new CustomEvent("matter:awake"));
