// Runs the tests a component carries, in the same session an app uses, against a host that only
// knows the answers the test wrote down. Needs no desktop app.
import { packageRef, type ComponentTest, type Dataset, type Graph, type Manifest, type PackageIndex, type RecordEnvelope, type SchemaLookup } from "@matter/protocol";
import { createSession, type HostAdapter, type ImplementationIndex } from "./session.js";
import type { Sandbox } from "./sandbox.js";

export type TestResult = { name: string; ok: boolean; problems: string[] };
export type TestKit = { packages: PackageIndex; implementations: ImplementationIndex; sandbox: Sandbox; schema?: SchemaLookup };

const TEST_MS = 10_000;

export const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && same(x[k], y[k]));
};

/** A host made of recorded answers. The last answer for an operation repeats; anything unlisted is refused. */
export const recordedHost = (answers: NonNullable<ComponentTest["host"]>, kit: Pick<TestKit, "sandbox" | "schema">): HostAdapter => {
  const left = [...answers];
  const reply = async (operation: string): Promise<unknown> => {
    const i = left.findIndex((a) => a.operation === operation);
    const hit = left[i];
    if (!hit) throw { code: "NOT_RECORDED", message: `nothing is recorded for ${operation}` };
    if (left.some((a, n) => n > i && a.operation === operation)) left.splice(i, 1);
    if (hit.error) throw hit.error;
    return structuredClone(hit.result ?? null);
  };
  return {
    call: (r) => reply(r.operation),
    sandbox: kit.sandbox,
    schema: kit.schema ?? (() => undefined),
    // The session checks these against their contracts, so a wrong recording fails its test.
    query: () => reply("collection.read") as Promise<Dataset>,
    create: () => reply("collection.write") as Promise<RecordEnvelope>,
    update: () => reply("collection.write") as Promise<RecordEnvelope>,
    remove: () => reply("collection.write") as Promise<void>,
  };
};

const runOne = async (manifest: Manifest, test: ComponentTest, kit: TestKit): Promise<string[]> => {
  const ref = packageRef(manifest);
  const graph: Graph = { schemaVersion: 1, appId: "test", revision: 1, instances: { it: { package: ref, config: test.config ?? {} } }, edges: [], layout: { panels: [] } };
  const session = createSession({ graph, packages: new Map([...kit.packages, [ref, manifest]]), implementations: kit.implementations, host: recordedHost(test.host ?? [], kit), mode: "test" });
  const problems: string[] = [];
  const events = new Map<string, number>();
  const results: string[] = [];
  const work = async () => {
    for (const [name, p] of Object.entries(manifest.ports.outputs ?? {})) {
      if (p.type === "event") session.on("it", name, () => events.set(name, (events.get(name) ?? 0) + 1));
    }
    for (const [name, value] of Object.entries(test.inputs ?? {})) session.feed("it", name, value);
    await session.idle();
    for (const s of test.send ?? []) {
      const r = await session.send("it", s.port, s.payload ?? {});
      if (r) results.push(r.ok ? "ok" : r.code);
      await session.idle();
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const broken = session.problems.filter((p) => p.severity === "error");
    if (broken.length) return broken.map((p) => p.message);
    await Promise.race([work(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`didn't finish in ${TEST_MS / 1000} seconds`)), TEST_MS); })]);
    for (const [name, want] of Object.entries(test.expect.outputs ?? {})) {
      const got = session.output("it", name);
      if (got.status !== "ready") problems.push(`${name} is ${got.status}${got.status === "failed" ? `: ${got.error}` : ""}, not ${JSON.stringify(want)}`);
      else if (!same(got.value, want)) problems.push(`${name} is ${JSON.stringify(got.value)?.slice(0, 300)}, not ${JSON.stringify(want)?.slice(0, 300)}`);
    }
    for (const [name, want] of Object.entries(test.expect.events ?? {})) {
      if ((events.get(name) ?? 0) !== want) problems.push(`${name} happened ${events.get(name) ?? 0} times, not ${want}`);
    }
    if (test.expect.results && !same(results, test.expect.results)) problems.push(`results were ${JSON.stringify(results)}, not ${JSON.stringify(test.expect.results)}`);
    const error = session.error("it");
    if (test.expect.error && !error?.includes(test.expect.error)) problems.push(`expected an error about "${test.expect.error}", got ${error ? `"${error}"` : "none"}`);
    // An action refused on purpose shows up in `results`; any other error is a surprise.
    if (!test.expect.error && error && !test.expect.results?.some((r) => error.startsWith(r))) problems.push(error);
  } catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
    session.dispose();
  }
  return problems;
};

export const runComponentTests = async (manifest: Manifest, kit: TestKit): Promise<TestResult[]> => {
  const out: TestResult[] = [];
  for (const test of manifest.tests ?? []) {
    const problems = await runOne(manifest, test, kit);
    out.push({ name: test.name, ok: !problems.length, problems });
  }
  return out;
};
