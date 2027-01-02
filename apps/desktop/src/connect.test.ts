import { describe, expect, it } from "vitest";
import { validateGraph, type Graph, type Manifest } from "@matter/protocol";
import { applyPatch, type PatchOp } from "@matter/runtime";
import { blankGraph, graphFromTemplate } from "./apps";
import { packages as builtIn } from "./builtins";
import { GROUPS, groupOf, pickable, search, takesAndGives } from "./catalog";
import { addOps, copyOps, linksInto, obvious, placeOps, sourcesFor, stepIn, swapOps } from "./connect";
import { draftOf } from "./draft";
import { shelf } from "./install";
import { removeOps } from "./simple";
import { templates } from "./templates";

const packages = new Map<string, Manifest>([...builtIn, ...shelf]);
const block = (name: string, version = "1.0.0") => packages.get(`${name.includes(".") ? name : `matter.${name}`}@${version}`)!;
const after = (g: Graph, ops: PatchOp[]) => {
  const r = applyPatch(g, ops);
  if (!r.ok) throw new Error(r.diagnostics[0]!.message);
  return r.graph;
};
const wrong = (g: Graph) => validateGraph(g, packages).diagnostics.filter((d) => d.severity === "error");
const wires = (g: Graph) => g.edges.map((e) => `${e.from.instance}.${e.from.port}>${e.to.instance}.${e.to.port}`);
/** Adds blocks one after another, each beside the last, the way someone fills an empty app. */
const pile = (...names: string[]) =>
  names.reduce<{ g: Graph; near?: string }>(({ g, near }, name) => {
    const { id, ops } = addOps(g, packages, block(name), { region: "main", ...(near ? { near } : {}) });
    return { g: after(g, ops), near: id };
  }, { g: blankGraph("a") }).g;
const order = (g: Graph) => g.layout.panels.map((p) => `${p.region}:${p.instance}`);

describe("adding a block", () => {
  it("builds a working app from nothing, with nobody drawing a line", () => {
    const g = pile("text-editor", "parse-csv", "filter-rows", "data-table");
    expect(wrong(g)).toEqual([]);
    expect(wires(g)).toEqual(["textEditor.text>parseCsv.text", "parseCsv.rows>filterRows.rows", "filterRows.rows>dataTable.rows"]);
    expect(g.instances.parseCsv!.config).toEqual({ separator: "Work it out", header: true, numbers: true });
  });

  it("asks instead of guessing when two connections would do equally well", () => {
    const g = pile("text-editor");
    const { link, choices, ops } = addOps(g, packages, block("compare-text"), { region: "main", near: "textEditor" });
    expect(link).toBeUndefined();
    expect(choices).toBeGreaterThan(1);
    expect(ops.some((o) => o.op === "connect")).toBe(false);
  });

  it("puts a figure where the figure goes, not in what it's out of", () => {
    const counted = applyPatch(blankGraph("a"), [{ op: "addInstance", id: "n", package: "matter.calculate@1.0.0", config: { formula: "2" } }]);
    if (!counted.ok) throw new Error("no calculator");
    const into = addOps(counted.graph, packages, block("card"), { region: "main", near: "n" });
    expect(wires(after(counted.graph, into.ops))).toEqual(["n.result>card.value"]);
  });

  it("never connects what a block could only make do with", () => {
    const g = pile("text-editor");
    expect(linksInto(g, packages, "textEditor", block("data-table"))).toContainEqual({ from: "textEditor.text", to: "rows", exact: false });
    expect(addOps(g, packages, block("data-table"), { region: "main", near: "textEditor" }).link).toBeUndefined();
  });

  it("doesn't mistake a complaint for the text", () => {
    expect(addOps(pile("parse-csv"), packages, block("markdown"), { region: "main", near: "parseCsv" }).link).toBeUndefined();
  });

  it("gives a button one job, not two", () => {
    const g = pile("button", "summarise");
    expect(wires(g)).toEqual(["button.press>summarise.ask"]);
    expect(wires(after(g, addOps(g, packages, block("rewrite-text"), { region: "main", near: "button" }).ops))).toEqual(wires(g));
  });

  it("goes exactly where it was asked to", () => {
    const g = pile("text-editor", "text-stats");
    const { ops } = addOps(g, packages, block("find-replace"), { region: "main", before: "textStats", near: "textEditor" });
    expect(order(after(g, ops))).toEqual(["main:textEditor", "main:findReplace", "main:textStats"]);
  });

  it("leaves every starter sound, whatever is added to it", () => {
    for (const t of templates) {
      const g = graphFromTemplate(t, "a");
      for (const m of pickable()) {
        const next = after(g, addOps(g, packages, m, { region: "main", near: g.layout.panels[0]!.instance }).ops);
        // A block may still need a setting only its person can choose; its connections must be right.
        expect(wrong(next).filter((d) => d.code !== "CONFIG_INVALID").map((d) => `${t.id} + ${m.id}: ${d.message}`)).toEqual([]);
      }
    }
  });
});

