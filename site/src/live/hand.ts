// Whoever is using the app in the demo: a pointer that moves, clicks, types and drags on the real
// controls, and a camera that keeps what it's doing readable when the window is small.
export const WIDTH = 960;
export const HEIGHT = 592;

const GONE = new Error("the demo moved on");
const PATIENCE = 8000; // ms to wait for something that should be on screen

type Point = { x: number; y: number };
type Finder = () => Element | null | undefined;

const middle = (el: Element): Point => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

export const $ = (selector: string, text?: string): Finder => () =>
  text === undefined ? document.querySelector(selector) : [...document.querySelectorAll(selector)].find((el) => el.textContent!.trim().startsWith(text));

const pointer = document.createElement("div");
pointer.className = "hand";
pointer.innerHTML = `<svg viewBox="0 0 20 24"><path d="M2 2v17l4.6-4 3 6.6 3.4-1.5-3-6.4h6.3z" fill="#15171f" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

const camera = (() => {
  // The site's frame around this page. Opened on its own, the page has no frame and no camera.
  const frame = window.frameElement as HTMLElement | null;
  const box = frame?.parentElement;
  let at = { x: WIDTH / 2, y: HEIGHT / 2, zoom: 1 };
  const aim = (moving: boolean) => {
    if (!frame || !box) return;
    const fit = box.clientWidth / WIDTH;
    const scale = fit * at.zoom;
    const slide = (size: number, mid: number) => Math.min(0, Math.max((size * fit) - size * scale, (size * fit) / 2 - mid * scale));
    frame.style.transition = moving ? "" : "none";
    frame.style.transform = `translate(${slide(WIDTH, at.x)}px, ${slide(HEIGHT, at.y)}px) scale(${scale})`;
  };
  if (box) new ResizeObserver(() => aim(false)).observe(box);
  return {
    wide: (moving = true) => ((at = { x: WIDTH / 2, y: HEIGHT / 2, zoom: 1 }), aim(moving)),
    look: ({ x, y }: Point, zoom: number) => ((at = { x, y, zoom: box && box.clientWidth < 420 ? zoom * 1.7 : zoom }), aim(true)),
  };
})();

export type Take = ReturnType<typeof takes>["hand"];

/** One run of a demo. Everything it waits on stops for good once the page moves on. */
export const takes = (isPlaying: () => boolean) => {
  let over = false;
  let spot: Point = { x: WIDTH * 0.62, y: HEIGHT * 0.9 };
  if (!pointer.isConnected) document.body.append(pointer);

  const frame = () =>
    new Promise<number>((done, fail) => requestAnimationFrame((t) => (over ? fail(GONE) : done(t))));
  /** Calls `each` with 0 to 1 over `ms` of playing time. */
  const during = async (ms: number, each: (t: number) => void = () => {}) => {
    let spent = 0;
    let last = await frame();
    while (spent < ms) {
      const now = await frame();
      if (isPlaying()) spent += now - last;
      last = now;
      each(Math.min(1, spent / ms));
    }
  };
  const put = (p: Point) => {
    spot = p;
    pointer.style.translate = `${p.x}px ${p.y}px`;
  };
  const find = async (finder: Finder) => {
    const since = performance.now();
    for (;;) {
      const el = finder();
      if (el) return el as HTMLElement;
      if (performance.now() - since > PATIENCE) throw new Error(`the demo can't find ${finder}`);
      await frame();
    }
  };
  const glide = async (to: Point, ms = 650) => {
    const from = spot;
    await during(ms, (t) => put({ x: from.x + (to.x - from.x) * ease(t), y: from.y + (to.y - from.y) * ease(t) }));
  };
  const reach = async (finder: Finder, zoom: number) => {
    const el = await find(finder);
    el.scrollIntoView();
    const to = middle(el);
    camera.look(to, zoom);
    await glide(to);
    return el;
  };
  const press = async () => {
    pointer.dataset.down = "";
    await during(110);
    delete pointer.dataset.down;
  };
  const fire = (target: EventTarget, type: string, p: Point) =>
    target.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: p.x, clientY: p.y, button: 0, buttons: 1 }));
  // React listens for the native event but remembers the value it set, so go past its setter.
  const fill = (el: HTMLElement, value: string) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };

  const hand = {
    find,
    wait: (ms: number) => during(ms),
    wide: () => camera.wide(),
    /** Something worth a brick just happened. */
    beat: () => void window.parent.dispatchEvent(new CustomEvent("matter:beat")),
    async click(finder: Finder, zoom = 1.2) {
      const el = await reach(finder, zoom);
      await press();
      el.click();
      await during(250);
    },
    async type(finder: Finder, text: string, zoom = 1.35) {
      await reach(finder, zoom);
      await press();
      for (let n = 1; n <= text.length; n++) {
        // found again each time: the app may have drawn a new one
        fill(await find(finder), text.slice(0, n));
        await during(48);
      }
      await during(200);
    },
    /** A date or a choice, picked in one go. */
    async pick(finder: Finder, value: string, zoom = 1.35) {
      const el = await reach(finder, zoom);
      await press();
      fill(el, value);
      await during(350);
    },
    async drag(from: Finder, to: Finder, zoom = 1.2) {
      const el = await reach(from, zoom);
      const start = spot;
      fire(el, "pointerdown", start);
      fire(el, "mousedown", start);
      const target = await find(to);
      let end = start;
      const pull = (t: number) => {
        end = middle(target); // the canvas slides along when the pointer nears its edge
        put({ x: start.x + (end.x - start.x) * ease(t), y: start.y + (end.y - start.y) * ease(t) });
        fire(document, "pointermove", spot);
        fire(document, "mousemove", spot);
      };
      await during(1100, pull);
      await during(400, () => pull(1));
      fire(target, "pointerup", end);
      fire(target, "mouseup", end);
      await during(250);
    },
    /** Selects one line of the open PDF, as a mouse would. */
    async mark(line: string, zoom = 1.35) {
      const span = await find($(".textLayer span", line));
      const words = span.firstChild as Text;
      const r = span.getBoundingClientRect();
      camera.look(middle(span), zoom);
      await glide({ x: r.left, y: r.top + r.height / 2 });
      const range = document.createRange();
      await during(1000, (t) => {
        range.setStart(words, 0);
        range.setEnd(words, Math.round(words.length * t));
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        put({ x: r.left + r.width * t, y: r.top + r.height / 2 });
      });
      fire(span, "mouseup", spot);
      await during(300);
    },
  };

  camera.wide(false);
  put(spot);
  return { hand, end: () => void (over = true) };
};

export const movedOn = (e: unknown) => e === GONE;
