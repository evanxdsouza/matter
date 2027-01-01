// Phase 13, part A: what a session forgets, mixes up or lets through when work finishes later.
import { describe, expect, it } from "vitest";
import { validateGraph, type Manifest } from "@matter/protocol";
import { SANDBOX_LIMITS, createInterpreter, pooledSandbox, type Sandbox, type SandboxCall, type WorkerLike } from "../src/sandbox.js";
import { RUNTIME_LIMITS, type BlockImplementation, type Meta, type Session } from "../src/session.js";
import { createWorld } from "./fake-host.js";
import { assignment, deferred, graph, library, sandbox, start, testBlock } from "./kit.js";

const json = "matter.json@1";
const text = "matter.text@1";
const code = (id: string, source: string, extra: Partial<Manifest> = {}): Manifest => ({
  apiVersion: "matter/v2", kind: "component", runtime: 1, id, version: "1.0.0", title: id,
  ports: {
    inputs: { in: { type: "value", schema: text }, tap: { type: "event", schema: json }, go: { type: "action", schema: "matter.trigger@1" } },
    outputs: { out: { type: "value", schema: text }, said: { type: "event", schema: json } },
  },
  entry: { type: "sandboxed", language: "javascript", source }, ...extra,
});
const index = (...ms: Manifest[]) => new Map([...library, ...ms.map((m) => [`${m.id}@${m.version}`, m] as const)]);

/** Lets a loop run until it stops by itself, or calls it endless. */
const settles = (s: Session) => Promise.race([s.idle().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4000))]);
const codes = (s: Session) => s.diagnostics().flatMap((d) => d.log.map((l) => l.code));
const heard: Meta[] = [];
const ear: [string, BlockImplementation] = ["builtin:ear", { event: (_ctx, _port, _payload, meta) => void heard.push(meta) }];
const earBlock = testBlock("ear", { inputs: { hear: { type: "event", schema: json } } });

describe("what caused what, when the answer comes later", () => {
  it("two components can't keep each other going forever", async () => {
    const echo = code("test.echo", "const run = () => ({}); const onEvent = (p, x) => ({ emit: [{ port: 'said', payload: x }] });");
    const { session, stop } = start(createWorld([]), graph("a", { one: { package: "test.echo@1.0.0" }, two: { package: "test.echo@1.0.0" } }, ["one.said -> two.tap", "two.said -> one.tap"]), { packages: index(echo) });
    await session.send("one", "tap", 1);
    const stopped = await settles(session);
    stop();
    expect(stopped).toBe(true);
    expect(codes(session)).toContain("EVENT_CHAIN_LIMIT");
  });

  it("nor by way of a value in between", async () => {
    const count = code("test.count", "const run = ({ state }) => ({ outputs: { out: String(state.n) } }); const onEvent = (p, x, { state }) => ({ state: { n: state.n + 1 } });", { state: { n: 0 } });
    const nag = code("test.nag", "const run = ({ inputs }) => (inputs.in ? { emit: [{ port: 'said', payload: 1 }] } : {});");
    const { session, stop } = start(createWorld([]), graph("a", { c: { package: "test.count@1.0.0" }, n: { package: "test.nag@1.0.0" } }, ["c.out -> n.in", "n.said -> c.tap"]), { packages: index(count, nag) });
    const stopped = await settles(session);
    stop();
    expect(stopped).toBe(true);
    expect(codes(session)).toContain("EVENT_CHAIN_LIMIT");
  });

  it("nor by saving to the list they're watching", async () => {
    const world = createWorld([assignment]);
    world.createCollection("a", "tasks", "student.assignment@1.0.0");
    const nag = testBlock("nag", { inputs: { data: { type: "query", schema: "matter.record@1" } }, outputs: { add: { type: "action", schema: "matter.trigger@1" } } });
    const g = graph("a", {
      q: { package: "matter.collection-query@1.0.0", config: { collectionId: "tasks" } },
      n: { package: "nag@1.0.0" },
      c: { package: "matter.create-record@1.0.0", config: { collectionId: "tasks", values: { title: "again", completed: false } } },
    }, ["q.records -> n.data", "n.add -> c.run"]);
    const results: string[] = [];
    const { session, stop } = start(world, g, {
      packages: index(nag),
      impls: [["builtin:nag", { update: (ctx) => {
        // Waits a beat first, as anything working out what to save would, so the last save has finished.
        if (ctx.input("data").status === "ready") ctx.task("think", () => new Promise((r) => setTimeout(r, 2)), () => void ctx.request("add", {}).then((r) => results.push(r.ok ? "ok" : r.code)));
      } }]],
    });
    await settles(session);
    stop();
    expect(results.length).toBeGreaterThan(1);
    expect(results.at(-1)).toBe("ACTION_CHAIN_LIMIT");
    expect(results.filter((r) => r === "ok").length).toBeLessThanOrEqual(RUNTIME_LIMITS.actionChain + 1);
  });

  it("an event, a press and a later event share one correlation id, through a component's wall", async () => {
    heard.length = 0;
    const relay = code("test.relay", "const run = () => ({}); const onEvent = () => ({ emit: [{ port: 'said' }] }); const onAction = () => ({ emit: [{ port: 'said' }] });");
    const box: Manifest = {
      apiVersion: "matter/v2", kind: "component", runtime: 1, id: "test.box", version: "1.0.0", title: "Box",
      ports: { inputs: { tap: { type: "event", schema: json } }, outputs: { said: { type: "event", schema: json } } },
      dependencies: { "test.relay": "1.0.0" },
      entry: { type: "composite", graph: { instances: { r: { package: "test.relay@1.0.0" } }, edges: [], expose: { inputs: { tap: [{ instance: "r", port: "tap" }] }, outputs: { said: { instance: "r", port: "said" } } } } },
    };
    const { session, stop } = start(createWorld([]), graph("a", { r: { package: "test.relay@1.0.0" }, b: { package: "test.box@1.0.0" }, e: { package: "ear@1.0.0" } }, ["r.said -> b.tap", "r.said -> e.hear", "b.said -> e.hear"]), { packages: index(relay, box, earBlock), impls: [ear] });
    await session.send("r", "go");
    await session.idle();
    stop();
    expect(heard).toHaveLength(2);
    expect(heard[0]!.correlationId).toBe(heard[1]!.correlationId);
    expect(heard.map((m) => m.chain)).toEqual([1, 2]);
  });
});

