// The phase 13 acceptance scenarios, on the templates people get. The model is scripted: it says
// what a good (or bad) one would. Everything it says then goes through the real engine, sandbox and
// session, and a stand-in host. What the real host promises is in src-tauri's tests; what a real
// model does is in docs/phase13/NATIVE.md.
import { describe, expect, it } from "vitest";
import { packageRef, type Graph, type Manifest } from "@matter/protocol";
import { createEvolution, libraryImplementations, undoChange, type Block, type BlockImplementation, type HostCall, type Revision } from "@matter/runtime";
import { call, createEvolutionWorld, script } from "../packages/runtime/test/evolution-kit.js";
import { createWorld } from "../packages/runtime/test/fake-host.js";
import { sandbox, start, value } from "../packages/runtime/test/kit.js";
import { graphFromTemplate } from "../apps/desktop/src/apps";
import { packages as builtIn } from "../apps/desktop/src/builtins";
import { shelf } from "../apps/desktop/src/install";
import { templates } from "../apps/desktop/src/templates/index";

const implementations = new Map<string, BlockImplementation>([...libraryImplementations, ["builtin:pdfViewer", { viewOutputs: ["passage"] }]]);
const kit = { implementations, sandbox };
const text = { type: "value", schema: "matter.text@1" } as const;
const number = { type: "value", schema: "matter.number@1" } as const;
const json = { type: "value", schema: "matter.json@1" } as const;
const code = (id: string, title: string, description: string, source: string, rest: Pick<Manifest, "ports" | "tests"> & Partial<Manifest>): Manifest => ({
  apiVersion: "matter/v2", kind: "component", runtime: 1, id, version: "1.0.0", title, description, entry: { type: "sandboxed", language: "javascript", source }, ...rest,
});
const made = (manifest: Manifest) => call("draft_component", { because: "Nothing that exists does this.", manifest });
const add = (id: string, pkg: string, config?: Record<string, unknown>) => ({ op: "addInstance", id, package: pkg, ...(config ? { config } : {}) });
const wire = (from: string, to: string) => ({ op: "connect", from, to });
const show = (instance: string, region = "right") => ({ op: "addPanel", instance, region });
const offer = (what: { summary: string; ops: unknown[]; checks: unknown[]; removes?: unknown[] }) => call("propose_evolution", { limitation: "It can't do that yet.", ...what });

const setUp = async (template: string) => {
  const world = createEvolutionWorld(new Map([...builtIn, ...shelf]));
  let head = await world.settle(graphFromTemplate(templates.find((t) => t.id === template)!, "app"));
  return {
    world,
    first: head,
    get head() { return head; },
    /** Asks, and leaves the proposal (or the reason there isn't one) on the table. */
    async ask(request: string, ...lines: (Block | Block[])[]) {
      const model = script(...lines);
      const evolution = createEvolution({ name: "App", head, packages: world.packages, kit, step: model.step, host: world.host });
      await evolution.start(request);
      return { evolution, model };
    },
    async evolve(request: string, ...lines: (Block | Block[])[]) {
      const { evolution } = await this.ask(request, ...lines);
      expect(evolution.state.ended).toBeNull();
      const review = evolution.state.review!;
      await evolution.approve();
      expect(evolution.state.phase).toBe("completed");
      head = evolution.state.revision!;
      return review;
    },
    async undo(nth: number) {
      const { id, before, after, change } = world.records[nth]!;
      const back = undoChange(head, before, after, world.packages, { id, summary: change.summary });
      if (!back.ok) throw new Error(back.inTheWay.join());
      head = await world.host.apply(back.change, (await world.host.check(back.change)).seal);
    },
    /** The app as it's saved, running, with these answers from outside. */
    open: async (outside?: (c: HostCall) => unknown, g: Graph = head.graph) => start(createWorld([]), g, { packages: world.packages, impls: [...implementations], grants: new Set(await world.held("app")), outside }),
  };
};
const structure = ({ graph: { revision: _, ...g } }: Revision) => g;

