import { describe, expect, it } from "vitest";
import type { Manifest } from "@matter/protocol";
import { createBus, MAX_CHAIN } from "../src/index.js";
import { packages, researchGraph } from "../../../tests/fixtures/research.js";

describe("createBus", () => {
  it("delivers a value along an edge and replays it to late subscribers", () => {
    const bus = createBus(researchGraph(), packages);
    const seen: unknown[] = [];
    bus.subscribe("notes", "source", (v) => seen.push(v));
    bus.emit("sources", "selected", { collectionId: "sources", recordIds: ["a"] });
    expect(seen).toEqual([{ collectionId: "sources", recordIds: ["a"] }]);

    const late: unknown[] = [];
    bus.subscribe("notes", "source", (v) => late.push(v));
    expect(late).toEqual([{ collectionId: "sources", recordIds: ["a"] }]);
  });

  it("ignores outputs with nothing wired to them", () => {
    const bus = createBus(researchGraph(), packages);
    const seen: unknown[] = [];
    bus.subscribe("notes", "source", (v) => seen.push(v));
    bus.emit("sources", "records", []);
    expect(seen).toEqual([]);
  });

  it("stops delivering after unsubscribe", () => {
    const bus = createBus(researchGraph(), packages);
    const seen: unknown[] = [];
    const off = bus.subscribe("notes", "source", (v) => seen.push(v));
    off();
    bus.emit("sources", "selected", 1);
    expect(seen).toEqual([]);
  });

  it("does not replay events", () => {
    const pinger: Manifest = {
      apiVersion: "matter/v1", id: "test.ping", version: "1.0.0", kind: "action", title: "Ping",
      ports: { inputs: { in: { type: "event", schema: "test.ping@1" } }, outputs: { out: { type: "event", schema: "test.ping@1" } } },
      entry: { type: "builtin", handler: "ping" },
    };
    const pkgs = new Map([["test.ping@1.0.0", pinger]]);
    const g = { ...researchGraph(), instances: { a: { package: "test.ping@1.0.0" }, b: { package: "test.ping@1.0.0" } },
      edges: [{ id: "ab", from: { instance: "a", port: "out" }, to: { instance: "b", port: "in" } }], layout: { panels: [] } };
    const bus = createBus(g, pkgs);
    bus.emit("a", "out", "ping");
    const seen: unknown[] = [];
    bus.subscribe("b", "in", (v) => seen.push(v));
    expect(seen).toEqual([]);
  });

  it("throws on a runaway re-entrant chain instead of looping forever", () => {
    const bus = createBus(researchGraph(), packages);
    let hops = 0;
    bus.subscribe("notes", "source", () => {
      hops++;
      bus.emit("sources", "selected", hops);
    });
    expect(() => bus.emit("sources", "selected", 0)).toThrow(/deeper than/);
    expect(hops).toBe(MAX_CHAIN);
  });
});
