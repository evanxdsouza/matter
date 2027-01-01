import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import { useGSAP } from "@gsap/react";
import { useEffect, useRef, type RefObject } from "react";
import { buildDemo } from "./demos";
import { COLS, LOOKS, POSES, ROWS, type Pose } from "./formations";
import { brickVars } from "./Stage";

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText);

const HOP = 0.5; // each half of a brick's flight, in timeline seconds
const SCATTER = 0.35; // how far apart bricks leave
const SEG = SCATTER + 2 * HOP; // one scene change
const LABEL_FADE = 0.2;
const REWIND = 0.35; // seconds a demo gets to put its bricks back when the page moves on
const CATCH_UP = 0.9; // seconds the picture takes to catch up with the scroll

// Seeded so the bricks take the same flight on every visit and every resize.
function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Halfway point of a flight, pushed away from the board centre so the picture comes apart. */
function apex(a: Pose, b: Pose, rand: () => number) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = mx - COLS / 2;
  const dy = my - ROWS / 2;
  const dist = Math.hypot(dx, dy) || 1;
  const push = 0.8 + rand() * 1.4;
  return {
    "--x": mx + (dx / dist) * push + (rand() - 0.5),
    "--y": my + (dy / dist) * push * 0.5 - 0.6 - rand() * 0.8,
    "--r": (rand() - 0.5) * 24,
  };
}

function rebuild(tl: gsap.core.Timeline, bricks: HTMLElement[], from: Pose[], to: Pose[], at: number, rand: () => number) {
  bricks.forEach((el, id) => {
    const [a0, b] = [from[id], to[id]];
    if (a0.hidden && b.hidden) return;
    // a brick coming out of the box rises straight up under its new spot
    const a = a0.hidden ? { ...a0, x: b.x } : a0;
    const top = apex(a, b, rand);
    const start = at + rand() * SCATTER;
    tl.fromTo(el, { ...brickVars(a), "--r": 0 }, { ...top, duration: HOP, ease: "power1.out" }, start).fromTo(
      el,
      { ...top },
      { ...brickVars(b), "--r": 0, duration: HOP, ease: "power2.inOut" },
      start + HOP,
    );
  });
}

/** Loose bricks frame the page: along the side margins or in bands above and below the content. */
function looseSpot(rand: () => number) {
  const edge = rand() < 0.55;
  return {
    "--ax": edge ? (rand() < 0.5 ? 1 + rand() * 5 : 93 + rand() * 4) : 4 + rand() * 90,
    "--ay": edge ? 14 + rand() * 76 : rand() < 0.5 ? 13 + rand() * 4 : 88 + rand() * 6,
    "--ar": (rand() - 0.5) * 30,
  };
}

/** A small step away from a loose brick's home, so the frame shifts without whirling. */
function drift(home: ReturnType<typeof looseSpot>, rand: () => number) {
  return {
    "--ax": home["--ax"] + (rand() - 0.5) * 3,
    "--ay": home["--ay"] + (rand() - 0.5) * 4,
    "--ar": home["--ar"] + (rand() - 0.5) * 16,
  };
}

/**
 * One paused timeline holds every scene change, and the scroll position picks a time on it.
 * A single playhead can't render scenes out of order, however fast the page is flung.
 */
