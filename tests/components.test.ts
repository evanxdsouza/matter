// The standard components: each is exactly what its folder says, explains itself, and passes the
// tests it carries, in the same sandbox an app uses.
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { byteLength, configDefaults, packageRef, validatePackage, validatePayload, type Manifest } from "@matter/protocol";
import { libraryImplementations, runComponentTests } from "@matter/runtime";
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
const run = (id: string, inputs: Record<string, unknown>, settings: Record<string, unknown> = {}) => {
  const { source: code, config, state } = source(id);
  return sandbox.run({ source: code, fn: "run", args: [{ inputs, config: { ...config, ...settings }, state }] }) as Promise<{ outputs: Record<string, unknown> }>;
};

describe("at the edge of what fits", () => {
  const row = (i: number) => `${i},"Person ${i}, esq.",person${i}@example.com,${i * 1.5}`;
  const big = ["id,name,email,amount", ...Array.from({ length: 16_000 }, (_, i) => row(i))].join("\n");

  it("reads a CSV near the payload limit, and passes on only what fits through a port", async () => {
    expect(byteLength(big)).toBeGreaterThan(700_000);
    const { outputs } = await run("matter.parse-csv", { text: big });
    const { rows, count, problem } = outputs;
    expect(rows).toHaveLength(Number(count));
    expect(count).toBeLessThan(16_000);
    expect(problem).toBe(`That's too much to pass on at once. These are the first ${count} of 16000 rows.`);
    expect(validatePayload("value", "matter.json@1", rows, () => undefined)).toEqual([]);
  });

  it("sorts, groups, filters and checks ten thousand rows in the time it's given", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ id: i, kind: `k${i % 50}`, n: (i * 7919) % 10_007 }));
    expect((await run("matter.sort-rows", { rows }, { column: "n" })).outputs.rows).toHaveLength(10_000);
    expect((await run("matter.group-rows", { rows }, { by: "kind" })).outputs.groups).toHaveLength(50);
    expect((await run("matter.filter-rows", { rows, search: null }, { column: "n", test: "is less than", value: "10" })).outputs.count).toBe(10);
    expect((await run("matter.check-rows", { rows }, { unique: "id" })).outputs.problems).toBe(0);
    expect((await run("matter.remove-duplicates", { rows }, { columns: "kind" })).outputs.removed).toBe(9_950);
  });

  it("gives up on lining up two long, unrelated texts instead of running out of time", async () => {
    const lines = (c: string) => Array.from({ length: 5_000 }, (_, i) => `${c}${i}`).join("\n");
    expect((await run("matter.compare-text", { before: lines("a"), after: lines("b") })).outputs).toMatchObject({ added: 5_000, removed: 5_000, same: false });
  });

  it("refuses more than a component may be given", async () => {
    await expect(run("matter.text-stats", { text: "x".repeat(1_000_001) })).rejects.toMatchObject({ code: "SANDBOX_INPUT" });
  });
});