const metrics = code(
  "my.reading-metrics", "Reading Metrics", "Counts words and estimates how many minutes text takes to read.",
  "function run({ inputs, config }) { const words = (inputs.text ?? '').split(/\\s+/).filter(Boolean).length; return { outputs: { words, minutes: Math.ceil(words / config.pace) } }; }",
  {
    ports: { inputs: { text }, outputs: { words: number, minutes: number } },
    configSchema: { type: "object", additionalProperties: false, properties: { pace: { type: "integer", minimum: 1, maximum: 2000, default: 230 } } },
    tests: [
      { name: "counts and rounds up", config: { pace: 2 }, inputs: { text: "one two three" }, expect: { outputs: { words: 3, minutes: 2 } } },
      { name: "exactly a minute", config: { pace: 2 }, inputs: { text: "one\ntwo" }, expect: { outputs: { words: 2, minutes: 1 } } },
      { name: "nothing to read", inputs: { text: "" }, expect: { outputs: { words: 0, minutes: 0 } } },
    ],
  },
);

describe("A: a document workspace learns to tidy and measure", () => {
  const FILE = { assetId: "res:1", mime: "application/pdf", name: "a.pdf" };
  const ANSWERS = [{ operation: "file.pick", result: FILE }, { operation: "document.extract", result: { text: "one  two\none two\nthree", info: { name: "a.pdf", pages: 1 } } }];
  const host = (saved: unknown[]) => (c: HostCall) => (c.operation === "file.export" ? (saved.push(c.args), { name: "document.txt" }) : ANSWERS.find((a) => a.operation === c.operation)!.result);
  const proposal = offer({
    summary: "Takes out repeated lines, and shows the word count and reading time.",
    ops: [
      { op: "setConfig", id: "change", config: { way: "Remove repeated lines" } },
      add("measure", packageRef(metrics)), wire("change.text", "measure.text"),
      add("words", "matter.metric-card@1.0.0", { label: "Words" }), wire("measure.words", "words.value"), show("words"),
      add("minutes", "matter.metric-card@1.0.0", { label: "Minutes to read" }), wire("measure.minutes", "minutes.value"), show("minutes"),
    ],
    checks: [{ name: "measures what was taken out of the file", host: ANSWERS, act: [{ do: "press", at: "pick.pick" }], expect: { "words.value": 3, "minutes.value": 1, "text.text": "one two\nthree" } }],
  });

  it("keeps everything it had, needs no list and no new access, and can go back", async () => {
    const app = await setUp("documents");
    const review = await app.evolve("I want extracted text to be cleaned up, and I also want to see word counts and reading-time estimates.", call("find_components", { query: "count words reading time" }), made(metrics), proposal);
    expect(review.report).toMatchObject({ access: [], drops: [], installs: ["my.reading-metrics@1.0.0"] });
    expect(review.change.lists).toEqual([]);
    expect(review.kept).toContain("Reader");
    for (const id of Object.keys(app.first.graph.instances)) expect(app.head.graph.instances[id]!.package).toBe(app.first.graph.instances[id]!.package);

    const saved: unknown[] = [];
    const { session, stop } = await app.open(host(saved));
    await session.invoke("pick", "pick");
    await session.idle();
    expect(value(session.input("reader", "file"))).toEqual(FILE);
    expect([value(session.input("words", "value")), value(session.input("minutes", "value"))]).toEqual([3, 1]);
    expect(await session.invoke("save", "save")).toMatchObject({ ok: true });
    expect(saved).toEqual([{ name: "document.txt", text: "one two\nthree" }]);
    stop();

    await app.undo(0);
    expect(structure(app.head)).toEqual(structure(app.first));
  });

  it("D: the next app finds that component and makes nothing", async () => {
    const app = await setUp("text-bench");
    app.world.packages.set(packageRef(metrics), metrics);
    const { evolution, model } = await app.ask("How long does this take to read?", call("find_components", { query: "reading time" }), made({ ...metrics, id: "my.time-to-read" }), offer({
      summary: "Shows the reading time.", ops: [add("measure", packageRef(metrics)), wire("change.text", "measure.text"), add("minutes", "matter.metric-card@1.0.0", { label: "Minutes" }), wire("measure.minutes", "minutes.value"), show("minutes")],
      checks: [{ name: "short text", act: [{ do: "set", at: "paste.text", value: "hello there" }], expect: { "minutes.value": 1 } }],
    }));
    expect(JSON.stringify(model.heard[1])).toContain("my.reading-metrics@1.0.0");
    expect(JSON.stringify(model.heard[2]!.at(-1))).toContain("Read it and use it if it does the job");
    expect(evolution.state.review).toMatchObject({ route: "reuse", made: [], reused: ["my.reading-metrics@1.0.0", "matter.metric-card@1.0.0"] });
    expect(evolution.state.review!.change.packages).toEqual([]);
  });
});

