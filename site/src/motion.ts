import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import { useGSAP } from "@gsap/react";
import type { RefObject } from "react";
import { COLS, POSES, ROWS, type Pose } from "./formations";
import { brickVars } from "./Stage";

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText);

const HOP = 0.5; // each half of a brick's flight, in timeline seconds
const SCATTER = 0.35; // how far apart bricks leave
const LABEL_FADE = 0.2;

// Seeded so the bricks take the same flight on every visit and every resize.
function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** Halfway point of a flight, pushed away from the stage centre so the picture comes apart. */
function apex(a: Pose, b: Pose, rand: () => number) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = mx - COLS / 2;
  const dy = my - ROWS / 2;
  const dist = Math.hypot(dx, dy) || 1;
  const push = 1 + rand() * 2;
  return {
    "--x": mx + (dx / dist) * push + (rand() - 0.5) * 2,
    "--y": my + (dy / dist) * push * 0.6 - 1 - rand() * 1.5,
    "--r": (rand() - 0.5) * 50,
  };
}

function rebuild(tl: gsap.core.Timeline, bricks: HTMLElement[], from: Pose[], to: Pose[], rand: () => number) {
  bricks.forEach((el, id) => {
    const [a0, b0] = [from[id], to[id]];
    if (a0.hidden && b0.hidden) return;
    // a brick coming out of the box rises straight up under its new spot
    const a = a0.hidden ? { ...a0, x: b0.x } : a0;
    const b = b0;
    const top = apex(a, b, rand);
    const start = rand() * SCATTER;
    tl.fromTo(el, { ...brickVars(a), "--r": 0 }, { ...top, duration: HOP, ease: "power1.out" }, start).fromTo(
      el,
      { ...top },
      { ...brickVars(b), "--r": 0, duration: HOP, ease: "power2.inOut" },
      start + HOP,
    );
  });
}

export function useStoryMotion(root: RefObject<HTMLElement | null>) {
  useGSAP(
    () => {
      const bricks = gsap.utils.toArray<HTMLElement>("[data-brick]");
      const layers = gsap.utils.toArray<HTMLElement>("[data-layer]");
      const scenes = gsap.utils.toArray<HTMLElement>("[data-scene]");
      const mm = gsap.matchMedia();

      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const rand = seeded(7);
        for (let i = 1; i < scenes.length; i++) {
          const tl = gsap.timeline({
            defaults: { immediateRender: false },
            scrollTrigger: { trigger: scenes[i], start: "top 90%", end: "top 50%", scrub: 0.6, fastScrollEnd: true },
          });
          tl.fromTo(layers[i - 1], { opacity: 1 }, { opacity: 0, duration: LABEL_FADE }, 0);
          rebuild(tl, bricks, POSES[i - 1], POSES[i], rand);
          tl.fromTo(layers[i], { opacity: 0 }, { opacity: 1, duration: LABEL_FADE }, SCATTER + 2 * HOP - LABEL_FADE);
        }

        // On a fresh load at the top, the logo is built from the bottom row up.
        if (window.scrollY > 10) return;
        const logo = bricks
          .filter((_, id) => !POSES[0][id].hidden)
          .sort((p, q) => POSES[0][+q.dataset.brick!].y - POSES[0][+p.dataset.brick!].y);
        const homeY = (el: HTMLElement) => POSES[0][+el.dataset.brick!].y;
        gsap.fromTo(logo, { "--y": (_: number, el: HTMLElement) => homeY(el) - 3, opacity: 0 }, {
          "--y": (_: number, el: HTMLElement) => homeY(el),
          opacity: 1,
          duration: 0.6,
          ease: "power3.out",
          stagger: 0.035,
          delay: 0.15,
        });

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
      });

      // Reduced motion: each scene swaps its picture in place, nothing travels.
      mm.add("(prefers-reduced-motion: reduce)", () => {
        scenes.forEach((scene, i) =>
          ScrollTrigger.create({
            trigger: scene,
            start: "top 60%",
            end: "bottom 60%",
            onToggle: (self) => {
              if (!self.isActive) return;
              bricks.forEach((el, id) => gsap.set(el, { ...brickVars(POSES[i][id]), "--r": 0 }));
              layers.forEach((layer, k) => gsap.set(layer, { opacity: k === i ? 1 : 0 }));
            },
          }),
        );
      });
    },
    { scope: root },
  );
}
