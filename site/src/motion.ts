import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import { useGSAP } from "@gsap/react";
import { useEffect, useRef, type RefObject } from "react";
import { COLS, FORMATIONS, isStorey, LOOKS, POSES, ROWS, type Pose } from "./formations";
import type { Live } from "./live/main";
import { brickVars } from "./Stage";

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText);

const HOP = 0.5; // each half of a brick's flight, in timeline seconds
const SCATTER = 0.35; // how far apart bricks leave
const SEG = SCATTER + 2 * HOP; // one scene change
const CATCH_UP = 0.9; // seconds the picture takes to catch up with the scroll
const UNFOLD = 1.5; // seconds the logo takes to become the first window's frame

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
      const scenes = gsap.utils.toArray<HTMLElement>("[data-scene]");
      const loose = gsap.utils.toArray<HTMLElement>("[data-loose]");
      const board = root.current!.querySelector<HTMLElement>("[data-board]")!;
      const win = root.current!.querySelector<HTMLElement>("[data-app]")!;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const rand = seeded(7);
      const homes = loose.map(() => looseSpot(rand));
      const spots = LOOKS.map(() => homes.map((h) => drift(h, rand)));
      gsap.set(root.current, { "--scene": LOOKS[0].bg });
      gsap.set(board, { "--side": LOOKS[0].side });
      loose.forEach((el, j) => gsap.set(el, spots[0][j]));

      const tl = gsap.timeline({ paused: true, defaults: { immediateRender: false } });
      // Picture 0 is the logo and has no section: the hero starts from it, so section i shows picture i + 1.
      for (let i = 1; i < LOOKS.length; i++) {
        const at = (i - 1) * SEG;
        const [a, b] = [LOOKS[i - 1], LOOKS[i]];
        rebuild(tl, bricks, POSES[i - 1], POSES[i], at, rand);
        tl.fromTo(board, { "--side": a.side }, { "--side": b.side, duration: SEG, ease: "power2.inOut" }, at);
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
        let t = SEG;
        for (const [i, [start, end]] of spans.entries()) {
          if (reduce) {
            if (y >= (start + end) / 2) t = (i + 2) * SEG;
            continue;
          }
          if (y >= end) t = (i + 2) * SEG;
          else if (y > start) t = (i + 1 + (y - start) / (end - start)) * SEG;
        }
        return t;
      };

      // The app's window stays up from the hero to the last section, and the bricks are rebuilt around it. It takes up
      // the next section as soon as the page is nearer to it: waiting for a stop leaves a hole while the page glides.
      const app = () => win.querySelector("iframe")!.contentWindow?.matterLive as Live | undefined;
      const leftToRight = (pick: (p: Pose) => boolean) =>
        POSES.map((poses) => bricks.filter((_, id) => pick(poses[id])).sort((p, q) => poses[+p.dataset.brick!].x - poses[+q.dataset.brick!].x));
      const course = leftToRight((p) => p.y === 0);
      const storeys = leftToRight(isStorey);
      let live = -1;
      let landed = 0;
      let hops: gsap.core.Tween[] = [];
      // Set while the logo is being built on a fresh load: nothing else may move the bricks.
      let entrance: gsap.core.Tween | undefined;
      const still = { "--s": 1, "--dy": 0 };
      const cue = (t: number) => {
        const i = Math.round(t / SEG);
        const next = !entrance && i > 0 && i < LOOKS.length - 1 ? i : -1;
        app()?.setPlaying(wanted.current);
        if (next === live) return;
        if (live >= 0) {
          app()?.stop();
          for (const hop of hops) hop.kill(); // also the ones still waiting their turn
          hops = [];
          gsap.to([...storeys[live], ...course[live]], { ...still, duration: 0.2 });
        }
        live = app() ? next : -1;
        if (live >= 0) app()!.play(FORMATIONS[live].id);
        else delete win.dataset.open;
      };
      let heading = 0;
      sync.current = () => cue(heading);

      // Each run starts with the top bricks off, and the app earns them back.
      const open = (e: Event) => {
        if (live < 0 || (e as CustomEvent<string>).detail !== FORMATIONS[live].id) return;
        win.dataset.open = "";
        landed = 0;
        if (!reduce) hops = [gsap.to(storeys[live], { "--s": 0, "--dy": -1.2, duration: 0.3, ease: "power2.in", stagger: 0.05 })];
      };
      const beat = () => {
        if (live < 0 || reduce) return;
        const brick = storeys[live][landed++];
        if (brick) hops.push(gsap.fromTo(brick, { "--s": 1, "--dy": -3 }, { "--dy": 0, duration: 0.55, ease: "bounce.out" }));
        hops.push(gsap.to(course[live], { keyframes: { "--dy": [0, -0.28, 0] }, duration: 0.4, ease: "power1.inOut", stagger: 0.05, delay: brick ? 0.18 : 0 }));
      };
      const awake = () => sync.current();
      const events = { "matter:ready": open, "matter:beat": beat, "matter:awake": awake };
      for (const [name, heard] of Object.entries(events)) window.addEventListener(name, heard);

      const follow = (instant: boolean, duration = CATCH_UP) => {
        if (entrance && window.scrollY <= 10) return;
        entrance?.progress(1, true);
        entrance = undefined;
        heading = timeAt(window.scrollY);
        if (instant || reduce) tl.time(heading);
        else gsap.to(tl, { time: heading, duration, ease: "power2.out", overwrite: true });
        sync.current();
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

      const quiet = () => {
        for (const [name, heard] of Object.entries(events)) window.removeEventListener(name, heard);
      };
      if (reduce || window.scrollY > 10) return quiet;

      // On a fresh load at the top, the logo is built from the bottom row up, then comes apart into the app's frame.
      tl.time(0);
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
          onComplete: () =>
            void gsap.delayedCall(0.6, () => {
              if (!entrance) return; // scrolled past it already
              entrance = undefined;
              follow(false, UNFOLD);
            }),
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
      return quiet;
    },
    { scope: root },
  );
}
