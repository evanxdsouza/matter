// The starter apps people are offered, run from the same templates, with the same generic
// components turning up in unrelated ones.
import { describe, expect, it } from "vitest";
import { validateGraph, type Graph, type Manifest } from "@matter/protocol";
import { libraryImplementations, type BlockImplementation, type HostCall } from "@matter/runtime";
import { createWorld } from "../packages/runtime/test/fake-host.js";
import { approved, start, value } from "../packages/runtime/test/kit.js";
import { graphFromTemplate, grantsFor, usesData } from "../apps/desktop/src/apps";
import { packages as builtIn } from "../apps/desktop/src/builtins";
import { lookInside } from "../apps/desktop/src/catalog";
import { shelf } from "../apps/desktop/src/install";
import { templates } from "../apps/desktop/src/templates/index";

const implementations: [string, BlockImplementation][] = [...libraryImplementations, ["builtin:pdfViewer", { viewOutputs: ["passage"] }]];
const packages = new Map<string, Manifest>([...builtIn, ...shelf]);
const graphOf = (id: string) => graphFromTemplate(templates.find((t) => t.id === id)!, "a");
const open = (g: Graph, outside?: (c: HostCall) => unknown) => start(createWorld([]), g, { packages, impls: implementations, grants: approved(g, packages), outside });

const NEW = ["csv-workbench", "data-visualiser", "writing-desk", "text-toolkit", "documents", "json-studio", "handy-sums", "extraction-workbench"];
const AI = ["extraction-workbench", "plain-words"];

describe("every starter", () => {
  it.each(templates.map((t) => [t.id]))("%s is a valid app that says what it's for", (id) => {
    const g = graphOf(id);
    expect(validateGraph(g, packages).diagnostics).toEqual([]);
    const shown = new Set(g.layout.panels.map((p) => p.instance));
    expect([...shown].every((i) => g.instances[i])).toBe(true);
    expect(templates.find((t) => t.id === id)!.description.length).toBeGreaterThan(30);
  });

  it("keeps the model to the two that say so, and those say they need a key", () => {
    const asks = templates.filter((t) => grantsFor(graphFromTemplate(t, "a"), packages).some((g) => g.endsWith(":ai.generate")));
    expect(asks.map((t) => t.id).sort()).toEqual([...AI].sort());
    for (const t of asks) expect(t.description).toContain("Needs your own AI key");
  });

  it("says what it needs in plain words before it's made", () => {
    for (const t of templates) {
      const { ai, access } = lookInside(t.graph, packages);
      expect(ai, t.id).toBe(AI.includes(t.id));
      for (const line of access) expect(line, t.id).not.toMatch(/matter\.|@\d/);
    }
  });

  it.each(NEW.filter((id) => !AI.includes(id)).map((id) => [id]))("%s starts with nothing but this computer", async (id) => {
    const called: string[] = [];
    const { session, stop } = open(graphOf(id), (c) => void called.push(c.operation));
    await session.idle();
    expect(called).toEqual([]);
    expect(session.diagnostics().filter((d) => d.log.some((l) => l.level === "error" || l.level === "denied"))).toEqual([]);
    expect(usesData(graphOf(id), packages)).toBe(false);
    stop();
  });
});

describe("a CSV workbench", () => {
  it("narrows, orders and saves the rows from a file", async () => {
    const saved: unknown[] = [];
    const { session, stop } = open(graphOf("csv-workbench"), (c) =>
      c.operation === "file.pick" ? { assetId: "res:1", mime: "text/plain", name: "a.csv" }
      : c.operation === "document.extract" ? { text: "who,n\nBo,2\nAda,9\nCy,5\n", info: {} }
      : c.operation === "file.export" ? (saved.push(c.args), { name: "rows.csv" }) : null);
    await session.idle();
    expect(value(session.output("rows", "count"))).toBe(7); // the sample, before any file
    await session.invoke("file", "pick");
    await session.idle();
    session.change("filter", "column", "n");
    session.change("filter", "test", "is more than");
    session.change("filter", "value", "2");
    session.change("sort", "column", "who");
    await session.idle();
    expect(value(session.output("sort", "rows"))).toEqual([{ who: "Ada", n: 9 }, { who: "Cy", n: 5 }]);
    expect(value(session.output("numbers", "total"))).toBe(14);
    expect(await session.invoke("save", "save")).toMatchObject({ ok: true });
    expect(saved).toEqual([{ name: "rows.csv", text: "who,n\r\nAda,9\r\nCy,5" }]);
    stop();
  });
});

