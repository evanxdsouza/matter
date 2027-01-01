import { describe, expect, it } from "vitest";
import type { Manifest } from "@matter/protocol";
import { answer, createInterpreter, pooledSandbox, type SandboxCall, type WorkerLike } from "../src/sandbox.js";
import { graph, library, sandbox, start } from "./kit.js";
import { createWorld } from "./fake-host.js";

const code = (source: string, ...args: unknown[]) => sandbox.run({ source, fn: "run", args });
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the sandbox", () => {
  it("computes", async () => {
    expect(await code("const run = ({ n }) => ({ doubled: n * 2 });", { n: 21 })).toEqual({ doubled: 42 });
  });

  it("gives code nothing but the language", async () => {
    const names = ["fetch", "XMLHttpRequest", "WebSocket", "importScripts", "process", "require", "window", "document", "self", "navigator", "localStorage", "setTimeout", "WebAssembly", "__TAURI_INTERNALS__", "std", "os", "print", "console"];
    expect(await code(`const run = (names) => names.filter((n) => n in globalThis);`, names)).toEqual([]);
    // The usual way out of a bad sandbox: a constructor that reaches the outer realm.
    expect(await code(`const run = () => typeof ({}).constructor.constructor("return this")().process;`)).toBe("undefined");
    await expect(code(`const run = () => fetch("https://example.com");`)).rejects.toMatchObject({ code: "SANDBOX_ERROR", message: expect.stringContaining("fetch") });
  });

  it("can't load modules", async () => {
    expect(await code(`const run = () => { import("fs").then(() => { globalThis.got = true; }); return globalThis.got === true; };`)).toBe(false);
  });

  it("stops code that runs on, recurses or hoards", async () => {
    const quick = createInterpreter({ ms: 100 });
    await expect(quick.run({ source: "const run = () => { for (;;); };", fn: "run", args: [] })).rejects.toMatchObject({ code: "SANDBOX_TIMEOUT" });
    await expect(quick.run({ source: "for (;;);", fn: "run", args: [] })).rejects.toMatchObject({ code: "SANDBOX_TIMEOUT" });
    await expect(code("const run = () => run();")).rejects.toMatchObject({ code: "SANDBOX_ERROR" });
    await expect(code("const run = () => 'x'.repeat(2e8);")).rejects.toMatchObject({ code: "SANDBOX_MEMORY" });
    // ...and the next call is fine.
    expect(await quick.run({ source: "const run = () => 1;", fn: "run", args: [] })).toBe(1);
  });

  it("starts fresh every call", async () => {
    const source = "let n = 0; const run = () => { Array.prototype.evil = 1; return ++n; };";
    expect(await code(source)).toBe(1);
    expect(await code(source)).toBe(1);
    expect(([] as unknown as { evil?: number }).evil).toBeUndefined();
  });

  it("limits what goes in and comes out", async () => {
    await expect(code("const run = () => 1;", "x".repeat(1_000_001))).rejects.toMatchObject({ code: "SANDBOX_INPUT" });
    await expect(code("const run = () => 'x'.repeat(1000001);")).rejects.toMatchObject({ code: "SANDBOX_OUTPUT" });
  });

  it("says which line failed, and when a function is missing", async () => {
    await expect(code("const run = () => {\n  null.x;\n};")).rejects.toMatchObject({ message: expect.stringContaining("line 2") });
    await expect(code("const other = 1;")).rejects.toMatchObject({ code: "SANDBOX_MISSING" });
    await expect(code("const run = (")).rejects.toMatchObject({ code: "SANDBOX_ERROR", message: expect.stringContaining("SyntaxError") });
  });

  it("isn't fooled by an error that lies about itself", async () => {
    await expect(code("const run = () => { throw { get message() { for (;;); } }; };")).rejects.toMatchObject({ code: expect.stringMatching(/^SANDBOX/) });
    await expect(code("const run = () => { throw 7; };")).rejects.toMatchObject({ code: "SANDBOX_ERROR" });
  });
});

describe("the worker around it", () => {
  const fakeWorker = (reply: (call: SandboxCall) => Promise<unknown> | undefined, log: { alive: number; spawned: number }): WorkerLike => {
    log.alive++;
    log.spawned++;
    const w: WorkerLike = { onmessage: null, onerror: null, terminate: () => void log.alive--, postMessage: (m) => void reply(m as SandboxCall)?.then((data) => w.onmessage?.({ data })) };
    return w;
  };
  const call = (source = "const run = () => 1;"): SandboxCall => ({ source, fn: "run", args: [] });

  it("kills a worker that never answers, and carries on with a new one", async () => {
    const log = { alive: 0, spawned: 0 };
    const pool = pooledSandbox(() => fakeWorker((c) => (c.source === "stuck" ? undefined : answer(sandbox, c)), log), { hardMs: 50 });
    await expect(pool.run(call("stuck"))).rejects.toMatchObject({ code: "SANDBOX_TIMEOUT" });
    expect(log.alive).toBe(0);
    expect(await pool.run(call())).toBe(1);
    expect(await pool.run(call())).toBe(1);
    expect(log).toEqual({ alive: 1, spawned: 2 }); // the good one is reused
    pool.close();
    expect(log.alive).toBe(0);
  });

  it("kills the worker when the app goes away", async () => {
    const log = { alive: 0, spawned: 0 };
    const pool = pooledSandbox(() => fakeWorker(() => undefined, log));
    const ctl = new AbortController();
    const running = pool.run(call(), ctl.signal);
    ctl.abort();
    await expect(running).rejects.toMatchObject({ code: "CANCELLED" });
    expect(log.alive).toBe(0);
  });

  it("runs at most three at once and refuses an endless queue", async () => {
    const log = { alive: 0, spawned: 0 };
    const pool = pooledSandbox(() => fakeWorker(() => undefined, log), { hardMs: 30 });
    const all = Array.from({ length: 70 }, () => pool.run(call()).catch((e: { code: string }) => e.code));
    expect(log.alive).toBe(3);
    expect((await all.at(-1))).toBe("SANDBOX_BUSY");
    pool.close();
  });
});

