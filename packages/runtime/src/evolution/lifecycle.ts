// Where a change to an app stands. Each phase says what is really happening, and only the moves
// listed here can happen, so the screen can't show progress that wasn't made.
export type Phase =
  | "requested" | "investigating" | "planning" | "building" | "testing" | "previewing" | "awaiting" | "applying" | "completed"
  | "clarifying" | "cancelled" | "rejected" | "failed" | "stale";

export const PHASES: Record<Phase, { means: string; next: readonly Phase[] }> = {
  requested: { means: "You've asked. Nothing has been looked at yet.", next: ["investigating", "cancelled"] },
  investigating: { means: "Reading how the app is put together, or looking through existing components.", next: ["planning", "cancelled", "failed"] },
  planning: { means: "The model has what it asked for and is deciding what to do next.", next: ["investigating", "building", "testing", "clarifying", "cancelled", "failed"] },
  building: { means: "A component was written and is being checked.", next: ["testing", "planning", "cancelled", "failed"] },
  testing: { means: "Tests are running: a component's own, or the whole changed app's.", next: ["planning", "previewing", "cancelled", "failed"] },
  previewing: { means: "Every test passed. The host is checking the exact change and working out what access it needs.", next: ["planning", "awaiting", "cancelled", "failed", "stale"] },
  awaiting: { means: "Ready for you to look at. Your app hasn't changed.", next: ["planning", "applying", "rejected", "cancelled", "stale"] },
  applying: { means: "You approved it, and the host is saving it in one go.", next: ["completed", "awaiting", "failed", "stale"] },
  completed: { means: "Saved. Your app now runs the new version.", next: [] },
  clarifying: { means: "Waiting for your answer to a question.", next: ["planning", "cancelled", "stale"] },
  cancelled: { means: "You stopped it. Your app hasn't changed.", next: [] },
  rejected: { means: "You turned it down. Your app hasn't changed.", next: [] },
  failed: { means: "It couldn't be done. Your app hasn't changed.", next: [] },
  stale: { means: "The app changed while this was being worked on, so it no longer fits. Your app is as you left it.", next: [] },
};

export const isOver = (p: Phase) => PHASES[p].next.length === 0;
export const isWorking = (p: Phase) => ["requested", "investigating", "planning", "building", "testing", "previewing", "applying"].includes(p);

export type Outcome = { name: string; ok: boolean; problems: string[] };
/** One thing that finished. `results` are what the tests really said. */
export type Happening = { at: number; phase: Phase; what: string; ok: boolean; results?: Outcome[] };
