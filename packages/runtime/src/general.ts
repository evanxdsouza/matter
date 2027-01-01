// Blocks for apps that aren't about records: text, files, the web, kept values and a model. Each
// reaches outside only through `ctx.host`, where the host checks it again.
import { schemaCheck, type ActionResult } from "@matter/protocol";
import type { BlockContext, BlockImplementation, HostError, PortState } from "./session.js";

const ready = (value: unknown): PortState => ({ status: "ready", value });
const NONE: PortState = { status: "unset" };
const fail = (code: string, message: string): ActionResult => ({ ok: false, code, message });

/** A dotted path into plain data: "items.0.title". Own properties only; null when it isn't there. */
export const pickPath = (data: unknown, path: string): unknown => {
  let at = data;
  for (const key of path.split(".").filter(Boolean)) {
    if (typeof at !== "object" || at === null || !Object.hasOwn(at, key)) return null;
    at = (at as Record<string, unknown>)[key];
  }
  return at ?? null;
};
export const asText = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2));

const input = <T,>(ctx: BlockContext, port: string): T | undefined => {
  const s = ctx.input(port);
  return s.status === "ready" ? (s.value as T) : undefined; // the session checked it against the port
};

/** Passes an input's trouble on to `outs`. True if there is a value to work with. */
const arrived = (ctx: BlockContext, port: string, outs: string[]) => {
  const s = ctx.input(port);
  if (s.status === "ready" && s.value !== null) return true;
  const next: PortState = s.status === "failed" ? { status: "failed", error: s.error } : s.status === "loading" ? s : NONE;
  outs.forEach((o) => ctx.publish(o, next));
  return false;
};

const load = (ctx: BlockContext) => {
  ctx.publish("text", { status: "loading" });
  ctx.task("load", (signal) => ctx.host("net.fetch", { url: ctx.config.url }, signal) as Promise<{ text: string; status: number; type: string; url: string }>, (r) => {
    const error: HostError | undefined = !r.ok ? r.error : r.value.status >= 400 ? { code: "HTTP_STATUS", message: `${new URL(r.value.url).host} answered with an error (${r.value.status})` } : undefined;
    ctx.publish("text", r.ok && !error ? ready(r.value.text) : { status: "failed", error: error!.message });
    ctx.publish("info", r.ok ? ready({ status: r.value.status, type: r.value.type, url: r.value.url }) : NONE);
    // Last: a good value on any output counts as recovered and would clear it.
    if (error) ctx.log(/GRANT|SCOPE/.test(error.code) ? "denied" : "error", error.code, error.message);
  });
};

const schemaOf = (ctx: BlockContext) => {
  const s = ctx.config.schema as Record<string, unknown> | undefined;
  return s && Object.keys(s).length ? s : undefined;
};

const chosen = new WeakMap<BlockContext, string>(); // the picked item, as JSON