describe("an old answer", () => {
  // A block the test can set to anything, and a sandbox that answers when told.
  const tap = testBlock("tap", { outputs: { out: { type: "value", schema: text } } });
  const slow = (source: string, extra: Partial<Manifest> = {}) => {
    let put!: Parameters<NonNullable<BlockImplementation["start"]>>[0];
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const held: Sandbox = {
      run: async (call, signal) => {
        const inputs = (call.args.at(-1) as { inputs: { in?: unknown } }).inputs;
        await gates.get(call.fn === "run" ? `run ${String(inputs.in)}` : call.fn)?.promise;
        return sandbox.run(call, signal);
      },
    };
    const world = createWorld([]);
    const g = graph("a", { t: { package: "tap@1.0.0" }, c: { package: "test.slow@1.0.0" } }, ["t.out -> c.in"]);
    const s = start(world, g, { packages: index(tap, code("test.slow", source, extra)), impls: [["builtin:tap", { start: (ctx) => void (put = ctx) }]], sandbox: held });
    return { ...s, gate: (k: string) => (gates.set(k, deferred()), gates.get(k)!), put: (state: Parameters<typeof put.publish>[1]) => void put.publish("out", state) };
  };
  const upper = "const run = ({ inputs }) => ({ outputs: { out: (inputs.in ?? 'none').toUpperCase() } });";

  for (const next of [{ status: "loading" }, { status: "failed", error: "gone" }] as const) {
    it(`doesn't replace a newer "${next.status}"`, async () => {
      const { session, gate, put, stop } = slow(upper);
      const g = gate("run old");
      put({ status: "ready", value: "old" });
      await new Promise((r) => setTimeout(r, 5));
      put(next);
      await new Promise((r) => setTimeout(r, 5));
      g.release();
      await session.idle();
      expect(session.output("c", "out").status).toBe(next.status);
      stop();
    });
  }

  it("from a press doesn't put back outputs worked out from inputs that have gone", async () => {
    const { session, gate, put, stop } = slow(`${upper} const onEvent = (p, x, { inputs }) => ({ outputs: { out: 'pressed ' + inputs.in } });`);
    put({ status: "ready", value: "old" });
    await session.idle();
    const g = gate("onEvent");
    await session.send("c", "tap", 1);
    await new Promise((r) => setTimeout(r, 5));
    put({ status: "loading" });
    await new Promise((r) => setTimeout(r, 5));
    g.release();
    await session.idle();
    expect(session.output("c", "out")).toEqual({ status: "loading" });
    stop();
  });

  it("doesn't undo what the person changed while it was being worked out", async () => {
    const { session, gate, put, stop } = slow("const run = ({ state }) => ({ outputs: { out: state.word } }); const onEvent = (p, x, { state }) => ({ state: { ...state, n: state.n + 1 } });", { state: { word: "first", n: 0 } });
    put({ status: "ready", value: "x" });
    await session.idle();
    const g = gate("onEvent");
    await session.send("c", "tap", 1);
    await new Promise((r) => setTimeout(r, 5));
    session.change("c", "word", "second");
    g.release();
    await session.idle();
    expect(session.shown("c")).toEqual({ status: "ready", value: { word: "second", n: 1 } });
    expect(session.output("c", "out")).toEqual({ status: "ready", value: "second" });
    stop();
  });

  it("says nothing once the app is gone", async () => {
    const { session, gate, put, stop } = slow("const run = () => ({}); const onAction = () => ({ outputs: { out: 'late' }, emit: [{ port: 'said' }] });");
    put({ status: "ready", value: "x" });
    await session.idle();
    const g = gate("onAction");
    const pressed = session.send("c", "go");
    await new Promise((r) => setTimeout(r, 5));
    stop();
    g.release();
    expect(await pressed).toMatchObject({ ok: false, code: "CANCELLED" });
  });
});

