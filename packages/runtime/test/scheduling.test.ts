// Phase 11 §3: more work than slots, bursts of changes, revisions and disposal mid-flight.
import { describe, expect, it } from "vitest";
import { RUNTIME_LIMITS } from "../src/session.js";
import { createWorld } from "./fake-host.js";
import { assignment, deferred, graph, lib, start, titles } from "./kit.js";

const pin = "student.assignment@1.0.0";
const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, { package: lib("collection-query"), config: { collectionId: "homework" } }]));
const world = () => {
  const w = createWorld([assignment]);
  w.createCollection("planner", "homework", pin, [{ title: "Essay" }]);
  return w;
};

/** A host whose replies wait until you say so, so we can see what's in flight and what's waiting. */
const gated = () => {
  const gates: ReturnType<typeof deferred>[] = [];
  return { gates, delay: () => { const d = deferred(); gates.push(d); return d.promise; }, releaseAll: () => gates.splice(0).forEach((g) => g.release()) };
};

describe("scheduling", () => {
  it("queues work beyond capacity and finishes every block, never more than the limit at once", async () => {
    const w = world();
    const host = gated();
    const n = RUNTIME_LIMITS.concurrentTasks + 9;
    const { session, stop } = start(w, graph("planner", many(n)), { delay: host.delay });
    expect(session.stats()).toEqual({ running: RUNTIME_LIMITS.concurrentTasks, waiting: 9 });
    expect(host.gates).toHaveLength(RUNTIME_LIMITS.concurrentTasks);
    while (host.gates.length) {
      host.releaseAll();
      await new Promise((r) => setTimeout(r, 0));
      expect(session.stats().running).toBeLessThanOrEqual(RUNTIME_LIMITS.concurrentTasks);
    }
    await session.idle();
    for (let i = 0; i < n; i++) expect(titles(session.output(`q${i}`, "records"))).toEqual(["Essay"]);
    stop();
  });

  it("keeps the newest refresh when a burst of changes lands while every slot is busy", async () => {
    const w = world();
    const host = gated();
    const n = RUNTIME_LIMITS.concurrentTasks + 4;
    const { session, stop } = start(w, graph("planner", many(n)), { delay: host.delay });
    const [first] = w.records("planner", "homework");
    // Five edits in a row, each announced, while the first loads are still out.
    for (let v = 1; v <= 5; v++) w.personUpdate("planner", "homework", first!.id, { title: `Essay v${v}`, completed: false });
    expect(session.stats().waiting).toBeLessThanOrEqual(n); // one waiting entry per block, however many notices
    while (host.gates.length) {
      host.releaseAll();
      await new Promise((r) => setTimeout(r, 0));
    }
    await session.idle();
    for (let i = 0; i < n; i++) expect(titles(session.output(`q${i}`, "records"))).toEqual(["Essay v5"]);
    stop();
  });

  it("starts nothing that was waiting once the session is disposed, and drops what was running", async () => {
    const w = world();
    const host = gated();
    const n = RUNTIME_LIMITS.concurrentTasks + 5;
    const { session, stop } = start(w, graph("planner", many(n)), { delay: host.delay });
    const calls = w.calls.length;
    stop();
    expect(session.stats().waiting).toBe(0);
    host.releaseAll();
    await new Promise((r) => setTimeout(r, 0));
    expect(w.calls.length).toBe(calls);
    expect(host.gates).toHaveLength(0);
    for (let i = 0; i < n; i++) expect(session.output(`q${i}`, "records").status).not.toBe("ready");
  });

  it("ignores replies for a revision that was replaced while they were out", async () => {
    const w = world();
    const host = gated();
    const old = start(w, graph("planner", many(3)), { delay: host.delay });
    old.stop();
    const fresh = start(w, graph("planner", many(3), [], undefined, 2));
    await fresh.session.idle();
    host.releaseAll();
    await new Promise((r) => setTimeout(r, 0));
    expect(titles(fresh.session.output("q0", "records"))).toEqual(["Essay"]);
    expect(old.session.output("q0", "records").status).toBe("loading");
    fresh.stop();
  });

  it("starts what a person can see first, but lets the oldest work through every few starts", async () => {
    const w = world();
    const host = gated();
    const n = RUNTIME_LIMITS.concurrentTasks + 8;
    const { session, stop } = start(w, graph("planner", many(n)), { delay: host.delay });
    // Blocks start in id order (q0, q1, q10, …), so work out which ones are waiting, oldest first.
    const running = new Set(w.calls.map((c) => c.instance));
    const waiting = Object.keys(many(n)).sort().filter((id) => !running.has(id));
    const [oldest, youngest] = [waiting[0]!, waiting.at(-1)!];
    session.focus([youngest]);
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      host.gates.shift()!.release();
      await new Promise((r) => setTimeout(r, 0));
      order.push(w.calls.at(-1)!.instance);
    }
    expect(order[0]).toBe(youngest); // the visible block jumped the queue
    expect(order).toContain(oldest); // and the oldest wasn't held back for long
    while (host.gates.length) {
      host.releaseAll();
      await new Promise((r) => setTimeout(r, 0));
    }
    await session.idle();
    stop();
  });
});
