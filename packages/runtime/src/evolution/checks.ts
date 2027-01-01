// Whether a component the model wrote is any good. It is a package from a stranger: its shape, its
// wiring and its tests are checked like any other's, and then its tests are tested.
import { packageRef, validatePackage, type ComponentTest, type Graph, type Manifest, type PackageIndex } from "@matter/protocol";
import { createSession } from "../session.js";
import { recordedHost, runComponentTests, type TestKit, type TestResult } from "../testing.js";

const empty = (v: unknown) => v === undefined || v === null || v === "" || v === 0 || (typeof v === "object" && Object.keys(v).length === 0);
const inputsOf = (m: Manifest) => Object.entries(m.ports.inputs ?? {}).filter(([, p]) => p.type === "value" || p.type === "query").map(([n]) => n);

/** Tests that say nothing, and cases nobody tried. */
export const weakTests = (m: Manifest): string[] => {
  const tests = m.tests ?? [];
  const out: string[] = [];
  const inputs = inputsOf(m);
  const says = (t: ComponentTest) => Object.keys(t.expect.outputs ?? {}).length + Object.keys(t.expect.events ?? {}).length + (t.expect.results?.length ?? 0) + (t.expect.error ? 1 : 0) > 0;
  for (const t of tests.filter((t) => !says(t))) out.push(`the test "${t.name}" expects nothing, so it can't fail`);
  const need = inputs.length ? 3 : 1;
  if (tests.length < need) out.push(`it has ${tests.length} test${tests.length === 1 ? "" : "s"}; it needs at least ${need}`);
  if (new Set(tests.map((t) => JSON.stringify({ ...t, name: "" }))).size < tests.length) out.push("two of its tests are the same test");
  if (inputs.length) {
    if (!tests.some((t) => inputs.some((i) => !empty(t.inputs?.[i])) && !t.expect.error && Object.values(t.expect.outputs ?? {}).some((v) => !empty(v)))) out.push("no test gives it ordinary input and expects a real result");
    if (!tests.some((t) => inputs.some((i) => empty(t.inputs?.[i])))) out.push("no test leaves an input empty or missing");
  }
  return out;
};

/** The same component with its insides taken out. A test that still passes wasn't looking at them. */
const hollow = (m: Manifest): Manifest | undefined => {
  if (m.entry.type === "sandboxed") return { ...m, entry: { ...m.entry, source: "const run = () => ({}); const onEvent = () => ({}); const onAction = () => ({});" } };
  if (m.entry.type === "composite" && m.entry.graph.edges.length) return { ...m, entry: { ...m.entry, graph: { ...m.entry.graph, edges: [] } } };
  return undefined; // one block by itself has no wiring to take out
};

/** "It never fires" is the one thing a hollow copy may rightly agree with. */
const onlySilence = (t: ComponentTest) => !t.expect.error && !t.expect.results?.length && !Object.keys(t.expect.outputs ?? {}).length && Object.values(t.expect.events ?? {}).every((n) => n === 0);

const AWKWARD: Record<string, unknown[]> = {
  "matter.text@1": ["", "   ", "\uFEFFé😀\u0000", 'a,b\n"never closed', "word, ".repeat(30_000)],
  "matter.json@1": [null, [], {}, "", 0, [null, 1, "a", {}, []], { a: { b: [] } }],
  "matter.number@1": [null, 0, -1, 0.1, 1e15],
  "matter.boolean@1": [null, true, false],
  "matter.value@1": [null, "", 0, false],
  "matter.list@1": [[], [null, ""]],
};
// A clear "that isn't a CSV" is fine; falling over, hanging or giving back rubbish isn't.
const CRASH = /\b(Type|Reference|Syntax|Range|Internal)Error\b|ran longer|too much memory|wouldn't stop|isn't plain data|can't use|can't carry|one of its outputs|has no \w+ function|returned more than/;

const probes = async (m: Manifest, kit: TestKit): Promise<string[]> => {
  if (m.entry.type !== "sandboxed") return []; // what it's made of has been through this already
  const ref = packageRef(m);
  const ordinary = m.tests?.find((t) => !t.expect.error) ?? m.tests?.[0];
  const graph: Graph = { schemaVersion: 1, appId: "test", revision: 1, instances: { it: { package: ref, config: ordinary?.config ?? {} } }, edges: [], layout: { panels: [] } };
  const out: string[] = [];
  for (const [name, p] of Object.entries(m.ports.inputs ?? {})) {
    if (p.type === "action") continue;
    for (const odd of AWKWARD[p.schema] ?? []) {
      const session = createSession({ graph, packages: new Map([...kit.packages, [ref, m]]), implementations: kit.implementations, host: recordedHost([], kit), mode: "test" });
      try {
        for (const [k, v] of Object.entries(ordinary?.inputs ?? {})) if (k !== name) session.feed("it", k, v);
        if (p.type === "event") await session.send("it", name, odd);
        else session.feed("it", name, odd);
        await session.idle();
        const log = session.diagnostics().flatMap((d) => d.log).find((l) => l.level === "error" && CRASH.test(l.message));
        if (log) {
          out.push(`given ${JSON.stringify(odd).slice(0, 40)} as ${name}, it fell over: ${log.message.slice(0, 200)}`);
          break; // one way to break an input is enough to send back
        }
      } finally {
        session.dispose();
      }
    }
  }
  return out;
};

/** `faults` are the problems its own tests didn't find. */
export type Verdict = { ok: boolean; problems: string[]; faults: string[]; tests: TestResult[] };

/** `packages` is everything it may be made of. Every problem comes back, in words the model can act on. */
export const judge = async (manifest: Manifest, packages: PackageIndex, kit: Omit<TestKit, "packages">): Promise<Verdict> => {
  const no = (...problems: string[]): Verdict => ({ ok: false, problems, faults: problems, tests: [] });
  const shape = validatePackage(manifest, packages).map((d) => `${d.path ?? "manifest"}: ${d.message}`);
  if (shape.length) return no(...shape.slice(0, 12));
  if (manifest.apiVersion !== "matter/v2") return no("apiVersion must be matter/v2");
  if (manifest.id.startsWith("matter.")) return no("ids starting with matter. belong to Matter; use my.something");
  if (packages.has(packageRef(manifest))) return no(`${packageRef(manifest)} exists already, and a version never changes; use the next one`);
  const weak = weakTests(manifest);
  if (weak.length) return no(...weak);

  const full = { ...kit, packages };
  const tests = await runComponentTests(manifest, full);
  const failed = tests.filter((t) => !t.ok).map((t) => `the test "${t.name}" failed: ${t.problems.join("; ")}`);
  const faults: string[] = [];
  const shell = hollow(manifest);
  if (shell) {
    const fooled = await runComponentTests(shell, full);
    fooled.forEach((t, i) => t.ok && !onlySilence(manifest.tests![i]!) && faults.push(`the test "${t.name}" passes even with the component's insides removed, so it proves nothing`));
  }
  faults.push(...(await probes(manifest, full)));
  const problems = [...failed, ...faults];
  return { ok: !problems.length, problems, faults, tests };
};

/** The old version's own tests, asked of the new one. */
export const stillDoes = async (old: Manifest, next: Manifest, packages: PackageIndex, kit: Omit<TestKit, "packages">): Promise<TestResult[]> =>
  runComponentTests({ ...next, tests: old.tests ?? [] }, { ...kit, packages });