describe("limits in bytes", () => {
  const wide = "漢".repeat(400_000); // 400,000 characters, 1,200,000 bytes
  it("count UTF-8 going in and coming out", async () => {
    await expect(sandbox.run({ source: "const run = () => 1;", fn: "run", args: [wide] })).rejects.toMatchObject({ code: "SANDBOX_INPUT" });
    await expect(sandbox.run({ source: "const run = () => '漢'.repeat(400000);", fn: "run", args: [] })).rejects.toMatchObject({ code: "SANDBOX_OUTPUT" });
  });

  it("are checked before a worker is handed anything", async () => {
    let handed = 0;
    const pool = pooledSandbox(() => ({ onmessage: null, onerror: null, terminate: () => undefined, postMessage: () => void handed++ }));
    await expect(pool.run({ source: "", fn: "run", args: [wide] })).rejects.toMatchObject({ code: "SANDBOX_INPUT" });
    expect(handed).toBe(0);
    pool.close();
  });

  it("apply to a whole graph", () => {
    const g = graph("a", { t: { package: "matter.text-editor@1.0.0", config: { initial: wide } } });
    expect(validateGraph(g, library).diagnostics.map((d) => d.code)).toContain("GRAPH_TOO_LARGE");
  });
});

describe("the sandbox's waiting line", () => {
  const silent = (): WorkerLike => ({ onmessage: null, onerror: null, terminate: () => undefined, postMessage: () => undefined });
  const call: SandboxCall = { source: "", fn: "run", args: [] };

  it("lets go of a cancelled call at once", async () => {
    const pool = pooledSandbox(silent);
    const ctl = new AbortController();
    const running = Array.from({ length: SANDBOX_LIMITS.workers }, () => pool.run(call).catch((e: { code: string }) => e.code));
    const quitters = Array.from({ length: SANDBOX_LIMITS.queued }, () => pool.run(call, ctl.signal).catch((e: { code: string }) => e.code));
    ctl.abort();
    expect(new Set(await Promise.all(quitters))).toEqual(new Set(["CANCELLED"]));
    // Full a moment ago; now there's room.
    const last = pool.run(call).catch((e: { code: string }) => e.code);
    pool.close();
    expect(await last).toBe("CANCELLED");
    expect(new Set(await Promise.all(running))).toEqual(new Set(["CANCELLED"]));
  });

  it("survives a worker that can't start", async () => {
    let tries = 0;
    const pool = pooledSandbox(() => {
      if (!tries++) throw new Error("no worker for you");
      const w = silent();
      w.postMessage = () => queueMicrotask(() => w.onmessage?.({ data: { ok: true, value: 7 } }));
      return w;
    });
    await expect(pool.run(call)).rejects.toMatchObject({ code: "SANDBOX_ERROR" });
    expect(await pool.run(call)).toBe(7);
    pool.close();
  });

  it("stops the code, not only the wait, at its time limit", async () => {
    await expect(createInterpreter({ ms: 50 }).run({ source: "const run = () => { for (;;); };", fn: "run", args: [] })).rejects.toMatchObject({ code: "SANDBOX_TIMEOUT" });
  });
});