describe("what may feed an input", () => {
  const g = pile("number-input", "text-editor", "checkbox", "calculate");
  it("is only what the contracts allow, best first", () => {
    expect(sourcesFor(g, packages, "calculate", "b").map((s) => s.from)).toEqual(["numberInput.value"]);
    expect(sourcesFor(g, packages, "calculate", "nope")).toEqual([]);
    expect(obvious([])).toBeUndefined();
  });
  it("is refused by the draft too, if it's forced", () => {
    const { diagnostics } = draftOf(g, [{ op: "connect", from: "textEditor.text", to: "calculate.a" }], packages);
    expect(diagnostics.some((d) => d.severity === "error")).toBe(true);
  });
});

describe("moving", () => {
  const g = after(pile("text-editor", "text-stats", "markdown"), [{ op: "setPanel", instance: "textStats", title: "Tally", size: "large", when: "textEditor.nope" }]);
  it("goes up, down and across, and keeps the panel's settings", () => {
    expect(stepIn(g, "textEditor", -1)).toBeNull();
    expect(stepIn(g, "markdown", 1)).toBeNull();
    const up = after(g, placeOps(g, "markdown", "main", stepIn(g, "markdown", -1)!.before));
    expect(order(up)).toEqual(["main:textEditor", "main:markdown", "main:textStats"]);
    const down = after(g, placeOps(g, "textEditor", "main", stepIn(g, "textEditor", 1)!.before));
    expect(order(down)).toEqual(["main:textStats", "main:textEditor", "main:markdown"]);
    expect(after(g, placeOps(g, "textStats", "right")).layout.panels.at(-1)).toEqual({ instance: "textStats", region: "right", title: "Tally", size: "large", when: { instance: "textEditor", port: "nope" } });
  });
  it("is nothing at all when it's dropped where it was", () => {
    expect(placeOps(g, "textStats", "main", "markdown")).toEqual([]);
    expect(placeOps(g, "textStats", "main", "textStats")).toEqual([]);
    expect(placeOps(g, "markdown", "main")).toEqual([]);
  });
});

describe("copying, swapping and removing", () => {
  it("copies settings and what feeds it, but not what it sets off", () => {
    const g = after(pile("text-editor", "button", "summarise"), [{ op: "connect", from: "textEditor.text", to: "summarise.text" }, { op: "setPanel", instance: "summarise", title: "In short" }]);
    const { id, ops } = copyOps(g, packages, "summarise");
    const next = after(g, ops);
    expect(wrong(next)).toEqual([]);
    expect(wires(next).filter((w) => w.includes(id))).toEqual([`textEditor.text>${id}.text`]);
    expect(next.instances[id]).toEqual(g.instances.summarise);
    expect(next.layout.panels.at(-1)).toEqual({ instance: id, region: "main", title: "In short" });
  });

  it("keeps the connections that still fit, and says how many didn't", () => {
    const g = pile("text-editor", "parse-csv", "sort-rows", "data-table");
    const same = swapOps(g, packages, "sortRows", block("filter-rows"));
    expect(same.lost).toBe(0);
    expect(wires(after(g, same.ops))).toEqual(wires(g));
    const other = swapOps(g, packages, "sortRows", block("statistics"));
    expect(other.lost).toBe(1);
    expect(wrong(after(g, other.ops))).toEqual([]);
  });

  it("moves a connection to the new block's own name for the same thing", () => {
    const g = pile("text-editor", "parse-csv", "sort-rows");
    const next = after(g, swapOps(g, packages, "sortRows", block("format-json")).ops);
    expect(wires(next)).toContain("parseCsv.rows>sortRows.data");
  });

  it("lets go of a panel that waited for a yes the new block can't say", () => {
    const g = after(pile("checkbox", "text-editor"), [{ op: "setPanel", instance: "textEditor", when: "checkbox.value" }]);
    expect(wrong(after(g, swapOps(g, packages, "checkbox", block("number-input")).ops))).toEqual([]);
  });

  it("can take any block out of any starter and leave it sound", () => {
    for (const t of templates) {
      const g = graphFromTemplate(t, "a");
      for (const p of g.layout.panels) expect(wrong(after(g, removeOps(g, p.instance))), `${t.id} - ${p.instance}`).toEqual([]);
    }
  });
});

describe("the list to pick from", () => {
  const all = pickable();
  it("has each block once, newest version, whether or not it's installed", () => {
    expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
    expect(all.find((m) => m.id === "matter.table")!.version).toBe("1.1.0");
    expect(all.some((m) => m.id === "matter.parse-csv")).toBe(true);
  });
  it("puts each where someone would look", () => {
    const where = (id: string) => groupOf(all.find((m) => m.id === `matter.${id}`)!);
    expect([where("parse-csv"), where("text-stats"), where("calculate"), where("chart"), where("text-editor"), where("file-picker"), where("summarise"), where("form"), where("all-of")]).toEqual([...GROUPS]);
  });
  it("finds by name first, then by what it does", () => {
    expect(search(all, "chart")[0]!.id).toBe("matter.chart");
    expect(search(all, "email address").map((m) => m.id)).toContain("matter.extract-pattern");
    expect(search(all, "zzz")).toEqual([]);
  });
  it("says what goes in and comes out without naming a schema", () => {
    for (const m of all) expect(takesAndGives(m), m.id).not.toMatch(/matter\.|@/);
  });
});
