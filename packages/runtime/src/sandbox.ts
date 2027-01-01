// Where packaged code runs (docs/phase12/ARCHITECTURE.md, section 5): QuickJS inside WebAssembly. The code has
// the JavaScript language and nothing else. One JSON string goes in, one comes out, and every call
// gets a new interpreter. Use `createInterpreter` behind a worker (`pooledSandbox`) anywhere a
// person is waiting: its own time limit can't stop native work such as filling a huge array.
import { byteLength } from "@matter/protocol";
import type { QuickJSWASMModule } from "quickjs-emscripten-core";

export const SANDBOX_LIMITS = {
  memory: 32 * 1024 * 1024,
  stack: 256 * 1024,
  ms: 1000,
  hardMs: 3000, // for the worker around it
  bytes: 1_000_000, // in, and out
  workers: 3,
  queued: 64,
} as const;

export type SandboxCall = { source: string; fn: "run" | "onEvent" | "onAction"; args: unknown[] };
export type Sandbox = { run(call: SandboxCall, signal?: AbortSignal): Promise<unknown> };

const problem = (code: string, message: string) => ({ code, message });
const packed = ({ fn, args }: SandboxCall) => {
  const json = JSON.stringify({ fn, args });
  if (byteLength(json) > SANDBOX_LIMITS.bytes) throw problem("SANDBOX_INPUT", `this component was given more than ${SANDBOX_LIMITS.bytes} bytes to work on`);
  return json;
};

// Calls the function the code defined and hands back JSON. `missing` tells an absent hook from a failing one.
const DRIVER = `(() => {
  const { fn, args } = JSON.parse(__call);
  const hooks = { run: typeof run === "function" && run, onEvent: typeof onEvent === "function" && onEvent, onAction: typeof onAction === "function" && onAction };
  if (!hooks[fn]) return JSON.stringify({ missing: true });
  return JSON.stringify({ value: hooks[fn](...args) });
})()`;

export const createInterpreter = (limits: { ms: number } = SANDBOX_LIMITS): Sandbox => {
  let loading: Promise<QuickJSWASMModule> | undefined;
  const load = async () => {
    // Loaded on first use, so an app without packaged code never pays for it.
    const [{ newQuickJSWASMModuleFromVariant }, variant] = await Promise.all([import("quickjs-emscripten-core"), import("@jitl/quickjs-singlefile-mjs-release-sync")]);
    return newQuickJSWASMModuleFromVariant(variant.default);
  };

  return {
    async run({ source, fn, args }) {
      const call = packed({ source, fn, args });
      const quickjs = await (loading ??= load());
      const runtime = quickjs.newRuntime();
      runtime.setMemoryLimit(SANDBOX_LIMITS.memory);
      runtime.setMaxStackSize(SANDBOX_LIMITS.stack);
      const deadline = Date.now() + limits.ms;
      runtime.setInterruptHandler(() => Date.now() > deadline);
      const vm = runtime.newContext();
      try {
        const evaluate = (code: string, name: string) => {
          const r = vm.evalCode(code, name);
          if (!r.error) return r.value;
          // Read as strings only: the error is the code's own object, and could be anything.
          const text = (key: string) => {
            const h = vm.getProp(r.error!, key);
            const t = vm.typeof(h) === "string" ? vm.getString(h) : "";
            h.dispose();
            return t;
          };
          const [kind, message, stack] = [text("name"), text("message"), text("stack")];
          r.error.dispose();
          if (message === "interrupted") throw problem("SANDBOX_TIMEOUT", `this component's code ran longer than ${limits.ms} ms and was stopped`);
          if (message === "out of memory") throw problem("SANDBOX_MEMORY", "this component's code used too much memory and was stopped");
          const line = /component\.js:(\d+)/.exec(stack)?.[1];
          throw problem("SANDBOX_ERROR", `${[kind, message.slice(0, 500)].filter(Boolean).join(": ") || "this component's code failed"}${line ? ` (line ${line})` : ""}`);
        };
        evaluate(source, "component.js").dispose();
        const input = vm.newString(call);
        vm.setProp(vm.global, "__call", input);
        input.dispose();
        const out = evaluate(DRIVER, "matter.js");
        const json = vm.typeof(out) === "string" ? vm.getString(out) : "";
        out.dispose();
        if (byteLength(json) > SANDBOX_LIMITS.bytes) throw problem("SANDBOX_OUTPUT", `this component's code returned more than ${SANDBOX_LIMITS.bytes} bytes`);
        let reply: { missing?: true; value?: unknown };
        try {
          reply = JSON.parse(json) as typeof reply;
        } catch {
          throw problem("SANDBOX_OUTPUT", "this component's code returned something that isn't plain data");
        }
        if (reply.missing) throw problem("SANDBOX_MISSING", `this component's code has no ${fn} function`);
        return reply.value;
      } finally {
        try {
          vm.dispose();
          runtime.dispose();
        } catch {
          // Code that ran out of memory can leave the engine unable to clean up. Its whole world is
          // that WebAssembly memory, so drop it; the next call loads a new one.
          loading = undefined;
        }
      }
    },
  };
};

