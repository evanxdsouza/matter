// The standard components: each is exactly what its folder says, explains itself, and passes the
// tests it carries, in the same sandbox an app uses.
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { byteLength, configDefaults, packageRef, validatePackage, validatePayload, type Manifest } from "@matter/protocol";
import { createInterpreter, libraryImplementations, runComponentTests, SANDBOX_LIMITS } from "@matter/runtime";
import { sandbox } from "../packages/runtime/test/kit.js";
import { packages as builtIn } from "../apps/desktop/src/builtins";
import { shelf } from "../apps/desktop/src/install";
import { loadComponent } from "../scripts/component-dir";

const folder = fileURLToPath(new URL("../components", import.meta.url));
const all: Manifest[] = readdirSync(folder).sort().map((name) => loadComponent(`${folder}/${name}`));
const packages = new Map([...builtIn, ...all.map((m) => [packageRef(m), m] as const)]);

const settings = (m: Manifest) => Object.values((m.configSchema?.properties ?? {}) as Record<string, { title?: string; default?: unknown }>);

describe.each(all.map((m) => [m.id, m] as const))("%s", (_id, m) => {
  it("is sound, explained and on the shelf", () => {
    expect(validatePackage(m, packages)).toEqual([]);
    expect(shelf.get(packageRef(m))).toEqual(m);
    expect(m.documentation).toContain("Example:");
    for (const s of settings(m)) {
      expect(s.title).toBeTruthy();
      expect(s.default).toBeDefined();
    }
  });

  it("passes its own tests", async () => {
    const results = await runComponentTests(m, { packages, implementations: new Map(libraryImplementations), sandbox });
    expect(results.length).toBeGreaterThanOrEqual(3);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });
});

describe("as a set", () => {
  it("asks for nothing but the model, and only where the name says so", () => {
    expect(all.filter((m) => m.capabilities?.length).map((m) => [m.id, m.capabilities])).toEqual(
      ["classify-text", "extract-data", "rewrite-text", "summarise"].map((id) => [`matter.${id}`, ["ai.generate"]]),
    );
  });
});

const source = (id: string) => {
  const m = all.find((x) => x.id === id)!;
  if (m.entry.type !== "sandboxed") throw new Error(`${id} isn't code`);
  return { source: m.entry.source, config: configDefaults(m), state: m.state ?? {} };
};
const run = (id: string, inputs: Record<string, unknown>, settings: Record<string, unknown> = {}, box = sandbox) => {
  const { source: code, config, state } = source(id);
  return box.run({ source: code, fn: "run", args: [{ inputs, config: { ...config, ...settings }, state }] }) as Promise<{ outputs: Record<string, unknown> }>;
};

describe("every way to change text", () => {
  it.each([
    ["Lines", "a b\r\n\r\nc, d", ["a b", "c, d"]],
    ["Paragraphs", "a\nb\n \nc\r\n\r\nd", ["a\nb", "c", "d"]],
    ["Sentences", "Hi, you. Who?", ["Hi, you.", "Who?"]],
    ["Words", " a  b,\nc ", ["a", "b,", "c"]],
    ["Commas", "a b, c;d,,e", ["a b", "c;d", "e"]],
  ])("splits into %s", async (by, text, items) => {
    expect((await run("matter.split-text", { text }, { by })).outputs).toEqual({ items, count: items.length });
  });

  it.each([["A new line", "a\nb"], ["A blank line", "a\n\nb"], ["A comma", "a, b"], ["A space", "a b"], ["My own mark", "a + b"]])("joins with %s", async (way, text) => {
    expect((await run("matter.join-text", { items: ["a", "b"] }, { with: way, mark: " + " })).outputs.text).toBe(text);
  });

  it.each([[true, "x A", 1], [false, "x x", 2]])("finds with capitals mattering: %s", async (matchCase, text, changed) => {
    expect((await run("matter.find-replace", { text: "a A" }, { find: "a", replace: "x", matchCase })).outputs).toMatchObject({ text, changed });
  });

  it.each([["Comma", "a,b"], ["Semicolon", "a;b"], ["Tab", "a\tb"]])("writes CSV with %s", async (separator, head) => {
    expect((await run("matter.make-csv", { rows: [{ a: 1, b: 2 }] }, { separator })).outputs.text).toBe(`${head}\r\n${head.replace("a", "1").replace("b", "2")}`);
  });
});