export function useStoryMotion(root: RefObject<HTMLElement | null>, playing: boolean) {
  const wanted = useRef(playing);
  const sync = useRef(() => {});
  useEffect(() => {
    wanted.current = playing;
    sync.current();
  }, [playing]);

  useGSAP(
    () => {
      const bricks = gsap.utils.toArray<HTMLElement>("[data-brick]");
      const layers = gsap.utils.toArray<HTMLElement>("[data-layer]");
      const scenes = gsap.utils.toArray<HTMLElement>("[data-scene]");
      const loose = gsap.utils.toArray<HTMLElement>("[data-loose]");
      const board = root.current!.querySelector<HTMLElement>("[data-board]")!;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const rand = seeded(7);
      const homes = loose.map(() => looseSpot(rand));
      const spots = LOOKS.map(() => homes.map((h) => drift(h, rand)));
      gsap.set(root.current, { "--scene": LOOKS[0].bg });
      gsap.set(board, { "--side": LOOKS[0].side, "--lift": LOOKS[0].lift });
      loose.forEach((el, j) => gsap.set(el, spots[0][j]));

      const tl = gsap.timeline({ paused: true, defaults: { immediateRender: false } });
      for (let i = 1; i < scenes.length; i++) {
        const at = (i - 1) * SEG;
        const [a, b] = [LOOKS[i - 1], LOOKS[i]];
        tl.fromTo(layers[i - 1], { opacity: 1 }, { opacity: 0, duration: LABEL_FADE }, at);
        rebuild(tl, bricks, POSES[i - 1], POSES[i], at, rand);
        tl.fromTo(layers[i], { opacity: 0 }, { opacity: 1, duration: LABEL_FADE }, at + SEG - LABEL_FADE);
        tl.fromTo(board, { "--side": a.side, "--lift": a.lift }, { "--side": b.side, "--lift": b.lift, duration: SEG, ease: "power2.inOut" }, at);
        tl.fromTo(root.current, { "--scene": a.bg }, { "--scene": b.bg, duration: SEG, ease: "none" }, at);
        loose.forEach((el, j) =>
          tl.fromTo(el, spots[i - 1][j], { ...spots[i][j], duration: SEG * 0.85, ease: "power2.inOut" }, at + rand() * SEG * 0.15),
        );
      }

      // Each change runs while its scene's top climbs from 90% to 50% of the screen.
      let spans: [number, number][] = [];
      const measure = () => {
        spans = scenes.slice(1).map((s) => {
          const top = s.getBoundingClientRect().top + window.scrollY;
          return [top - innerHeight * 0.9, top - innerHeight * 0.5];
        });
      };
      const timeAt = (y: number) => {
        let t = 0;
        for (const [i, [start, end]] of spans.entries()) {
          if (reduce) {
            if (y >= (start + end) / 2) t = (i + 1) * SEG;
            continue;
          }
          if (y >= end) t = (i + 1) * SEG;
          else if (y > start) t = (i + (y - start) / (end - start)) * SEG;
        }
        return t;
      };

      const demos = LOOKS.map((_, i) => buildDemo(gsap.timeline({ id: `demo-${i}`, paused: true, repeat: -1 }), i, board));
      const casts = gsap.utils.toArray<HTMLElement>("[data-demo]");
      let live = -1;
      let entrance: gsap.core.Tween | undefined;
      // A demo runs only while its picture stands still, and rewinds the moment the page moves on.
      const cue = (t: number) => {
        const i = Math.round(t / SEG);
        const next = Math.abs(t - i * SEG) < 0.001 ? i : -1;
        if (next !== live && live >= 0) {
          casts[live].hidden = true; // only the picture's own bricks are seen going back
          gsap.to(demos[live].pause(), { time: 0, duration: REWIND, ease: "none", overwrite: true });
        }
        live = next;
        if (live < 0 || tl.time() !== t || entrance?.isActive()) return;
        gsap.killTweensOf(demos[live]);
        casts[live].hidden = false;
        demos[live].paused(!wanted.current);
      };
      sync.current = () => cue(tl.time());

      const follow = (instant: boolean) => {
        const t = timeAt(window.scrollY);
        if (t > 0) entrance?.progress(1);
        if (instant || reduce) tl.time(t);
        else gsap.to(tl, { time: t, duration: CATCH_UP, ease: "power2.out", overwrite: true, onComplete: () => sync.current() });
        cue(t);
      };
      measure();
      follow(true);
      ScrollTrigger.create({
        start: 0,
        end: "max",
        onUpdate: () => follow(false),
        onRefresh: () => {
          measure();
          follow(true);
        },
      });

      if (reduce || window.scrollY > 10) return;

      // On a fresh load at the top, the logo is built from the bottom row up.
      const logo = bricks
        .filter((_, id) => !POSES[0][id].hidden)
        .sort((p, q) => POSES[0][+q.dataset.brick!].y - POSES[0][+p.dataset.brick!].y);
      const homeY = (el: HTMLElement) => POSES[0][+el.dataset.brick!].y;
      entrance = gsap.fromTo(
        logo,
        { "--y": (_: number, el: HTMLElement) => homeY(el) - 3, opacity: 0 },
        {
          "--y": (_: number, el: HTMLElement) => homeY(el),
          opacity: 1,
          duration: 0.6,
          ease: "power3.out",
          stagger: 0.035,
          delay: 0.15,
          onComplete: () => sync.current(),
        },
      );
      gsap.from(loose, { opacity: 0, duration: 0.5, ease: "power2.out", stagger: 0.03, delay: 0.5 });

      document.fonts.ready.then(() => {
        const title = root.current?.querySelector("[data-hero-title]");
        if (!title) return;
        const split = new SplitText(title, { type: "lines", mask: "lines" });
        gsap.from(split.lines, {
          yPercent: 100,
          duration: 0.8,
          ease: "power4.out",
          stagger: 0.1,
          onComplete: () => split.revert(),
        });
        ScrollTrigger.refresh();
      });
    },
    { scope: root },
  );
}
