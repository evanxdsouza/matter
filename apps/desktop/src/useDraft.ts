// The one draft an app has. Editing in the app and composing its graph are two views of it, so
// going from one to the other loses nothing, and both save the same way.
import { useEffect, useMemo, useState } from "react";
import type { Graph } from "@matter/protocol";
import { describeGrant, type PatchOp, type Revision } from "@matter/runtime";
import { useSession } from "./AppView";
import { packages } from "./builtins";
import { draftOf, NO_STEPS, prepareProposal, saveDraft, stepBack, stepForward, stepOn, type Steps } from "./draft";
import { errorText, isHostError, revisionStore } from "./host";

// By saved version, and kept while Matter is open, so looking at another app doesn't throw work away.
// shortcut: gone when Matter quits, keep them in the host beside Workshop drafts if people ask.
const kept = new Map<string, Steps>();

export const useDraft = (head: Revision) => {
  const [steps, setSteps] = useState<Steps>(() => kept.get(head.id) ?? NO_STEPS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void (steps.done.length ? kept.set(head.id, steps) : kept.delete(head.id)), [head.id, steps]);

  const draft = useMemo(() => draftOf(head.graph, steps.done.flat(), packages), [head, steps]);
  const errors = draft.diagnostics.filter((d) => d.severity === "error");

  /** One call is one thing the person did, and one Undo takes it back. */
  const push = (ops: PatchOp[]) => {
    if (!ops.length) return false;
    const next = stepOn(steps, ops);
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
  const undo = () => {
    setError(null);
    setSteps(stepBack);
  };
  const redo = () => setSteps(stepForward);
  const discard = () => {
    setError(null);
    setSteps(NO_STEPS);
  };
  const save = async (): Promise<Revision | null> => {
    setSaving(true);
    setError(null);
    try {
      const r = await saveDraft(revisionStore, packages, head, steps.done.flat(), `changed ${steps.done.length} thing${steps.done.length > 1 ? "s" : ""}`);
      if (r.ok) {
        discard();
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
  return { head, ...draft, errors, count: steps.done.length, ops: steps.done, canRedo: steps.undone.length > 0, saving, error, setError, push, fits, connect, undo, redo, discard, save };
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
