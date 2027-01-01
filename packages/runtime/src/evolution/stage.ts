// The changed app, run on a bench. It gets sample answers in place of the web, files, lists and the
// model, and every write is refused, so nothing it does here reaches anything real. The app as it is
// now runs beside it: whatever the change didn't touch has to come out the same.
import { collectionTarget, expandGraph, packageRef, type Graph, type PackageIndex, type SchemaDefinition } from "@matter/protocol";
import { runQuery } from "../query.js";
import { createSession, type HostAdapter, type Session } from "../session.js";
import { recordedHost, same, type TestKit } from "../testing.js";
import type { Outcome } from "./lifecycle.js";

export type Act = { do: "set" | "press" | "change"; at: string; value?: unknown };
export type AppCheck = {
  name: string;
  host?: Parameters<typeof recordedHost>[0];
  lists?: Record<string, Record<string, unknown>[]>;
  act?: Act[];
  expect: Record<string, unknown>;
  error?: string;
};
export type StageKit = Omit<TestKit, "packages" | "schema"> & { schemas: ReadonlyMap<string, SchemaDefinition>; pins: ReadonlyMap<string, string> };

const CHECK_MS = 20_000;

export const benchHost = (graph: Graph, sample: Pick<AppCheck, "host" | "lists">, kit: StageKit): HostAdapter => {
  const schema = (ref: string) => kit.schemas.get(ref);
  const noWrites = () => Promise.reject({ code: "SIMULATED", message: "a trial run never changes your lists" });
  return {
    ...recordedHost(sample.host ?? [], { sandbox: kit.sandbox, schema }),
    create: noWrites,
    update: noWrites,
    remove: noWrites,
    async query(_instance, local, q) {
      const pin = kit.pins.get(local);
      const doc = pin && schema(pin);
      if (!doc) throw { code: "COLLECTION_UNINITIALIZED", message: `${local} has no records yet` };
      const [owner, id] = collectionTarget(graph, local);
      const rows = (sample.lists?.[local] ?? []).map((values, i) => ({ record: { id: `sample${i + 1}`, version: 1, values }, created: i, updated: i }));
      return { collection: { owner, id, schema: packageRef(doc) }, ...runQuery(rows, q ?? {}, doc), ...(q?.offset ? { offset: q.offset } : {}) };
    },
  };
};

const split = (at: string): [string, string] => [at.slice(0, at.lastIndexOf(".")), at.slice(at.lastIndexOf(".") + 1)];

/** Does what a person would do, in order. Returns what didn't work. */
export const actOut = async (session: Session, acts: readonly Act[]): Promise<string[]> => {
  const problems: string[] = [];
  for (const a of acts) {
    const [block, name] = split(a.at);
    if (!session.has(block)) return [...problems, `there is no block ${block}`];
    if (a.do === "change") session.change(block, name, a.value);
    else {
      const sent = a.do === "press" ? await session.send(block, name, a.value ?? {}) : undefined;
      // A button is an output of its block, not an input: press whichever one there is.
      const r = a.do === "set" || sent?.ok === false && sent.code === "PORT_UNKNOWN" ? await session.dispatch(block, name, a.value ?? {}) : sent;
      if (r?.ok === false && r.code !== "SIMULATED") problems.push(`${a.do} ${a.at}: ${r.message}`);
    }
    await session.idle();
  }
  return problems;
};

const leaves = (graph: Graph, packages: PackageIndex) => expandGraph(graph, packages).graph;

/** Blocks that are new or different, and everything downstream of them, by flat id. */
export const touched = (before: Graph, after: Graph, packages: PackageIndex): Set<string> => {
  const [a, b] = [leaves(before, packages), leaves(after, packages)];
  const into = (g: Graph, id: string) => g.edges.filter((e) => e.to.instance === id).map((e) => `${e.from.instance}.${e.from.port}>${e.to.port}`).sort();
  const out = new Set(Object.keys({ ...a.instances, ...b.instances }).filter((id) => !same(a.instances[id], b.instances[id]) || !same(into(a, id), into(b, id))));
  for (let size = -1; size !== out.size; ) {
    size = out.size;
    for (const e of [...a.edges, ...b.edges]) if (out.has(e.from.instance)) out.add(e.to.instance);
  }
  return out;
};

