// Matter's core must not depend on any app kit. This scans source, so it lives with Node tests.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("kits depend on Matter, never the reverse", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  const src = join(root, "apps/desktop/src");
  // The composition root and the test fixtures may name templates; nothing else may.
  const allowed = (f: string) => f.startsWith(join(src, "templates")) || /\.test\.ts$/.test(f) || ["main.tsx", "testing.ts"].includes(relative(src, f));

  it("no shell or core file imports a template", () => {
    const offenders = files(src).filter((f) => !allowed(f) && /from ["'][^"']*templates/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });

  it("protocol, runtime and the shell never mention the research app", () => {
    const core = [...files(join(root, "packages/protocol/src")), ...files(join(root, "packages/runtime/src")), ...files(src).filter((f) => !allowed(f))];
    const offenders = core.filter((f) => /research/i.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });
});