describe("B: a feed reader learns to search and group", () => {
  const FEED = `<rss version="2.0"><channel><title>T</title>${[["Green tea", "Tue, 01 Dec 2026 10:00:00 GMT"], ["Coffee", "Tue, 01 Dec 2026 09:00:00 GMT"], ["Black tea", "Wed, 02 Dec 2026 09:00:00 GMT"]].map(([t, d]) => `<item><title>${t}</title><link>https://example.com/${t}</link><description>About ${t}.</description><pubDate>${d}</pubDate></item>`).join("")}</channel></rss>`;
  const page = { text: FEED, status: 200, type: "text/xml", url: "https://www.nasa.gov/feed/" };
  const finder = code(
    "my.article-finder", "Article Finder", "Searches articles by keyword, groups them by the day they came out, and passes on the one picked.",
    `const day = (a) => String(a.date ?? "").slice(0, 10) || "No date";
function run({ inputs, state }) {
  const all = (Array.isArray(inputs.items) ? inputs.items : []).filter((a) => a && typeof a === "object" && !Array.isArray(a));
  const words = state.search.toLowerCase().split(/\\s+/).filter(Boolean);
  const hits = all.filter((a) => words.every((w) => (a.title + " " + (a.text ?? "")).toLowerCase().includes(w)));
  const days = [...new Set(hits.map(day))].sort().reverse();
  const groups = days.map((d) => ({ day: d, articles: hits.filter((a) => day(a) === d) }));
  const shown = groups.flatMap((g) => g.articles.map((a, i) => ({ ...a, heading: i ? "" : g.day })));
  return { outputs: { groups, shown, article: state.picked } };
}
const onEvent = (port, article, { state }) => ({ state: { ...state, picked: article }, outputs: { article } });`,
    {
      ports: { inputs: { items: json, choose: { type: "event", schema: "matter.json@1" } }, outputs: { groups: json, shown: json, article: json } },
      state: { search: "", picked: null },
      ui: { type: "column", children: [{ type: "input", state: "search", label: "Search" }, { type: "list", from: "output:shown", title: "title", subtitle: "heading", empty: "No article matches.", send: "choose" }] },
      tests: [
        { name: "newest day first", inputs: { items: [{ title: "a", date: "2026-12-01" }, { title: "b", date: "2026-12-02" }] }, expect: { outputs: { groups: [{ day: "2026-12-02", articles: [{ title: "b", date: "2026-12-02" }] }, { day: "2026-12-01", articles: [{ title: "a", date: "2026-12-01" }] }] } } },
        { name: "passes on the one picked", inputs: { items: [{ title: "a" }] }, send: [{ port: "choose", payload: { title: "a" } }], expect: { outputs: { article: { title: "a" } } } },
        { name: "no articles", inputs: { items: [] }, expect: { outputs: { groups: [], shown: [] } } },
      ],
    },
  );

  it("on real parsed articles, without reaching anywhere new, and picking one still opens it", async () => {
    const app = await setUp("feeds");
    const had = [...await app.world.held("app")];
    const review = await app.evolve("Let me search articles by keywords and group them by publication date.", call("find_components", { query: "search and group articles" }), made(finder), offer({
      summary: "Adds a search box and puts articles under the day they came out.",
      ops: [add("find", packageRef(finder)), wire("feed.items", "find.items"), { op: "disconnect", id: "feed.article-article.article" }, wire("find.article", "article.article"), { op: "removePanel", instance: "feed" }, show("find", "left")],
      checks: [{ name: "search narrows, and the pick opens", host: [{ operation: "net.fetch", result: page }], act: [{ do: "change", at: "find.search", value: "tea" }, { do: "press", at: "find.choose", value: { title: "Green tea", text: "Hot." } }], expect: { "article.title": "Green tea" } }],
    }));
    expect(review.report.access).toEqual([]);
    expect([...await app.world.held("app")].sort()).toEqual(had.sort());
    expect(app.head.graph.instances.feed).toEqual(app.first.graph.instances.feed);

    const asked: unknown[] = [];
    const { session, stop } = await app.open((c) => (asked.push(c.operation), page));
    await session.idle();
    const groups = () => (value(session.output("find", "groups")) as { day: string; articles: { title: string }[] }[]).map((g) => [g.day, g.articles.map((a) => a.title)]);
    expect(groups()).toEqual([["2026-12-02", ["Black tea"]], ["2026-12-01", ["Green tea", "Coffee"]]]);
    session.change("find", "search", "TEA green");
    await session.idle();
    expect(groups()).toEqual([["2026-12-01", ["Green tea"]]]);
    await session.send("find", "choose", (value(session.output("find", "shown")) as unknown[])[0]);
    await session.idle();
    expect(value(session.output("article", "text"))).toBe("About Green tea.");
    expect(asked).toEqual(["net.fetch"]);
    stop();
  });
});

