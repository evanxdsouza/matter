// What people already have. A saved app names exact package versions, so those can never change:
// a fix is a new version. Add a release's packages to published.json when it goes out.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { digest, packageRef } from "@matter/protocol";
import { libraryManifests } from "@matter/runtime";
import { shelf } from "../apps/desktop/src/install";
import published from "./fixtures/published.json";

it("never changes or drops a package version that's been published", async () => {
  const ours = new Map([...libraryManifests.map((m) => [packageRef(m), m] as const), ...shelf]);
  const now = await Promise.all(Object.keys(published).map(async (ref) => [ref, ours.has(ref) ? await digest(ours.get(ref)!) : "gone"]));
  expect(Object.fromEntries(now)).toEqual(published);
});

it("says one version everywhere", () => {
  const root = new URL("../package.json", import.meta.url); // everything else is beside it
  const read = (path: string) => readFileSync(new URL(path, root), "utf8");
  // Pro isn't in the public copy.
  const folders = ["packages", "apps", "pro"].filter((d) => existsSync(new URL(d, root))).flatMap((d) => readdirSync(new URL(d, root)).map((name) => `${d}/${name}`));
  const said: [string, string | undefined][] = [];
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { version?: string }> };
  for (const dir of folders.filter((d) => existsSync(new URL(`${d}/package.json`, root)))) {
    const pkg = JSON.parse(read(`${dir}/package.json`)) as { version: string; dependencies?: Record<string, string> };
    said.push([`${dir}/package.json`, pkg.version], [`package-lock.json ${dir}`, lock.packages[dir]?.version]);
    for (const [name, version] of Object.entries(pkg.dependencies ?? {})) if (/^@matter\/|\/matter-/.test(name)) said.push([`${dir} needs ${name}`, version]);
    const tauri = `${dir}/src-tauri`;
    if (!existsSync(new URL(tauri, root))) continue;
    const crate = /name = "(.+)"\nversion = "(.+)"/.exec(read(`${tauri}/Cargo.toml`))!;
    said.push([`${tauri}/tauri.conf.json`, (JSON.parse(read(`${tauri}/tauri.conf.json`)) as { version: string }).version], [`${tauri}/Cargo.toml`, crate[2]]);
    for (const [, name, version] of read(`${tauri}/Cargo.lock`).matchAll(/name = "(matter-.+)"\nversion = "(.+)"/g)) said.push([`${tauri}/Cargo.lock ${name}`, version]);
  }
  expect(said.length).toBeGreaterThan(10);
  expect(said.filter(([, v]) => v !== said[0]![1])).toEqual([]);
});
