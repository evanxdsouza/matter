// The tutorial: a card that walks someone through one real change to the app they just made.
// Steps with `done` move on when the person does the thing; the rest have a Next button.
import { useEffect } from "react";
import { Icon } from "./icons";

export type Mode = "app" | "data" | "change" | "compose" | "history" | "catalogue" | "edition";
type Now = { mode: Mode; revision: number };
type Step = { id: string; title: string; text: string; done?: (now: Now, from: number) => boolean };

export const STEPS: Step[] = [
  { id: "app", title: "This is your app", text: "Each panel you see here is one block, and blocks can pass things to each other. You can rearrange all of it." },
  { id: "change", title: "Open Edit", text: "Edit is where you add things to your app, move them, connect them or take them away.", done: (now) => now.mode === "change" },
  { id: "add", title: "Add something", text: "Pick any block on the right, or type a few words under Note and press Add. Then press Save at the top.", done: (now, from) => now.revision > from },
  { id: "history", title: "You changed your app", text: "Every save is kept. Open History to see them, and go back to any one.", done: (now) => now.mode === "history" },
  { id: "done", title: "That's all you need", text: "If your app keeps lists, they're in Data too. To make a block of your own, go to All apps and open the workshop. Start this tutorial again any time from the sidebar." },
];

/** The step to show now: the same one, or the next if the person just did what it asked. */
export const stepAfter = (step: number, now: Now, from: number) => (STEPS[step]?.done?.(now, from) ? step + 1 : step);

type Props = { step: number; from: number; now: Now; onStep: (step: number) => void; onEnd: () => void };

export const Tour = ({ step, from, now, onStep, onEnd }: Props) => {
  const next = stepAfter(step, now, from);
  useEffect(() => {
    if (next !== step) onStep(next);
  }, [next, step, onStep]);

  const { title, text, done } = STEPS[step]!;
  const last = step === STEPS.length - 1;
  return (
    <section className="tour" aria-label="Tutorial">
      <button className="icon-button" onClick={onEnd} aria-label="Close tutorial"><Icon name="close" /></button>
      <div role="status">
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      <footer>
        <span className="tour-studs" role="img" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          {STEPS.map((s, i) => <i key={s.id} className={i <= step ? "on" : ""} />)}
        </span>
        {last ? <button className="primary" onClick={onEnd}>Finish</button> : !done && <button className="primary" onClick={() => onStep(step + 1)}>Next</button>}
      </footer>
    </section>
  );
};