export const generalImplementations: [string, BlockImplementation][] = [
  ["builtin:textEditor", {
    viewOutputs: ["text"],
    start: (ctx) => void ctx.publish("text", ready(ctx.config.initial ?? "")),
    event: (ctx) => void ctx.publish("text", ready(ctx.config.initial ?? "")),
  }],
  ["builtin:textView", {}],
  ["builtin:itemList", {
    update: (ctx) => {
      const items = input<unknown>(ctx, "items");
      const was = ctx.input("items");
      if (was.status === "failed") return void ctx.publish("selected", { status: "failed", error: was.error });
      if (items !== undefined && items !== null && !Array.isArray(items)) return ctx.log("error", "NOT_A_LIST", "what's connected here isn't a list");
      // A refreshed list keeps the selection only while that item is still in it.
      const kept = chosen.get(ctx);
      if (kept !== undefined && !(Array.isArray(items) && items.some((i) => JSON.stringify(i) === kept))) {
        chosen.delete(ctx);
        ctx.publish("selected", ready(null));
      }
    },
    // Takes the item's place in the list, so a view can't hand on something that was never in it.
    change: (ctx, key, index) => {
      const items = input<unknown[]>(ctx, "items");
      if (key !== "picked" || !Array.isArray(items) || typeof index !== "number" || !(index in items)) return;
      chosen.set(ctx, JSON.stringify(items[index]));
      ctx.publish("selected", ready(items[index]));
      ctx.emit("chosen", items[index]);
    },
  }],
  ["builtin:pick", { compute: ({ data }, ctx) => { const value = pickPath(data, String(ctx.config.path ?? "")); return { value, text: asText(value) }; } }],
  ["builtin:filePicker", {
    perform: async (ctx, _port, _payload, _meta, signal) => {
      const file = await ctx.host("file.pick", { accept: ctx.config.accept ?? ["pdf", "text"] }, signal);
      if (file === null) return { ok: true }; // the person closed the picker; what was there stays
      if (!ctx.publish("file", ready(file))) return fail("INVALID_PAYLOAD", "that file can't be used here");
      ctx.emit("picked", file);
      return { ok: true };
    },
  }],
  ["builtin:documentText", {
    update: (ctx) => {
      // No file any more: an empty task under the same key drops whatever is still being read.
      if (!arrived(ctx, "file", ["text", "info"])) return ctx.task("read", async () => null, () => undefined);
      const file = input<{ assetId: string; mime: string; name: string }>(ctx, "file")!;
      ctx.publish("text", { status: "loading" });
      ctx.task("read", (signal) => ctx.host("document.extract", file, signal) as Promise<{ text: string; info: unknown }>, (r) => {
        if (r.ok) {
          ctx.publish("text", ready(r.value.text));
          ctx.publish("info", ready(r.value.info));
          return;
        }
        ctx.log("error", r.error.code, r.error.message);
        ctx.publish("text", { status: "failed", error: r.error.message });
        ctx.publish("info", NONE);
      });
    },
  }],
  ["builtin:saveFile", {
    perform: async (ctx, _port, _payload, meta, signal) => {
      const text = input<string>(ctx, "text");
      const result = text === undefined ? fail("NOTHING_TO_SAVE", "there's nothing to save yet")
        : await ctx.host("file.export", { name: ctx.config.name ?? "export.txt", text }, signal).then(
          (r): ActionResult => (r === null ? fail("CANCELLED", "not saved") : { ok: true }),
          (e: HostError): ActionResult => fail(e.code, e.message),
        );
      ctx.emit("done", result, meta);
      return result;
    },
  }],
  ["builtin:fetch", { start: load, event: load }],
  ["builtin:keptValue", {
    start: (ctx) => {
      ctx.publish("value", { status: "loading" });
      ctx.task("state", (signal) => ctx.host("state.get", { key: ctx.config.key ?? "value" }, signal), (r) => {
        if (!r.ok) ctx.log("error", r.error.code, r.error.message);
        ctx.publish("value", r.ok ? ready(r.value ?? null) : { status: "failed", error: r.error.message });
      });
    },
    event: (ctx, port, payload) => {
      const value = port === "clear" ? null : payload;
      // Shown once it's really saved, so what's on screen is what will be there next time.
      ctx.task("state", (signal) => ctx.host("state.set", { key: ctx.config.key ?? "value", value }, signal), (r) => {
        if (r.ok) ctx.publish("value", ready(value));
        else ctx.log("error", r.error.code, r.error.message);
      });
    },
  }],
  ["builtin:askModel", {
    perform: async (ctx, _port, _payload, meta, signal) => {
      const text = input<unknown>(ctx, "text");
      const schema = schemaOf(ctx);
      const work = async (): Promise<ActionResult> => {
        if (text === undefined || text === null || text === "") return fail("NOTHING_TO_ASK", "there's nothing to ask about yet");
        const r = (await ctx.host("ai.generate", { instructions: ctx.config.instructions ?? "Summarise this.", text: asText(text), ...(schema ? { schema } : {}) }, signal)) as { text: string; data?: unknown };
        const wrong = schema ? schemaCheck(schema)(r.data) : [];
        if (wrong.length) return fail("MODEL_OUTPUT", `the model's answer isn't the shape this block asks for: ${wrong[0]!.path || "/"} ${wrong[0]!.message}`);
        ctx.publish("answer", ready(r.text));
        ctx.publish("data", ready(r.data ?? null));
        return { ok: true };
      };
      const result = await work().catch((e: HostError) => fail(e.code ?? "FAILED", e.message));
      ctx.emit("done", result, meta);
      return result;
    },
  }],
];
