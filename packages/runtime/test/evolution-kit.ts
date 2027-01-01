// A stand-in for the desktop host's half of an evolution, and a model that says what it's told to.
// The real host's checks are tested in src-tauri (evolution.rs); this one keeps the same promises so
// the engine can be tested against them.
import { digest, expandGraph, validateGraph, validatePackage, type Graph, type Manifest } from "@matter/protocol";
import { hostGrants } from "../src/access.js";
import type { Block, EvolutionHost, HostChange, ModelReply, Step, Turn } from "../src/evolution/engine.js";
import { MemoryRevisionStore, type Revision } from "../src/store.js";

export const call = (name: string, input: unknown): Block => ({ type: "tool_use", id: crypto.randomUUID(), name, input });
export const says = (...content: Block[]): ModelReply => ({ content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", model: "scripted", usage: { input: 100, output: 10 }, cost: null });

type Line = Block | Block[] | ModelReply | ((history: readonly Turn[]) => Block | ModelReply);
/** Plays its lines in order, then repeats the last. `heard` is every conversation it was sent. */
export const script = (...lines: Line[]) => {
  const heard: Turn[][] = [];
  const step: Step = async (history) => {
    heard.push(structuredClone([...history]));
    const line = lines[Math.min(heard.length, lines.length) - 1]!;
    const r = typeof line === "function" ? line(history) : line;
    return Array.isArray(r) ? says(...r) : "content" in r && "stop_reason" in r ? (r as ModelReply) : says(r as Block);
  };
  return { step, heard, last: () => JSON.stringify(heard.at(-1)?.at(-1)) };
};

export const createEvolutionWorld = (builtIn: ReadonlyMap<string, Manifest>) => {
  const store = new MemoryRevisionStore();
  const packages = new Map(builtIn);
  const records: { id: string; change: HostChange; before: Graph; after: Graph }[] = [];
  const knobs = { allow: true, breakWhileSaving: false };
  const held = (app: string) => store.grants(app);

  const derive = async (c: HostChange) => {
    const head = await store.head(c.appId);
    if (!head || head.id !== c.baseId) throw { code: "REVISION_CONFLICT", message: "the app has a newer version" };
    const all = new Map(packages);
    for (const p of c.packages) {
      const ref = `${p.manifest.id}@${p.manifest.version}`;
      if ((await digest(p.manifest)) !== p.digest) throw { code: "INVALID", message: `${ref} isn't what its digest says` };
      const problems = validatePackage(p.manifest, all);
      if (problems.length) throw { code: "INVALID", message: problems[0]!.message };
      all.set(ref, p.manifest);
    }
    const v = validateGraph(c.graph, all);
    if (!v.ok) throw { code: "INVALID", message: v.diagnostics.find((d) => d.severity === "error")!.message };
    const grants = new Set(hostGrants(expandGraph(c.graph, all).graph, v.required.map((r) => `${r.instance}:${r.capability}`)));
    const had = await held(c.appId);
    const access = [...grants].filter((g) => g.startsWith("@") && !had.has(g));
    return { head, all, grants, report: { seal: await digest({ c, access }), access, drops: [...had].filter((g) => g.startsWith("@") && !grants.has(g)), installs: c.packages.map((p) => `${p.manifest.id}@${p.manifest.version}`), alsoUsed: [] } };
  };
  const host: EvolutionHost = {
    check: async (c) => (await derive(c)).report,
    async apply(c, seal) {
      const d = await derive(c);
      if (d.report.seal !== seal) throw { code: "SEAL_BROKEN", message: "this isn't what was approved" };
      if (d.report.access.length && !knobs.allow) throw { code: "GRANT_DENIED", message: "not allowed" };
      if (knobs.breakWhileSaving) throw { code: "STORAGE", message: "the disk is full" };
      const revision: Revision = { id: crypto.randomUUID(), appId: c.appId, parentId: d.head.id, graph: c.graph, digest: await digest(c.graph), author: "user", reason: c.summary, createdAt: new Date().toISOString() };
      await store.commit(revision, d.head.id, d.grants);
      for (const [k, m] of d.all) packages.set(k, m);
      records.push({ id: crypto.randomUUID(), change: c, before: d.head.graph, after: c.graph });
      return revision;
    },
  };
  /** Puts an app in place as if it had always been there, with the access it needs. */
  const settle = async (graph: Graph) => {
    const needed = validateGraph(graph, packages).required.map((r) => `${r.instance}:${r.capability}`);
    const head = await store.head(graph.appId);
    const rev: Revision = { id: crypto.randomUUID(), appId: graph.appId, parentId: head?.id ?? null, graph, digest: await digest(graph), author: "user", reason: "set up", createdAt: new Date().toISOString() };
    await store.commit(rev, head?.id ?? null, new Set(hostGrants(expandGraph(graph, packages).graph, needed)));
    return rev;
  };
  return { store, packages, host, records, knobs, settle, held };
};