const CONVERT = `function rowsOf(t) {
  const rows = [[""]]; let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i], row = rows[rows.length - 1];
    if (quoted) { if (c !== '"') row[row.length - 1] += c; else if (t[i + 1] === '"') { row[row.length - 1] += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ",") row.push("");
    else if (c === "\\n") rows.push([""]);
    else if (c !== "\\r") row[row.length - 1] += c;
  }
  if (quoted) throw new Error("a quote is opened and never closed");
  return rows.filter((r) => r.some((c) => c.trim()));
}
function run({ inputs, state }) {
  const [head, ...rest] = rowsOf(inputs.csv ?? "");
  if (!head) return { outputs: { json: "", columns: [], records: [] } };
  if (head.length > 200) throw new Error("that's more than 200 columns");
  const odd = rest.findIndex((r) => r.length !== head.length);
  if (odd >= 0) throw new Error("row " + (odd + 1) + " has " + rest[odd].length + " cells, not " + head.length);
  const off = new Set(state.off);
  const records = rest.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i].trim()]).filter(([h]) => !off.has(h))));
  return { outputs: { json: JSON.stringify(records, null, INDENT), records, columns: head.map((h) => ({ title: h.trim(), use: off.has(h.trim()) ? "left out" : "included" })) } };
}
const onEvent = (port, column, { state }) => {
  const name = column && column.title;
  if (typeof name !== "string") return {};
  return { state: { off: state.off.includes(name) ? state.off.filter((n) => n !== name) : [...state.off, name] } };
};`;
const converter = (version = "1.0.0", indent = "0"): Manifest => code("my.csv-to-json", "CSV to JSON", "Turns CSV into JSON records, with a choice of which columns to include.", CONVERT.replace("INDENT", indent), {
  version,
  ports: { inputs: { csv: text, toggle: { type: "event", schema: "matter.json@1" } }, outputs: { json: text, records: json, columns: json } },
  state: { off: [] },
  ui: { type: "list", from: "output:columns", title: "title", subtitle: "use", empty: "Paste CSV to see its columns.", send: "toggle" },
  tests: [
    { name: "quotes and commas", inputs: { csv: 'name,city\n"Smith, Jo",York' }, expect: { outputs: { records: [{ name: "Smith, Jo", city: "York" }] } } },
    { name: "leaves a column out", inputs: { csv: "a,b\n1,2" }, send: [{ port: "toggle", payload: { title: "b" } }], expect: { outputs: { records: [{ a: "1" }] } } },
    { name: "nothing", inputs: { csv: "" }, expect: { outputs: { records: [], json: "" } } },
    { name: "a row too short", inputs: { csv: "a,b\n1" }, expect: { error: "row 1 has 1 cells" } },
  ],
});
const addConverter = offer({
  summary: "Turns what you paste into JSON, with the columns you choose, and saves it.",
  ops: [
    add("convert", "my.csv-to-json@1.0.0"), wire("change.text", "convert.csv"), show("convert"),
    add("json", "matter.text-view@1.0.0", { format: "code", empty: "JSON shows up here." }), wire("convert.json", "json.text"), show("json"),
    add("saveJson", "matter.save-file@1.0.0", { label: "Save the JSON…", name: "rows.json" }), wire("convert.json", "saveJson.text"), show("saveJson"),
  ],
  checks: [{ name: "converts and keeps showing the text", act: [{ do: "set", at: "paste.text", value: "a,b\n1,2" }, { do: "press", at: "convert.toggle", value: { title: "b" } }], expect: { "json.text": '[{"a":"1"}]', "result.text": "a,b\n1,2" } }],
});

