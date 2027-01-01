// The block that stands for a sandboxed component: inputs, settings and state go into its code, and
// outputs, events and the next state come back. Nothing it returns is trusted; every payload still
// goes through the session's contract checks.
//
//   run({ inputs, config, state })                    after any input, setting or state change
//   onEvent(port, payload, { inputs, config, state }) for an event input
//   onAction(port, payload, { ... })                  for an action input; must return a result
//
// Each returns { outputs?, state?, emit?: [{ port, payload }], result? }.
import { schemaCheck, type ActionResult } from "@matter/protocol";
import type { BlockContext, BlockImplementation, HostError, PortState, Settled } from "./session.js";
import type { SandboxCall } from "./sandbox.js";

type Returned = { outputs?: Record<string, unknown>; state?: Record<string, unknown>; emit?: { port: string; payload?: unknown }[]; result?: ActionResult };

const check = schemaCheck({
  type: "object",
  additionalProperties: false,
  properties: {
    outputs: { type: "object" },
    state: { type: "object", maxProperties: 64 },
    emit: { type: "array", maxItems: 16, items: { type: "object", required: ["port"], additionalProperties: false, properties: { port: { type: "string" }, payload: {} } } },
    result: { type: "object" },
  },
});

// `tail` keeps one component's calls in order, so an event never works from state a run is about to replace.
// `inputs` counts arrivals, so a late answer can tell whether it was worked out from what's there now.
type Live = { state: Record<string, unknown>; tail: Promise<unknown>; calls: number; inputs: number };
const live = new WeakMap<BlockContext, Live>();

const sourceOf = (ctx: BlockContext) => (ctx.manifest.entry.type === "sandboxed" ? ctx.manifest.entry.source : "");
const ports = (ctx: BlockContext, dir: "inputs" | "outputs") => Object.entries(ctx.manifest.ports[dir] ?? {}).filter(([, p]) => p.type === "value" || p.type === "query").map(([name]) => name);

/** Inputs as the code sees them (null where nothing has arrived), or what its outputs should say instead. */
const gather = (ctx: BlockContext): { inputs: Record<string, unknown> } | { waiting: PortState } => {
  const inputs: Record<string, unknown> = {};
  for (const name of ports(ctx, "inputs")) {
    const s = ctx.input(name);
    if (s.status === "loading") return { waiting: s };
    if (s.status === "failed") return { waiting: { status: "failed", error: `${name}: ${s.error}` } };
    inputs[name] = s.status === "ready" ? s.value : null;
  }
  return { inputs };
};

const call = (ctx: BlockContext, fn: SandboxCall["fn"], extra: unknown[], inputs: Record<string, unknown>, signal: AbortSignal): Promise<Returned> => {
  const st = live.get(ctx)!;
  const turn = st.tail.then(async () => {
    if (signal.aborted) throw { code: "CANCELLED", message: "the app was closed or changed" } satisfies HostError;
    if (!ctx.sandbox) throw { code: "UNSUPPORTED", message: "packaged code can't run here" } satisfies HostError;
    const seen = st.state;
    const r = await ctx.sandbox.run({ source: sourceOf(ctx), fn, args: [...extra, { inputs, config: ctx.config, state: seen }] }, signal);
    const problems = check(r ?? {});
    if (problems.length) throw { code: "SANDBOX_OUTPUT", message: `this component's code returned something Matter can't use: ${problems[0]!.path || "/"} ${problems[0]!.message}` } satisfies HostError;
    const out = (r ?? {}) as Returned; // `check` just passed it
    // Only state the component declared; a stray key would be lost in the view and live on unseen.
    const extraKey = Object.keys(out.state ?? {}).find((k) => !(k in (ctx.manifest.state ?? {})));
    if (extraKey) throw { code: "SANDBOX_OUTPUT", message: `this component's code set ${extraKey}, which isn't in its state` } satisfies HostError;
    if (signal.aborted) return out; // a superseded run changes nothing
    // A key the person changed meanwhile is theirs: the code was working from the old value.
    st.state = { ...st.state, ...Object.fromEntries(Object.entries(out.state ?? {}).filter(([k]) => st.state[k] === seen[k])) };
    return out;
  });
  st.tail = turn.catch(() => undefined); // the caller reports it; the next call still gets its turn
  return turn;
};

