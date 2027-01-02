import { describe, expect, it } from "vitest";
import { validateGraph, validateRecord, type Graph } from "@matter/protocol";
import { applyPatch, type PatchOp } from "@matter/runtime";
import { packages } from "./builtins";
import { placeOps } from "./connect";
import { extrasFor, listFor, missing, nameOf, removeOps, renameOps, showDetail, STARTERS, trackerFor, withDetail } from "./simple";

const errorsIn = (g: Graph) => validateGraph(g, packages).diagnostics.filter((d) => d.severity === "error");
const after = (g: Graph, ops: PatchOp[]) => {
  const r = applyPatch(g, ops);
  if (!r.ok) throw new Error(r.diagnostics[0]!.message);
  return r.graph;
};
const stories = () => trackerFor("app-1", STARTERS[0]!);

describe("making an app from a few answers", () => {
  it.each(STARTERS)("$name comes out as a working app", (s) => {
    const { graph, doc } = trackerFor("app-1", s);
    expect(errorsIn(graph)).toEqual([]);
    const first = Object.keys(doc.definition.properties!)[0]!;
    expect(validateRecord(doc, { [first]: "Council budget" })).toEqual([]);
  });

  it("survives names a person would type", () => {
    const t = trackerFor("app-1", { name: "  2027 café visits! ", details: [{ label: "Who's going?", kind: "text", choices: "" }, { label: "Who's going?", kind: "choice", choices: "me, me, ,you" }, { label: "日付", kind: "date", choices: "" }, { label: " ", kind: "text", choices: "" }] });
    expect(t.id).toBe("cafe_visits");
    expect(Object.keys(t.doc.definition.properties!)).toEqual(["whos_going", "whos_going_2", "detail"]);
    expect(t.doc.definition.properties!.whos_going_2!.enum).toEqual(["me", "you"]);
    expect(errorsIn(t.graph)).toEqual([]);
  });

  it("says what's still missing", () => {
    const d = { label: "Status", kind: "choice" as const, choices: " , " };
    expect(missing({ name: " ", details: [d] })).toMatch(/keep track of/);
    expect(missing({ name: "Stories", details: [{ ...d, label: "" }] })).toMatch(/one detail/);
    expect(missing({ name: "Stories", details: [d] })).toBe("List the choices for Status.");
    expect(missing(STARTERS[0]!)).toBeNull();
  });
});

describe("changing an app", () => {
  it("can add everything it offers, for every starter", () => {
    for (const s of STARTERS) {
      const t = trackerFor("app-1", s);
      for (const x of extrasFor(t.graph, t)) for (const o of x.options) expect(errorsIn(after(t.graph, o.ops)), `${s.name}: ${x.title} ${o.label}`).toEqual([]);
    }
  });

  it("offers a search box again once it's gone", () => {
    const t = stories();
    const offers = (g: Graph) => extrasFor(g, t).map((x) => x.id);
    expect(offers(t.graph)).not.toContain("search");
    expect(offers(after(t.graph, removeOps(t.graph, "search")))).toContain("search");
  });

  it("takes the helpers away with a panel, and nothing else", () => {
    const t = stories();
    const left = (id: string) => Object.keys(after(t.graph, removeOps(t.graph, id)).instances).sort();
    expect(left("number")).toEqual(["add", "filter", "form", "list", "remove", "save", "search", "table"]);
    expect(left("form")).not.toContain("add");
    expect(left("table")).toEqual(["add", "count", "counted", "form", "number"]);
    expect(left("search")).toContain("list");
  });

  it("renames and moves a panel without losing the rest of it", () => {
    const t = stories();
    const g = after(t.graph, [...renameOps(t.graph, "table", "My beat"), ...renameOps(t.graph, "number", "So far")]);
    expect([nameOf(g, "table"), nameOf(g, "number")]).toEqual(["My beat", "So far"]);
    const moved = after(g, placeOps(g, "table", "bottom"));
    expect(moved.layout.panels.find((p) => p.instance === "table")).toEqual({ instance: "table", region: "bottom", title: "My beat" });
  });
});

describe("adding a detail to a list", () => {
  it("keeps every entry already there valid, and shows up in the table", () => {
    const t = stories();
    const entry = { headline: "Bus cuts", status: "Idea", deadline: null, next_step: null };
    expect(validateRecord(t.doc, entry)).toEqual([]);
    const next = withDetail(t.doc, "1.1.0", { label: "Status", kind: "choice", choices: "Hot, Cold" });
    expect(next.field).toBe("status_2");
    expect([next.doc.id, next.doc.version]).toEqual([t.doc.id, "1.1.0"]);
    expect(validateRecord(next.doc, entry)).toEqual([]);
    const g = after(t.graph, showDetail(t.graph, { ...t, doc: next.doc }, next.field));
    expect(g.instances.table!.config!.columns).toEqual(["headline", "status", "deadline", "next_step", "status_2"]);
    expect(showDetail(after(t.graph, removeOps(t.graph, "table")), t, "x")).toEqual([]);
  });

  it("gives a second list with the same name a place of its own", () => {
    expect(listFor("app-2", STARTERS[0]!, ["stories", "stories_2"]).id).toBe("stories_3");
  });
});