describe("C: a text bench learns to turn CSV into JSON", () => {
  it("is asked to fix a converter that drops quotes, then does it, saves it, and can go back", async () => {
    const app = await setUp("text-bench");
    const sloppy = converter();
    if (sloppy.entry.type !== "sandboxed") throw new Error("it's code");
    const review = await app.evolve("Add a tool that converts this CSV into JSON and lets me choose which columns to include.", made({ ...sloppy, entry: { ...sloppy.entry, source: sloppy.entry.source.replace(`else if (c === '"') quoted = true;`, "") } }), made(converter()), addConverter);
    expect(review.route).toBe("create");

    const saved: unknown[] = [];
    const { session, stop } = await app.open((c) => (saved.push(c.args), { name: "rows.json" }));
    session.dispatch("paste", "text", 'name,city,age\n"Smith, Jo",York,40\nLee,Ayr,31');
    await session.idle();
    await session.send("convert", "toggle", { title: "city" });
    await session.idle();
    expect(JSON.parse(String(value(session.output("convert", "json"))))).toEqual([{ name: "Smith, Jo", age: "40" }, { name: "Lee", age: "31" }]);
    expect(value(session.output("parse", "count"))).toBe(2);
    await session.invoke("saveJson", "save");
    expect(saved).toEqual([{ name: "rows.json", text: '[{"name":"Smith, Jo","age":"40"},{"name":"Lee","age":"31"}]' }]);
    session.dispatch("paste", "text", 'a,b\n"1,2');
    await session.idle();
    expect(session.error("convert")).toContain("never closed");
    expect(value(session.input("result", "text"))).toBe('a,b\n"1,2');
    stop();
    await app.undo(0);
    expect(structure(app.head)).toEqual(structure(app.first));
  });
});

describe("E: something Matter can't do", () => {
  it("is named, with a way round, and nothing pretends", async () => {
    const app = await setUp("text-bench");
    const { evolution } = await app.ask("Email this to my teacher every night", call("find_components", { query: "send email" }), call("cannot_do", { missing: "sending email", reason: "No block can send mail.", instead: "Save the text as a file and attach it yourself." }));
    expect(evolution.state).toMatchObject({ phase: "failed", review: null, ended: { code: "UNSUPPORTED", instead: "Save the text as a file and attach it yourself." } });
    expect((await app.world.store.head("app"))!.id).toBe(app.first.id);
  });
  it("can't be had by declaring it", async () => {
    const app = await setUp("text-bench");
    const held = [...await app.world.held("app")];
    for (const capabilities of [["net.fetch"], ["mail.send"]]) {
      const { evolution, model } = await app.ask("Email this", made({ ...metrics, capabilities } as Manifest), call("cannot_do", { missing: "x", reason: "x", instead: "x" }));
      expect(JSON.stringify(model.heard[1]!.at(-1))).toContain("isn't ready");
      expect(evolution.state.review).toBeNull();
    }
    expect([...await app.world.held("app")]).toEqual(held);
  });
});

describe("F: saying no, and things going wrong", () => {
  const second = offer({
    summary: "Follows a second site.", ops: [add("other", "examples.feed-source@1.0.0", { url: "https://example.org/feed", limit: 5 }), show("other")],
    checks: [{ name: "reads it", host: [{ operation: "net.fetch", result: { text: "<rss version='2.0'><channel><title>T</title><item><title>Hi</title></item></channel></rss>", status: 200, type: "text/xml", url: "https://example.org/feed" } }], act: [{ do: "change", at: "other/list.picked", value: 0 }], expect: { "other.article": { title: "Hi", link: "", date: "", text: "" } } }],
  });
  const untouched = async (app: Awaited<ReturnType<typeof setUp>>, packages: string[], held: string[]) => {
    expect((await app.world.store.head("app"))!.id).toBe(app.first.id);
    expect([...app.world.packages.keys()]).toEqual(packages);
    expect([...await app.world.held("app")]).toEqual(held);
  };
  it("leaves the app, its packages and its access exactly as they were, each way", async () => {
    const app = await setUp("feeds");
    const packages = [...app.world.packages.keys()];
    const held = [...await app.world.held("app")];
    const ask = async () => (await app.ask("Follow example.org too", second)).evolution;

    const rejected = await ask();
    expect(rejected.state.ended).toBeNull();
    expect(rejected.state.review!.report.access).toEqual(["@scope:other/load:net.fetch=matter.fetch@1.0.0>https://example.org"]);
    rejected.reject();
    await rejected.approve(); // too late
    await untouched(app, packages, held);

    const cancelled = await ask();
    cancelled.cancel();
    await cancelled.approve();
    await untouched(app, packages, held);

    app.world.knobs.allow = false;
    const denied = await ask();
    await denied.approve();
    expect(denied.state.phase).toBe("awaiting");
    await untouched(app, packages, held);
    app.world.knobs.allow = true;

    app.world.knobs.breakWhileSaving = true;
    const broken = await ask();
    await broken.approve();
    expect(broken.state.ended!.message).toContain("Nothing was saved: the disk is full");
    await untouched(app, packages, held);
  });
});