// `current`: the inputs this was worked out from are still the ones there are.
const apply = (ctx: BlockContext, r: Returned, current: boolean) => {
  const outs = ports(ctx, "outputs");
  for (const [name, value] of Object.entries((current && r.outputs) || {})) {
    if (!outs.includes(name)) ctx.log("error", "PORT_UNKNOWN", `its code set ${name}, which isn't one of its outputs`);
    else if (!ctx.publish(name, { status: "ready", value })) ctx.publish(name, { status: "failed", error: `its code gave ${name} something that port can't carry` });
  }
  ctx.show({ status: "ready", value: live.get(ctx)!.state });
  for (const e of r.emit ?? []) ctx.emit(e.port, e.payload ?? {});
};

const failAll = (ctx: BlockContext, e: HostError, current: boolean) => {
  ctx.log("error", e.code, e.message);
  if (current) for (const name of ports(ctx, "outputs")) ctx.publish(name, { status: "failed", error: e.message });
};

const stillCurrent = (ctx: BlockContext, inputs: number) => live.get(ctx)?.inputs === inputs && "inputs" in gather(ctx);
const settle = (ctx: BlockContext, inputs: number) => (r: Settled<Returned>) => (r.ok ? apply(ctx, r.value, stillCurrent(ctx, inputs)) : failAll(ctx, r.error, stillCurrent(ctx, inputs)));

const run = (ctx: BlockContext) => {
  const g = gather(ctx);
  if ("waiting" in g) {
    ctx.cancel("run"); // it was working from inputs that are gone
    return ports(ctx, "outputs").forEach((name) => ctx.publish(name, g.waiting));
  }
  ctx.task("run", (signal) => call(ctx, "run", [], g.inputs, signal), settle(ctx, live.get(ctx)!.inputs));
};

// A press while an input is still loading works with what there is.
const sofar = (ctx: BlockContext) => {
  const g = gather(ctx);
  return "inputs" in g ? g.inputs : {};
};

export const sandboxedBlock: BlockImplementation = {
  start(ctx) {
    live.set(ctx, { state: structuredClone(ctx.manifest.state ?? {}), tail: Promise.resolve(), calls: 0, inputs: 0 });
    ctx.show({ status: "ready", value: live.get(ctx)!.state });
    run(ctx);
  },
  update(ctx) {
    live.get(ctx)!.inputs++;
    run(ctx);
  },
  event(ctx, port, payload) {
    const inputs = sofar(ctx);
    const arrivals = live.get(ctx)!.inputs;
    // Its own key each time: a second click isn't a newer version of the first one.
    ctx.task(`event${live.get(ctx)!.calls++}`, (signal) => call(ctx, "onEvent", [port, payload], inputs, signal), (r) => {
      settle(ctx, arrivals)(r);
      if (r.ok && r.value.state) run(ctx);
    });
  },
  async perform(ctx, port, payload, _meta, signal) {
    const arrivals = live.get(ctx)!.inputs;
    const r = await call(ctx, "onAction", [port, payload], sofar(ctx), signal);
    if (signal.aborted) return { ok: false, code: "CANCELLED", message: "the app was closed or changed while this ran" };
    apply(ctx, r, stillCurrent(ctx, arrivals));
    if (r.state) run(ctx);
    return r.result ?? { ok: true };
  },
  change(ctx, key, value) {
    const st = live.get(ctx)!;
    if (!(key in st.state)) return ctx.log("error", "STATE_UNKNOWN", `${key} isn't in this component's state`);
    st.state = { ...st.state, [key]: value };
    ctx.show({ status: "ready", value: st.state });
    run(ctx);
  },
  dispose: (ctx) => void live.delete(ctx),
};