/** The app on the bench, answering only from `sample`. */
export const openBench = (graph: Graph, sample: Pick<AppCheck, "host" | "lists">, packages: PackageIndex, kit: StageKit) =>
  createSession({ graph, packages, implementations: kit.implementations, host: benchHost(graph, sample, kit), mode: "test", context: { pins: kit.pins } });

const inTime = async <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`didn't settle in ${CHECK_MS / 1000} seconds`)), CHECK_MS); })]);
  } finally {
    clearTimeout(timer);
  }
};

const runCheck = async (before: Graph, after: Graph, check: AppCheck, moved: ReadonlySet<string>, packages: PackageIndex, kit: StageKit): Promise<Outcome> => {
  const [now, next] = [openBench(before, check, packages, kit), openBench(after, check, packages, kit)];
  const problems = next.problems.filter((p) => p.severity === "error").map((p) => p.message);
  try {
    await inTime(Promise.all([now.idle(), next.idle()]));
    problems.push(...(await inTime(actOut(next, check.act ?? []))));
    // Only what a person could already do before the change says anything about what was there before.
    await inTime(actOut(now, (check.act ?? []).filter((a) => now.has(split(a.at)[0]))));
    for (const [at, want] of Object.entries(check.expect)) {
      const [block, port] = split(at);
      if (!next.has(block)) { problems.push(`there is no block ${block}`); continue; }
      const ports = packages.get((after.instances[block] ?? next.graph.instances[block])?.package ?? "")?.ports;
      if (!ports?.outputs?.[port] && !ports?.inputs?.[port]) { problems.push(`${block} has no port ${port}`); continue; }
      const got = ports.outputs?.[port] ? next.output(block, port) : next.input(block, port);
      if (got.status !== "ready") problems.push(`${at} is ${got.status}${got.status === "failed" ? `: ${got.error}` : ""}, not ${JSON.stringify(want)?.slice(0, 200)}`);
      else if (!same(got.value, want)) problems.push(`${at} is ${JSON.stringify(got.value)?.slice(0, 300)}, not ${JSON.stringify(want)?.slice(0, 300)}`);
    }
    const errors = [...moved].filter((id) => next.has(id)).flatMap((id) => { const e = next.error(id); return e ? [`${id}: ${e}`] : []; });
    if (check.error ? !errors.some((e) => e.includes(check.error!)) : false) problems.push(`expected an error about "${check.error}", got ${errors[0] ?? "none"}`);
    if (!check.error) problems.push(...errors.filter((e) => !/NOT_RECORDED|nothing is recorded|SIMULATED|has no records yet/.test(e)));
    for (const id of Object.keys(next.graph.instances)) {
      if (moved.has(id) || !now.graph.instances[id]) continue;
      for (const port of Object.keys(packages.get(next.graph.instances[id]!.package)?.ports.outputs ?? {})) {
        if (!same(now.output(id, port), next.output(id, port))) problems.push(`${id}.${port} used to come out differently, and this change wasn't meant to touch it`);
      }
    }
  } catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
  } finally {
    now.dispose();
    next.dispose();
  }
  return { name: check.name, ok: !problems.length, problems: [...new Set(problems)] };
};

/** Tries the change. The first check is ours, not the model's: open the app and do nothing. */
export const tryApp = async (before: Graph, after: Graph, checks: readonly AppCheck[], packages: PackageIndex, kit: StageKit): Promise<{ problems: string[]; results: Outcome[] }> => {
  const moved = touched(before, after, packages);
  const watched = (at: string) => { const [block] = split(at); return [...moved].some((id) => id === block || id.startsWith(`${block}/`)); };
  const problems = moved.size && !checks.some((c) => c.error || Object.keys(c.expect).some(watched)) ? ["no check looks at anything this change adds or alters"] : [];
  for (const c of checks) if (!Object.keys(c.expect).length && !c.error) problems.push(`the check "${c.name}" expects nothing, so it can't fail`);
  const results: Outcome[] = [];
  for (const c of [{ name: "Opens with nothing filled in, and the rest of the app is as it was", expect: {} }, ...checks]) results.push(await runCheck(before, after, c, moved, packages, kit));
  problems.push(...results.filter((r) => !r.ok).map((r) => `the check "${r.name}" failed: ${r.problems.join("; ")}`));
  return { problems, results };
};
