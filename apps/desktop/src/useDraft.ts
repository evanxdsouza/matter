// The one draft an app has. Editing in the app and composing its graph are two views of it, so
// going from one to the other loses nothing, and both save the same way.
import { useEffect, useMemo, useState } from "react";
import type { Graph } from "@matter/protocol";
import { applyPatch, describeGrant, type PatchOp, type Revision } from "@matter/runtime";
import { useSession } from "./AppView";
import { packages } from "./builtins";
import { draftOf, NO_STEPS, prepareProposal, saveDraft, stepBack, stepForward, stepOn, stepsAfter, type Steps } from "./draft";
import { appDraftHost, errorText, isHostError, revisionStore } from "./host";

// By app, so looking at another app doesn't throw work away. Each draft stays with the version it was
// made on, whatever the app has moved on to. The host has a copy for when Matter quits.
type Kept = { base: Revision; steps: Steps };
const kept = new Map<string, Kept>();

// One at a time, each writing the draft as it is by then: the host may finish two calls in either order.
let writing: Promise<unknown> = Promise.resolve();
const store = (appId: string) => {
  const written = writing.then(() => {
    const { base, steps } = kept.get(appId)!;
    return steps.done.length ? appDraftHost.save(appId, base.id, steps.done) : appDraftHost.remove(appId);
  });
  writing = written.catch(() => undefined); // whoever asked for this one hears about it
  return written;
};

const isSteps = (v: unknown): v is PatchOp[][] =>
  Array.isArray(v) && v.every((step) => Array.isArray(step) && step.every((op) => typeof op === "object" && op !== null && "op" in op));

/**
 * Brings back what was left unsaved in an app, before it's drawn. Says so if that can't be used. The
 * host's copy of it stays until there's a new draft to take its place.
 */
export const bringBack = async (appId: string): Promise<string | null> => {
  if (kept.has(appId)) return null;
  const left = await appDraftHost.get(appId);
  if (!left) return null;
  const base = await revisionStore.get(left.baseId);
  try {
    const done: unknown = JSON.parse(left.steps);
    if (base?.appId === appId && isSteps(done) && applyPatch(base.graph, done.flat()).ok) {
      kept.set(appId, { base, steps: { done, undone: [] } });
      return null;
    }
  } catch {
    // Not JSON, or a step with parts missing: unusable either way, and said below.
  }
  return "Changes you hadn't saved to this app can't be read, so they aren't here. The app itself is as you last saved it.";
};

