import { describe, expect, it } from "vitest";
import { MemoryRevisionStore, createApp } from "@matter/runtime";
import type { Manifest } from "@matter/protocol";
import { runTurn, type Pending, type PendingComponent, type Reply, type Turn } from "./agent";
import { approve } from "./draft";
import { packages } from "./builtins";
import { researchGrants, researchKit } from "./testing";

const setup = async () => {
  const store = new MemoryRevisionStore();
  await createApp(store, packages, researchKit(), researchGrants);
  let pending: Pending | undefined;
  return { store, ctx: { store, packages, appId: "research", onPending: (p: Pending) => (pending = p) }, pending: () => pending };
};

// Plays back canned replies and records what each request carried.
const script = (...replies: Reply[]) => {
  const seen: Turn[][] = [];
  return { seen, step: async (h: Turn[]) => (seen.push(structuredClone(h)), replies.shift()!) };
};

const call = (id: string, name: string, input: unknown): Reply => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const say = (t: string): Reply => ({ stop_reason: "end_turn", content: [{ type: "text", text: t }] });

const hideTasks = { reason: "Tasks isn't needed", ops: [{ op: "removePanel", instance: "tasks" }] };

describe("runTurn", () => {
  it("reads, proposes, and leaves the workspace untouched until the person approves", async () => {
    const { store, ctx, pending } = await setup();
    const before = (await store.head("research"))!.id;
    const s = script(call("t1", "read_workspace", {}), call("t2", "propose_change", hideTasks), say("I'd hide Tasks."));
    const out = await runTurn([], "hide tasks", s.step, ctx);

    expect(out.said).toEqual(["I'd hide Tasks."]);
    expect((await store.head("research"))!.id).toBe(before);
    const read = s.seen[1]!.at(-1)!.content[0]!;
    expect(String(read.content)).toContain('"appId":"research"');
    const seen = JSON.parse(String(read.content));
    expect(Object.keys(seen)).toEqual(["revision", "graph", "packages", "connections", "problems", "collections"]);
    expect(seen.collections).toMatch(/not shared/);
    expect(seen.connections.find((c: { id: string }) => c.id === "pick-source")).toEqual({ id: "pick-source", carries: "matter.selection@1", accepts: "matter.selection@1" });

    const p = pending()!;
    const done = await approve(store, packages, p.proposal, p.preview);
    expect(done.ok && done.revision.author).toBe("user");
    expect(done.ok && done.revision.graph.layout.panels.some((x) => x.instance === "tasks")).toBe(false);
  });

  it("a declined proposal changes nothing", async () => {
    const { store, ctx, pending } = await setup();
    const before = await store.head("research");
    await runTurn([], "hide tasks", script(call("t1", "propose_change", hideTasks), say("Done?")).step, ctx);
    expect(pending()).toBeDefined();
    expect(await store.head("research")).toEqual(before);
    expect(await store.grants("research")).toEqual(new Set(researchGrants));
  });

  it("sends problems back so the model can fix them, and shows nothing", async () => {
    const { ctx, pending } = await setup();
    const bad = { reason: "wire it", ops: [{ op: "connect", from: "sources.file", to: "notes.passage" }] };
    const s = script(call("t1", "propose_change", bad), call("t2", "propose_change", { reason: "x", ops: [{ op: "commit" }] }), say("Sorry."));
    await runTurn([], "connect", s.step, ctx);
    const results = s.seen.slice(1).map((h) => h.at(-1)!.content[0]!);
    expect(results.every((r) => r.is_error === true)).toBe(true);
    expect(String(results[0]!.content)).toContain("not compatible");
    expect(pending()).toBeUndefined();
  });

  it("drops what a refusing model said before a fallback", async () => {
    const { ctx } = await setup();
    const history: Turn[] = [];
    const reply: Reply = { stop_reason: "end_turn", content: [
      { type: "thinking", thinking: "" }, { type: "fallback", from: {}, to: {} }, { type: "text", text: "Hi" },
    ] };
    await runTurn(history, "hello", script(reply).step, ctx);
    expect(history[1]!.content.map((b) => b.type)).toEqual(["fallback", "text"]);
  });

  it("gives up after a bounded number of steps", async () => {
    const { ctx } = await setup();
    const loop = Array.from({ length: 20 }, (_, i) => call(`t${i}`, "read_workspace", {}));
    const out = await runTurn([], "go", script(...loop).step, ctx);
    expect(out.said.at(-1)).toMatch(/Stopped/);
  });

  it("sees collection structure only when the person allowed it", async () => {
    const { ctx } = await setup();
    const shapes = [{ id: "notes", schema: "matter.note@1.0.0", fields: ["content", "page"] }];
    const s = script(call("t1", "read_workspace", {}), say("ok"));
    await runTurn([], "what's in notes?", s.step, { ...ctx, collections: async () => shapes });
    expect(JSON.parse(String(s.seen[1]!.at(-1)!.content[0]!.content)).collections).toEqual(shapes);
  });
});

describe("proposing a component", () => {
  const shout: Manifest = {
    apiVersion: "matter/v2", kind: "component", runtime: 1, id: "my.shout", version: "1.0.0", title: "Shout", description: "Makes text loud.",
    ports: { inputs: { text: { type: "value", schema: "matter.text@1" } }, outputs: { text: { type: "value", schema: "matter.text@1" } } },
    entry: { type: "sandboxed", language: "javascript", source: "const run = ({ inputs }) => ({ outputs: { text: (inputs.text ?? '').toUpperCase() } });" },
    tests: [{ name: "loud", inputs: { text: "hi" }, expect: { outputs: { text: "HI" } } }],
  };
  const propose = async (manifest: unknown, ok = true) => {
    const { ctx } = await setup();
    const shown: PendingComponent[] = [];
    const s = script(call("t1", "propose_component", { reason: "louder", manifest }), say("There."));
    await runTurn([], "make it loud", s.step, { ...ctx, onComponent: (p) => shown.push(p), test: async () => [{ name: "loud", ok, problems: ok ? [] : ["text is hi"] }] });
    return { shown, heard: s.seen[1]!.at(-1)!.content[0]! };
  };

  it("shows a sound one to the person and installs nothing", async () => {
    const { shown, heard } = await propose(shout);
    expect(shown.map((p) => p.manifest)).toEqual([shout]);
    expect(String(heard.content)).toContain("isn't installed yet");
    expect(packages.has("my.shout@1.0.0")).toBe(false);
  });

  it("sends back one that reaches too far, fails its tests or brings none", async () => {
    const { tests: _none, ...untested } = shout;
    for (const [manifest, ok, why] of [
      [{ ...shout, capabilities: ["net.fetch"] }, true, "can't be given access"],
      [shout, false, "text is hi"],
      [untested, true, "no tests"],
      [{ ...shout, entry: { type: "native", path: "x" } }, true, "composite or sandboxed"],
    ] as const) {
      const { shown, heard } = await propose(manifest, ok);
      expect(shown).toEqual([]);
      expect(heard.is_error).toBe(true);
      expect(String(heard.content)).toContain(why);
    }
  });

  it("can read one installed package whole", async () => {
    const { ctx } = await setup();
    const s = script(call("t1", "read_workspace", { package: "matter.fetch@1.0.0" }), say("ok"));
    await runTurn([], "look", s.step, ctx);
    expect(JSON.parse(String(s.seen[1]!.at(-1)!.content[0]!.content))).toEqual(packages.get("matter.fetch@1.0.0"));
  });
});