describe("CSV there and back", () => {
  it.each([
    ["spaces", [{ " a ": "  x  ", b: "\ty" }]],
    ["empty rows", [{ a: "", b: "" }, { a: "1st", b: "" }]],
    ["empty cells in one column", [{ a: "" }, { a: "x" }, { a: "" }]],
    ["text that looks like numbers", [{ id: "42", zip: "007", price: "1.10", big: "1234567890123456", e: "1e5" }]],
    ["numbers", [{ a: 42, b: -1.5, c: 0 }]],
    ["separators, quotes and new lines", [{ "x;y;z": 'say "hi", ok', b: "l1\r\nl2", c: "p|q\tr" }]],
  ])("keeps %s", async (_what, rows) => {
    for (const separator of ["Comma", "Semicolon", "Tab"]) {
      const { text } = (await run("matter.make-csv", { rows }, { separator })).outputs;
      expect((await run("matter.parse-csv", { text })).outputs.rows).toEqual(rows);
    }
  });

  it("takes one quoted name as the first line, not the text under it", async () => {
    expect((await run("matter.parse-csv", { text: '"note"\nhello; there' })).outputs.rows).toEqual([{ note: "hello; there" }]);
  });
});

describe("at the edge of what fits", () => {
  // A busy machine stretches the clock the sandbox goes by, but not the work, so this counts the work.
  const patient = createInterpreter({ ms: 30_000 });
  const inTime = async (...call: [id: string, inputs: Record<string, unknown>, settings?: Record<string, unknown>]) => {
    const from = process.cpuUsage();
    const done = await run(call[0], call[1], call[2], patient);
    const { user, system } = process.cpuUsage(from);
    expect((user + system) / 1000).toBeLessThan(SANDBOX_LIMITS.ms);
    return done;
  };

  const row = (i: number) => `${i},"Person ${i}, esq.",person${i}@example.com,${i * 1.5}`;
  const big = ["id,name,email,amount", ...Array.from({ length: 16_000 }, (_, i) => row(i))].join("\n");

  it("reads a CSV near the payload limit, and passes on only what fits through a port", async () => {
    expect(byteLength(big)).toBeGreaterThan(700_000);
    const { outputs } = await inTime("matter.parse-csv", { text: big });
    const { rows, count, problem } = outputs;
    expect(rows).toHaveLength(Number(count));
    expect(count).toBeLessThan(16_000);
    expect(problem).toBe(`That's too much to pass on at once. These are the first ${count} of 16000 rows.`);
    expect(validatePayload("value", "matter.json@1", rows, () => undefined)).toEqual([]);
  }, 60_000);

  it("sorts, groups, filters and checks ten thousand rows in the time it's given", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ id: i, kind: `k${i % 50}`, n: (i * 7919) % 10_007 }));
    expect((await inTime("matter.sort-rows", { rows }, { column: "n" })).outputs.rows).toHaveLength(10_000);
    expect((await inTime("matter.group-rows", { rows }, { by: "kind" })).outputs.groups).toHaveLength(50);
    expect((await inTime("matter.filter-rows", { rows, search: null }, { column: "n", test: "is less than", value: "10" })).outputs.count).toBe(10);
    expect((await inTime("matter.check-rows", { rows }, { unique: "id" })).outputs.problems).toBe(0);
    expect((await inTime("matter.remove-duplicates", { rows }, { columns: "kind" })).outputs.removed).toBe(9_950);
  }, 60_000);

  it("gives up on lining up two long, unrelated texts instead of running out of time", async () => {
    const lines = (c: string) => Array.from({ length: 5_000 }, (_, i) => `${c}${i}`).join("\n");
    expect((await inTime("matter.compare-text", { before: lines("a"), after: lines("b") })).outputs).toMatchObject({ added: 5_000, removed: 5_000, same: false });
  }, 60_000);

  it("refuses more than a component may be given", async () => {
    await expect(run("matter.text-stats", { text: "x".repeat(1_000_001) })).rejects.toMatchObject({ code: "SANDBOX_INPUT" });
  });
});