/** `lasting` drafts are kept when Matter quits. One for an app that isn't made yet has nowhere to be kept. */
export const useDraft = (head: Revision, { lasting = false } = {}) => {
  // Read from the map each time: a save can finish after more was done, or after the person left.
  const now = (): Kept => {
    const mine = kept.get(head.appId);
    return mine && (mine.steps.done.length || mine.base.id === head.id) ? mine : { base: head, steps: NO_STEPS };
  };
  const [, redraw] = useState({});
  const keep = (next: Kept) => {
    kept.set(head.appId, next);
    redraw({});
    if (lasting) store(head.appId).catch((e) => setError(`These changes will be lost if Matter closes before you save: ${errorText(e)}`));
  };
  const setSteps = (steps: Steps) => keep({ ...now(), steps });
  const { base, steps } = now();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draft = useMemo(() => draftOf(base.graph, steps.done.flat(), packages), [base, steps]);
  const errors = draft.diagnostics.filter((d) => d.severity === "error");

  /** One call is one thing the person did, and one Undo takes it back. */
  const push = (ops: PatchOp[]) => {
    if (!ops.length) return false;
    const next = stepOn(now().steps, ops);
    setError(next ? null : "That's a lot of changes at once. Save these, then carry on.");
    if (next) setSteps(next);
    return !!next;
  };
  /** Whether the contracts allow a connection. Says why if they don't. */
  const fits = (from: string, to: string, instead: PatchOp[] = []) => {
    const tried = draftOf(draft.graph, [...instead, { op: "connect", from, to }], packages);
    const known = new Set(errors.map((d) => d.message));
    const why = tried.diagnostics.find((d) => d.severity === "error" && !known.has(d.message));
    if (!why) return true;
    setError(why.code === "GRAPH_CYCLE" ? "Can't connect those: they'd go round in a circle, each waiting for the other." : `Can't connect ${from} to ${to}: ${why.message}`);
    return false;
  };
  /** A bad connection never enters the draft. */
  const connect = (from: string, to: string, instead: PatchOp[] = []) => fits(from, to, instead) && push([...instead, { op: "connect", from, to }]);
  // What's being saved can't be taken back halfway.
  const undo = () => {
    if (saving) return;
    setError(null);
    setSteps(stepBack(now().steps));
  };
  const redo = () => setSteps(stepForward(now().steps));
  const discard = () => {
    if (saving) return;
    setError(null);
    keep({ base: head, steps: NO_STEPS });
  };
  /** The app moved on under this draft, and the person wants their changes on the version it's at now. */
  const moveUp = () => {
    setError(null);
    keep({ ...now(), base: head });
  };
  const save = async (): Promise<Revision | null> => {
    const { base: from, steps: { done } } = now();
    setSaving(true);
    setError(null);
    try {
      const r = await saveDraft(revisionStore, packages, from, done.flat(), `changed ${done.length} thing${done.length > 1 ? "s" : ""}`);
      if (r.ok) {
        keep({ base: r.revision, steps: stepsAfter(now().steps, done) });
        return r.revision;
      }
      setError(r.error);
    } catch (e) {
      setError(isHostError(e) && e.code === "GRANT_DENIED" ? "Not saved: what you added needs the access you declined." : errorText(e));
    } finally {
      setSaving(false);
    }
    return null;
  };
  return { head: base, latest: head, behind: base.id !== head.id, ...draft, errors, count: steps.done.length, ops: steps.done, canRedo: steps.undone.length > 0, saving, error, setError, push, fits, connect, undo, redo, discard, moveUp, save };
};
export type DraftTools = ReturnType<typeof useDraft>;

/** ⌘Z and ⇧⌘Z, except while typing, where they belong to the text. */
export const useUndoKeys = ({ undo, redo }: Pick<DraftTools, "undo" | "redo">) =>
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

/** What saving would newly allow, worded as the native prompt will word it. */
export const useNewAccess = ({ head, ops, errors }: DraftTools) => {
  const [access, setAccess] = useState<string[]>([]);
  const broken = errors.length > 0;
  useEffect(() => {
    let stale = false;
    if (!ops.length || broken) return setAccess([]);
    prepareProposal(revisionStore, packages, head, ops.flat(), "preview").then(
      ({ preview }) => !stale && setAccess(preview.newAccess.map((g) => describeGrant(head.appId, g) ?? g)),
      () => !stale && setAccess([]),
    );
    return () => void (stale = true);
  }, [head, ops, broken]);
  return access;
};

/**
 * Runs the draft as a preview: it reads what the saved app may read, and never writes or acts. It
 * restarts only when what runs has changed, so moving a panel keeps what's on it, and while the
 * draft has a problem the last one that worked stays up.
 */
export const usePreview = ({ graph, errors }: DraftTools, on = true) => {
  const [running, setRunning] = useState<Graph | null>(null);
  const key = JSON.stringify([graph.instances, graph.edges, graph.bindings]);
  const broken = errors.length > 0;
  useEffect(() => {
    if (!on) return setRunning(null);
    if (broken) return;
    const t = setTimeout(() => setRunning(graph), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the part of the graph that runs
  }, [key, broken, on]);
  const live = useSession(running, "preview");
  return { session: live && "session" in live ? live.session : null, error: live && "error" in live ? live.error : null };
};
