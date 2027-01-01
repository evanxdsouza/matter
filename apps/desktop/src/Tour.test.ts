import { describe, expect, it } from "vitest";
import { STEPS, stepAfter } from "./Tour";
import { blankGraph, graphFromTemplate } from "./apps";
import { packages } from "./builtins";
import { draftOf } from "./draft";
import { addNote } from "./simple";
import { templates } from "./templates";

const at = (id: string) => STEPS.findIndex((s) => s.id === id);

describe("the tutorial", () => {
  it("waits for a real save, not just a visit to Change", () => {
    expect(stepAfter(at("change"), { mode: "app", revision: 1 }, 1)).toBe(at("change"));
    expect(stepAfter(at("change"), { mode: "change", revision: 1 }, 1)).toBe(at("add"));
    expect(stepAfter(at("add"), { mode: "change", revision: 1 }, 1)).toBe(at("add"));
    expect(stepAfter(at("add"), { mode: "app", revision: 2 }, 1)).toBe(at("history"));
  });

  it("counts saves from where it started, so a replay on an old app still waits", () => {
    expect(stepAfter(at("add"), { mode: "change", revision: 9 }, 9)).toBe(at("add"));
  });

  it("asks for a note every starting app can save", () => {
    for (const graph of [blankGraph("a"), ...templates.map((t) => graphFromTemplate(t, "a"))]) {
      const { diagnostics } = draftOf(graph, addNote(graph, "hello"), packages);
      expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    }
  });
});