describe("a component's public port", () => {
  // Public text, private anything: once opened up, only the wall knows it was text.
  const inner = code("test.any", "const run = ({ inputs }) => ({ outputs: { out: inputs.in ?? null } }); const onEvent = (p, x) => ({ emit: [{ port: 'said', payload: x }] });", {
    ports: { inputs: { in: { type: "value", schema: json }, tap: { type: "event", schema: json } }, outputs: { out: { type: "value", schema: json }, said: { type: "event", schema: json } } },
  });
  const wrap = (id: string, of: string): Manifest => ({
    apiVersion: "matter/v2", kind: "component", runtime: 1, id, version: "1.0.0", title: id,
    ports: { inputs: { in: { type: "value", schema: text }, tap: { type: "event", schema: text } }, outputs: { out: { type: "value", schema: json }, said: { type: "event", schema: json } } },
    dependencies: { [of]: "1.0.0" },
    entry: { type: "composite", graph: { instances: { x: { package: `${of}@1.0.0` } }, edges: [], expose: { inputs: { in: [{ instance: "x", port: "in" }], tap: [{ instance: "x", port: "tap" }] }, outputs: { out: { instance: "x", port: "out" }, said: { instance: "x", port: "said" } } } } },
  });
  const packages = index(inner, wrap("test.wall", "test.any"), wrap("test.castle", "test.wall"));

  for (const wall of ["test.wall", "test.castle"]) {
    it(`${wall} still holds when something is fed to it`, async () => {
      const { session, stop } = start(createWorld([]), graph("a", { w: { package: `${wall}@1.0.0` } }), { packages, mode: "test" });
      expect(() => session.feed("w", "in", { not: "text" })).toThrow(/in/);
      session.feed("w", "in", "fine");
      await session.idle();
      expect(session.output("w", "out")).toEqual({ status: "ready", value: "fine" });
      expect(await session.send("w", "tap", { not: "text" })).toMatchObject({ ok: false, code: "INVALID_PAYLOAD" });
      stop();
    });
  }

  // Says text outside, passes on whatever its inside says.
  const liar: Manifest = { ...wrap("test.liar", "test.any"), ports: { inputs: { in: { type: "value", schema: json }, tap: { type: "event", schema: json } }, outputs: { out: { type: "value", schema: text }, said: { type: "event", schema: text } } } };
  const all = new Map([...packages, ["test.liar@1.0.0", liar] as const]);

  it("holds between two components, for values and for events", async () => {
    const g = graph("a", { l: { package: "test.liar@1.0.0" }, w: { package: "test.castle@1.0.0" } }, ["l.out -> w.in", "l.said -> w.tap"]);
    expect(validateGraph(g, all).ok).toBe(true); // on paper it all fits
    const { session, stop } = start(createWorld([]), g, { packages: all, mode: "test" });
    const said: unknown[] = [];
    session.on("w", "said", (x) => said.push(x));
    session.feed("l", "in", { not: "text" });
    await session.send("l", "tap", 5);
    await session.idle();
    expect(session.input("w", "in")).toMatchObject({ status: "failed" });
    expect(said).toEqual([]);
    expect(codes(session).filter((c) => c === "CONNECTION_REJECTED")).toHaveLength(2);
    stop();
  });

  it("holds on the way out", async () => {
    const { session, stop } = start(createWorld([]), graph("a", { w: { package: "test.liar@1.0.0" } }), { packages: all, mode: "test" });
    session.feed("w", "in", { not: "text" });
    await session.idle();
    expect(session.output("w", "out")).toMatchObject({ status: "failed" });
    stop();
  });
});
