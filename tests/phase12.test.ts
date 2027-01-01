// The phase 12 acceptance apps, run from the templates people get. The host here is a fake with the
// real one's grant rules; what only the real host can prove is in src-tauri's tests.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { packageRef, validateGraph, validatePackage, type Graph, type Manifest } from "@matter/protocol";
import { libraryImplementations, makeBundle, readBundle, runComponentTests, type BlockImplementation, type HostCall } from "@matter/runtime";
import { createWorld } from "../packages/runtime/test/fake-host.js";
import { approved, sandbox, start, value } from "../packages/runtime/test/kit.js";
import { graphFromTemplate, grantsFor, usesData, type Template } from "../apps/desktop/src/apps";
import { isBuiltIn, packages as builtIn } from "../apps/desktop/src/builtins";
import { missingFor, shelf } from "../apps/desktop/src/install";
import { closeInside, doors, draftFrom, knobs, newCode, newComposite, openInside, setDoor, setKnob, testFrom } from "../apps/desktop/src/studio/draft";
import { templates } from "../apps/desktop/src/templates/index";
import { loadComponent } from "../scripts/component-dir";

// The desktop's own list pulls in pdf.js, which needs a browser; the reader is the one block of it used here.
const implementations = new Map<string, BlockImplementation>([...libraryImplementations, ["builtin:pdfViewer", { viewOutputs: ["passage"] }]]);
const packages = new Map([...builtIn, ...shelf]);
const template = (id: string) => templates.find((t) => t.id === id)!;
const open = (g: Graph, outside?: (c: HostCall) => unknown, all = packages, grants = approved(g, all)) =>
  start(createWorld([]), g, { packages: all, impls: [...implementations], grants, outside });

const FEED = (title: string) => `<rss version="2.0"><channel><title>Tea</title><item><title>${title}</title><link>https://example.com/1</link><description>Hot.</description></item></channel></rss>`;