describe("G: one app, changed again and again", () => {
  it("stays the same app, keeps what it learned, and lets go of one thing at a time", async () => {
    const app = await setUp("text-bench");
    const bare = (ops: unknown[], summary: string, expected: Record<string, unknown>, typed = "b,a\n2,1") => offer({ summary, ops, checks: [{ name: summary, act: [{ do: "set", at: "paste.text", value: typed }], expect: expected }] });

    await app.evolve("Show me how long it takes to read", made(metrics), bare([add("measure", packageRef(metrics)), wire("change.text", "measure.text"), add("minutes", "matter.metric-card@1.0.0", { label: "Minutes" }), wire("measure.minutes", "minutes.value"), show("minutes")], "Shows reading time.", { "minutes.value": 1 }));
    await app.evolve("Turn CSV into JSON", made(converter()), addConverter);
    const tidy = await app.evolve("Let me choose a second clean-up", bare([add("again", "examples.text-transform@1.0.0", { way: "Leave it alone" }), { op: "disconnect", id: "change.text->convert.csv" }, wire("change.text", "again.text"), wire("again.text", "convert.csv"), show("again")], "Adds a second clean-up before converting.", { "json.text": '[{"b":"2","a":"1"}]' }));
    expect([tidy.route, tidy.made]).toEqual(["recompose", []]);
    await app.evolve("Save a copy as Markdown too", bare([add("saveMd", "matter.save-file@1.0.0", { label: "Save as Markdown…", name: "notes.md" }), wire("again.text", "saveMd.text"), show("saveMd")], "Saves Markdown as well.", { "saveMd.text": "b,a\n2,1" }));
    const better = await app.evolve("Make the JSON readable", made(converter("1.1.0", "2")), bare([{ op: "setPackage", id: "convert", package: "my.csv-to-json@1.1.0" }], "Lays the JSON out over several lines.", { "json.text": '[\n  {\n    "b": "2",\n    "a": "1"\n  }\n]' }));
    expect(better.upgrades).toMatchObject([{ from: "my.csv-to-json@1.0.0", to: "my.csv-to-json@1.1.0", interface: [] }]);
    expect(better.upgrades[0]!.oldTests.every((t) => t.ok)).toBe(true);
    expect(app.world.packages.has("my.csv-to-json@1.0.0")).toBe(true);

    await app.undo(0); // the reading time, from five changes ago
    expect(app.head.graph.instances).not.toHaveProperty("minutes");
    expect(app.head.graph.instances).not.toHaveProperty("measure");

    expect(new Set((await app.world.store.history("app")).map((r) => r.appId))).toEqual(new Set(["app"]));
    expect((await app.world.store.history("app"))).toHaveLength(7);
    for (const [id, was] of Object.entries(app.first.graph.instances)) expect(app.head.graph.instances[id]).toEqual(was);

    const saved: unknown[] = [];
    const { session, stop } = await app.open((c) => (saved.push((c.args as { name: string }).name), { name: "x" }));
    session.dispatch("paste", "text", "a,b\n2,x\n1,y");
    session.change("again", "way", "UPPER CASE");
    await session.idle();
    expect(value(session.output("convert", "records"))).toEqual([{ A: "2", B: "X" }, { A: "1", B: "Y" }]);
    expect(String(value(session.input("json", "text")))).toContain('\n  {\n    "A": "2"');
    expect(value(session.output("parse", "count"))).toBe(2);
    for (const button of ["save", "saveJson", "saveMd"]) expect(await session.invoke(button, "save")).toMatchObject({ ok: true });
    expect(saved).toEqual(["result.txt", "rows.json", "notes.md"]);
    stop();
  });
});