describe("a data visualiser", () => {
  it("draws what the same kind of rows add up to", async () => {
    const { session, stop } = open(graphOf("data-visualiser"));
    await session.idle();
    expect(value(session.output("chart", "points"))).toEqual([{ label: "Mumbai", value: 470 }, { label: "Delhi", value: 270 }, { label: "Goa", value: 140 }]);
    session.change("group", "by", "item");
    session.change("group", "work", "Count them");
    await session.idle();
    expect(value(session.output("chart", "points"))).toEqual([{ label: "Tea", value: 4 }, { label: "Coffee", value: 3 }]);
    stop();
  });
});

describe("a JSON studio", () => {
  it("walks inside, and says when the text isn't JSON", async () => {
    const { session, stop } = open(graphOf("json-studio"));
    await session.idle();
    expect(value(session.output("table", "count"))).toBe(2);
    session.change("look", "step", "*");
    await session.idle();
    session.change("look", "step", "total");
    await session.idle();
    expect(value(session.output("look", "value"))).toEqual([120, 95]);
    await session.dispatch("paste", "text", "{oops");
    await session.idle();
    expect(value(session.output("json", "valid"))).toBe(false);
    expect(value(session.output("table", "count"))).toBe(0);
    stop();
  });
});

describe("a text toolkit", () => {
  it("tidies, finds and compares", async () => {
    const { session, stop } = open(graphOf("text-toolkit"));
    session.change("replace", "find", "Ada");
    session.change("replace", "replace", "Grace");
    await session.idle();
    expect(value(session.output("replace", "text"))).toContain("Meet Grace at 10:00");
    expect(value(session.output("find", "items"))).toEqual(["Grace@example.com"]);
    expect(value(session.output("compare", "same"))).toBe(false);
    stop();
  });
});

describe("a writing desk", () => {
  it("keeps the outline and the count with the words", async () => {
    const { session, stop } = open(graphOf("writing-desk"));
    await session.dispatch("write", "text", "# One\n\ntwo three\n\n## Four");
    await session.idle();
    expect(value(session.input("outline", "items"))).toEqual([{ title: "One", level: 1 }, { title: "Four", level: 2 }]);
    expect(value(session.output("count", "words"))).toBe(4);
    stop();
  });
});

describe("an extraction workbench", () => {
  it("sends nothing by itself, then turns an answer into rows worth saving", async () => {
    const sent: HostCall[] = [];
    const items = [{ name: "Ada", detail: "met", date: "2026-03-09" }, { name: "", detail: "?", date: "" }];
    const { session, stop } = open(graphOf("extraction-workbench"), (c) => (sent.push(c), c.operation === "ai.generate" ? { text: "", data: { items } } : null));
    await session.idle();
    expect(sent).toEqual([]);
    expect(await session.invoke("ask/ask", "ask")).toMatchObject({ ok: true });
    await session.idle();
    expect(sent).toHaveLength(1);
    expect(value(session.output("check", "good"))).toEqual(items.slice(0, 1));
    expect(value(session.output("write", "text"))).toBe("name,detail,date\r\nAda,met,2026-03-09");
    stop();
  });
});

describe("reuse", () => {
  it("has the same components doing unrelated jobs", () => {
    const users = (id: string) => templates.filter((t) => Object.values(t.graph.instances).some((i) => i.package.startsWith(`matter.${id}@`))).map((t) => t.id);
    expect(users("data-table").length).toBeGreaterThanOrEqual(4);
    expect(users("extract-pattern")).toEqual(["text-toolkit", "documents"]);
    expect(users("make-csv")).toEqual(["csv-workbench", "extraction-workbench"]);
  });

  it("runs two copies of one starter without one seeing the other", async () => {
    const [one, two] = [open(graphOf("writing-desk")), open(graphOf("writing-desk"))];
    await one.session.dispatch("write", "text", "only here");
    await Promise.all([one.session.idle(), two.session.idle()]);
    expect(value(two.session.output("write", "text"))).toContain("A first draft");
    one.stop();
    two.stop();
  });
});