describe("what ships", () => {
  it("has the example components exactly as their folders have them, each passing its own tests", async () => {
    for (const name of ["feed-parser", "text-transform", "data-parser", "feed-source", "document-processor", "article"]) {
      const m = loadComponent(fileURLToPath(new URL(`../examples/components/${name}`, import.meta.url)));
      expect(shelf.get(packageRef(m))).toEqual(m);
      const results = await runComponentTests(m, { packages, implementations, sandbox });
      expect(results.length).toBeGreaterThan(0);
      expect(results.filter((r) => !r.ok)).toEqual([]);
    }
  });

  it("offers four apps with no list, no schema and no record anywhere", () => {
    for (const id of ["documents", "feeds", "text-bench", "plain-words"]) {
      const g = graphFromTemplate(template(id), "a");
      expect(validateGraph(g, packages).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      expect(usesData(g, packages)).toBe(false);
      expect(JSON.stringify(g)).not.toContain("collectionId");
    }
    expect(usesData(graphFromTemplate(template("research"), "a"), packages)).toBe(true);
  });

  it("installs what a template is made of, parts first, and only what's missing", () => {
    expect(missingFor(template("feeds").graph, builtIn)).toEqual(["examples.feed-parser@1.0.0", "examples.feed-source@1.0.0", "examples.article@1.0.0"]);
    expect(missingFor(template("feeds").graph, packages)).toEqual([]);
    expect(() => missingFor({ instances: { x: { package: "gone.x@1.0.0" } } }, builtIn)).toThrow("gone.x@1.0.0");
  });
});

describe("plain words", () => {
  it("sends the text only when asked, and shows the answer or what went wrong", async () => {
    const sent: unknown[] = [];
    let connected = false;
    const { session, stop } = open(graphFromTemplate(template("plain-words"), "a"), (c) => {
      sent.push(c.args);
      if (!connected) throw Object.assign(new Error("no model is connected: add an API key"), { code: "NOT_FOUND" });
      return { text: "You owe nothing." };
    });
    await session.dispatch("paste", "text", "The balance is nil.");
    await session.idle();
    expect(sent).toEqual([]);
    expect(await session.invoke("ask", "ask")).toMatchObject({ ok: false, message: "no model is connected: add an API key" });
    connected = true;
    expect(await session.invoke("ask", "ask")).toMatchObject({ ok: true });
    expect(sent.at(-1)).toMatchObject({ text: "The balance is nil." });
    expect(value(session.input("answer", "text"))).toBe("You owe nothing.");
    stop();
  });
});

describe("A: document workspace", () => {
  const file = { assetId: "res:1", mime: "application/pdf", name: "a.pdf" };
  const host = (saved: unknown[]) => (c: HostCall) =>
    c.operation === "file.pick" ? file
    : c.operation === "document.extract" ? { text: "  one   two \n\n\n\nthree ", info: { name: "a.pdf", pages: 2 } }
    : c.operation === "file.export" ? (saved.push(c.args), { name: "document.txt" }) : null;

  it("picks, reads, changes and saves", async () => {
    const saved: unknown[] = [];
    const { session, stop } = open(graphFromTemplate(template("documents"), "a"), host(saved));
    await session.invoke("pick", "pick");
    await session.idle();
    expect(value(session.input("reader", "file"))).toEqual(file);
    expect(value(session.input("text", "text"))).toBe("one two\n\nthree");
    session.change("change", "way", "UPPER CASE");
    await session.idle();
    expect(value(session.input("text", "text"))).toBe("ONE TWO\n\nTHREE");
    expect(await session.invoke("save", "save")).toMatchObject({ ok: true });
    expect(saved).toEqual([{ name: "document.txt", text: "ONE TWO\n\nTHREE" }]);
    stop();
  });

  it("lets the transform be swapped for another component without touching the rest", async () => {
    const mine = newCode("Backwards").manifest;
    const swap: Manifest = { ...mine, entry: { type: "sandboxed", language: "javascript", source: "const run = ({ inputs }) => ({ outputs: { text: [...(inputs.text ?? '')].reverse().join('') } });" } };
    const g = graphFromTemplate(template("documents"), "a");
    g.instances.change = { package: packageRef(swap) };
    const { session, stop } = open(g, host([]), new Map([...packages, [packageRef(swap), swap]]));
    await session.invoke("pick", "pick");
    await session.idle();
    expect(value(session.input("text", "text"))).toBe("eerht\n\nowt eno");
    stop();
  });

  it("reads nothing without permission", async () => {
    const g = graphFromTemplate(template("documents"), "a");
    const grants = new Set([...approved(g, packages)].filter((x) => !x.includes("asset.read")));
    const { session, stop } = open(g, host([]), packages, grants);
    await session.invoke("pick", "pick");
    await session.idle();
    expect(session.output("process", "text").status).toBe("failed");
    stop();
  });
});

describe("B: feed reader", () => {
  it("loads, lists, shows one, refreshes, and says when the site is down", async () => {
    const answers: (() => unknown)[] = [
      () => ({ text: FEED("First"), status: 200, type: "text/xml", url: "https://www.nasa.gov/feed/" }),
      () => ({ text: FEED("Second"), status: 200, type: "text/xml", url: "https://www.nasa.gov/feed/" }),
      () => { throw { code: "NETWORK", message: "couldn't reach www.nasa.gov" }; },
    ];
    const g = graphFromTemplate(template("feeds"), "a");
    expect(grantsFor(g, packages)).toEqual(["feed/load:net.fetch"]);
    const { session, stop } = open(g, () => answers.shift()!());
    const titles = () => value(session.output("feed", "items"));
    await session.idle();
    expect(titles()).toMatchObject([{ title: "First", text: "Hot." }]);
    session.change("feed/list", "picked", 0);
    await session.idle();
    expect(value(session.output("article", "title"))).toBe("First");
    await session.send("feed", "refresh");
    await session.idle();
    expect(titles()).toMatchObject([{ title: "Second" }]);
    await session.send("feed", "refresh");
    await session.idle();
    expect(session.error("feed")).toContain("couldn't reach www.nasa.gov");
    stop();
  });
});

describe("C: text bench", () => {
  it("changes text and finds rows, and a new version of the transform changes the answer and nothing else", async () => {
    const old = shelf.get("examples.text-transform@1.0.0")!;
    if (old.entry.type !== "sandboxed") throw new Error("text-transform is code");
    const next: Manifest = { ...old, version: "1.1.0", entry: { ...old.entry, source: old.entry.source.replace("t.toUpperCase()", "`${t.toUpperCase()}!`") } };
    const all = new Map([...packages, [packageRef(next), next]]);
    const run = async (version: string) => {
      const g = graphFromTemplate(template("text-bench"), "a");
      g.instances.change = { package: `examples.text-transform@${version}`, config: { way: "UPPER CASE" } };
      const { session, stop } = open(g, undefined, all);
      session.dispatch("paste", "text", "name,city\nada,york");
      await session.idle();
      const out = [value(session.input("result", "text")), value(session.input("rows", "items"))];
      stop();
      return out;
    };
    expect(await run("1.0.0")).toEqual(["NAME,CITY\nADA,YORK", [{ NAME: "ADA", CITY: "YORK" }]]);
    expect((await run("1.1.0"))[0]).toBe("NAME,CITY\nADA,YORK!");
  });
});

describe("E: made in the workshop, used in an app", () => {
  const build = () => {
    let d = newComposite("Loud box");
    const inside = openInside(d);
    inside.instances = { type: { package: "matter.text-editor@1.0.0", config: { label: "Say", initial: "hi" } }, loud: { package: "examples.text-transform@1.0.0", config: { way: "UPPER CASE" } } };
    inside.edges = [{ id: "t", from: { instance: "type", port: "text" }, to: { instance: "loud", port: "text" } }];
    inside.layout.panels = [{ instance: "type", region: "main" }];
    d = closeInside(d, inside, packages);
    let m = setDoor(d.manifest, doors(d.manifest, packages).find((x) => x.end.instance === "loud" && x.end.port === "text" && x.dir === "outputs")!, "text");
    m = setKnob(m, knobs(m, packages).find((k) => k.instance === "loud" && k.key === "way")!, "way");
    m = setKnob(m, knobs(m, packages).find((k) => k.key === "initial")!, "start");
    return { ...d, manifest: m };
  };

  it("is sound, passes a test kept from trying it, and travels", async () => {
    const d = build();
    expect(validatePackage(d.manifest, packages)).toEqual([]);
    expect(d.manifest.ui).toEqual({ type: "block", block: "type" });
    expect(doors(d.manifest, packages).some((x) => x.end.instance === "loud" && x.dir === "inputs")).toBe(false); // already fed inside
    const m = { ...d.manifest, tests: [testFrom("shouts", { ...d, sample: { config: { start: "hey" }, inputs: {}, host: [] } }, { text: "HEY" })] };
    expect(await runComponentTests(m, { packages, implementations, sandbox })).toEqual([{ name: "shouts", ok: true, problems: [] }]);
    const file = JSON.parse(JSON.stringify(await makeBundle(packageRef(m), new Map([...packages, [packageRef(m), m]]), isBuiltIn)));
    const read = await readBundle(file, builtIn);
    expect(read.ok && read.packages.map((p) => packageRef(p.manifest))).toEqual(["examples.text-transform@1.0.0", "my.loud-box@1.0.0"]);
  });

  it("keeps two of them apart in one app, each with its own settings", async () => {
    const { manifest: m } = build();
    const all = new Map([...packages, [packageRef(m), m]]);
    const g: Graph = { schemaVersion: 1, appId: "a", revision: 1, edges: [], layout: { panels: [] }, instances: { one: { package: packageRef(m) }, two: { package: packageRef(m), config: { way: "lower case", start: "HO" } } } };
    const { session, stop } = open(g, undefined, all);
    await session.idle();
    session.dispatch("one/type", "text", "new");
    await session.idle();
    expect([value(session.output("one", "text")), value(session.output("two", "text"))]).toEqual(["NEW", "ho"]);
    stop();
  });

  it("keeps a passed-on setting through an edit of the inside, unless it was changed there", () => {
    const d = build();
    const config = (x: typeof d) => (x.manifest.entry.type === "composite" ? x.manifest.entry.graph.instances.loud!.config : undefined);
    expect(config(closeInside(d, openInside(d), packages))).toEqual({ way: { $config: "way" } });
    const g = openInside(d);
    g.instances.loud!.config = { way: "lower case" };
    expect(config(closeInside(d, g, packages))).toEqual({ way: "lower case" });
  });

  it("drops what a removed block was the other end of", () => {
    const d = build();
    const g = openInside(d);
    delete g.instances.loud;
    g.edges = [];
    const left = closeInside(d, g, packages).manifest;
    expect(left.ports.outputs).toEqual({});
    expect(left.dependencies).toEqual({ "matter.text-editor": "1.0.0" });
  });

  it("opens an installed one as its next version, or as a new component", () => {
    const m = shelf.get("examples.text-transform@1.0.0")!;
    expect(packageRef(draftFrom(m, packages).manifest)).toBe("examples.text-transform@1.1.0");
    expect(packageRef(draftFrom(m, packages, "My own").manifest)).toBe("my.my-own@1.0.0");
  });

  it("starts someone off with code that works", async () => {
    const d = newCode("Shout");
    expect(validatePackage(d.manifest, packages)).toEqual([]);
    const m = { ...d.manifest, tests: [testFrom("t", d, { text: "HELLO" })] };
    expect((await runComponentTests(m, { packages, implementations, sandbox }))[0]).toMatchObject({ ok: true });
  });
});