describe("a sandboxed component in an app", () => {
  const made = (source: string, extra: Partial<Manifest> = {}): Manifest => ({
    apiVersion: "matter/v2", kind: "component", runtime: 1, id: "test.code", version: "1.0.0", title: "Code",
    ports: { inputs: { in: { type: "value", schema: "matter.text@1" }, tap: { type: "event", schema: "matter.trigger@1" }, go: { type: "action", schema: "matter.trigger@1" } }, outputs: { out: { type: "value", schema: "matter.text@1" }, n: { type: "value", schema: "matter.number@1" }, said: { type: "event", schema: "matter.json@1" } } },
    entry: { type: "sandboxed", language: "javascript", source }, ...extra,
  });
  const run = (m: Manifest, text = "hi") => {
    const packages = new Map([...library, ["test.code@1.0.0", m] as const]);
    return start(createWorld([]), graph("a", { t: { package: "matter.text-editor@1.0.0", config: { initial: text } }, c: { package: "test.code@1.0.0" } }, ["t.text -> c.in"]), { packages });
  };

  it("turns inputs into outputs, and again when they change", async () => {
    const { session } = run(made("const run = ({ inputs }) => ({ outputs: { out: inputs.in.toUpperCase(), n: inputs.in.length } });"));
    await session.idle();
    expect(session.output("c", "out")).toEqual({ status: "ready", value: "HI" });
    await session.dispatch("t", "text", "hello");
    await session.idle();
    expect(session.output("c", "n")).toEqual({ status: "ready", value: 5 });
  });

  it("keeps state between calls, apart for each instance, and never lets code invent a key", async () => {
    const m = made("const run = ({ state }) => ({ outputs: { n: state.n } }); const onEvent = (port, p, { state }) => ({ state: { n: state.n + 1 }, emit: [{ port: 'said', payload: state.n }] });", { state: { n: 0 } });
    const packages = new Map([...library, ["test.code@1.0.0", m] as const]);
    const { session } = start(createWorld([]), graph("a", { one: { package: "test.code@1.0.0" }, two: { package: "test.code@1.0.0" } }), { packages });
    await session.idle();
    const heard: unknown[] = [];
    session.on("one", "said", (p) => heard.push(p));
    await Promise.all([session.send("one", "tap"), session.send("one", "tap"), session.send("one", "tap")]);
    await session.idle();
    expect(session.output("one", "n")).toEqual({ status: "ready", value: 3 }); // three presses, none lost
    expect(heard).toEqual([0, 1, 2]);
    expect(session.output("two", "n")).toEqual({ status: "ready", value: 0 });

    const sly = run(made("const run = () => ({ state: { hidden: 1 } });", { state: { n: 0 } }));
    await sly.session.idle();
    expect(sly.session.error("c")).toContain("hidden");
  });

  it("holds its output to its ports", async () => {
    const { session } = run(made("const run = () => ({ outputs: { out: 7, n: 'seven', nope: 1 } });"));
    await session.idle();
    expect(session.output("c", "out").status).toBe("failed");
    expect(session.output("c", "n").status).toBe("failed");
    expect(session.diagnostics().find((d) => d.instance === "c")!.log.map((l) => l.code)).toEqual(expect.arrayContaining(["INVALID_PAYLOAD", "PORT_UNKNOWN"]));
  });

  it("fails alone", async () => {
    const { session } = run(made("const run = () => { throw new Error('boom'); };"));
    await session.idle();
    expect(session.lifecycle("c")).toBe("failed");
    expect(session.error("c")).toContain("boom");
    expect(session.lifecycle("t")).toBe("ready");
  });

  it("answers an action with a result, and can't dress up a failure", async () => {
    const { session } = run(made("const run = () => ({}); const onAction = () => ({ result: { ok: false, code: 'NO', message: 'not today' } });"));
    await session.idle();
    expect(await session.send("c", "go")).toEqual({ ok: false, code: "NO", message: "not today" });
    const odd = run(made("const run = () => ({}); const onAction = () => ({ result: { fine: true } });"));
    await odd.session.idle();
    expect(await odd.session.send("c", "go")).toMatchObject({ ok: false, code: "INVALID_RESULT" });
  });

  it("drops a result that arrives after the app closed", async () => {
    const { session } = run(made("const run = ({ inputs }) => ({ outputs: { out: inputs.in } });"));
    session.dispose();
    await settle(20);
    expect(session.output("c", "out").status).not.toBe("ready");
  });
});