// ---------- the worker around it ----------

/** The little of a Worker this needs, so tests can stand in for one. */
export type WorkerLike = { postMessage(message: unknown): void; terminate(): unknown; onmessage: ((e: { data: unknown }) => void) | null; onerror: ((e: { message?: string }) => void) | null };
export type SandboxReply = { ok: true; value: unknown } | { ok: false; error: { code: string; message: string } };

/** What the worker's own file does with a message. */
export const answer = async (interpreter: Sandbox, call: SandboxCall): Promise<SandboxReply> => {
  try {
    return { ok: true, value: await interpreter.run(call) };
  } catch (e) {
    return { ok: false, error: typeof e === "object" && e !== null && "code" in e && "message" in e ? problem(String(e.code), String(e.message)) : problem("SANDBOX_ERROR", e instanceof Error ? e.message : String(e)) };
  }
};

/** Runs each call in a worker that is killed if it overstays, whatever the code inside is doing. */
export const pooledSandbox = (spawn: () => WorkerLike, limits: { hardMs: number } = SANDBOX_LIMITS): Sandbox & { close(): void } => {
  const idle: WorkerLike[] = [];
  const running = new Set<() => void>(); // how to stop each call that has a worker
  const queue: { begin: () => void; quit: () => void }[] = [];
  const gone = () => problem("CANCELLED", "the app was closed or changed");
  const next = () => {
    while (queue.length && running.size < SANDBOX_LIMITS.workers) queue.shift()!.begin();
  };
  return {
    run: (call, signal) =>
      new Promise((resolve, reject) => {
        packed(call); // throws here, before a worker gets a copy
        if (signal?.aborted) return reject(gone());
        const begin = () => {
          signal?.removeEventListener("abort", waiting.quit);
          let worker: WorkerLike;
          try {
            worker = idle.pop() ?? spawn();
          } catch (e) {
            return reject(problem("SANDBOX_ERROR", e instanceof Error ? e.message : String(e)));
          }
          const finish = (keep: boolean, settle: () => void) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            worker.onmessage = worker.onerror = null;
            running.delete(stop);
            if (keep) idle.push(worker);
            else worker.terminate();
            settle();
            next();
          };
          const stop = () => finish(false, () => reject(gone()));
          const timer = setTimeout(() => finish(false, () => reject(problem("SANDBOX_TIMEOUT", "this component's code wouldn't stop, so it was shut down"))), limits.hardMs);
          running.add(stop);
          signal?.addEventListener("abort", stop);
          worker.onmessage = ({ data }) => {
            const r = data as SandboxReply; // our own worker file wrote it
            finish(true, () => (r.ok ? resolve(r.value) : reject(r.error)));
          };
          worker.onerror = (e) => finish(false, () => reject(problem("SANDBOX_ERROR", e.message ?? "the sandbox stopped")));
          try {
            worker.postMessage(call);
          } catch (e) {
            finish(false, () => reject(problem("SANDBOX_INPUT", e instanceof Error ? e.message : String(e))));
          }
        };
        const waiting = {
          begin,
          quit: () => {
            queue.splice(queue.indexOf(waiting), 1);
            reject(gone());
          },
        };
        if (queue.length >= SANDBOX_LIMITS.queued) return reject(problem("SANDBOX_BUSY", "too much component code is waiting to run"));
        queue.push(waiting);
        signal?.addEventListener("abort", waiting.quit, { once: true });
        next();
      }),
    close() {
      for (const w of [...queue]) w.quit();
      for (const stop of [...running]) stop();
      for (const w of idle) w.terminate();
      idle.length = 0;
    },
  };
};
