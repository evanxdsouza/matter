// Builds the .dmg people download: npm run release -w apps/desktop
// On top of `tauri build` it packs Matter's licence and everyone else's, signs the whole bundle (macOS
// calls an unsigned download damaged), and keeps this computer's folders out of the binary.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28 });
const LEGAL = /^(licen[cs]e|copying|notice|unlicense)/i;
const legal = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && LEGAL.test(e.name)).map((e) => readFileSync(join(dir, e.name), "utf8").trim());

const crates = JSON.parse(run("cargo", ["metadata", "--format-version", "1", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--filter-platform", "aarch64-apple-darwin"]))
  .packages.filter((p) => p.source).map((p) => ({ name: p.name, version: p.version, licence: p.license, by: p.authors.join(", "), repo: p.repository, at: `https://crates.io/crates/${p.name}/${p.version}`, texts: legal(dirname(p.manifest_path)) }));
const modules = run("npm", ["ls", "--omit=dev", "--all", "--parseable"]).trim().split("\n").filter((d) => d.includes("node_modules"))
  .map((dir) => ({ dir, p: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) })).filter(({ p }) => !p.name.startsWith("@matter/"))
  .map(({ dir, p }) => ({ name: p.name, version: p.version, licence: p.license, by: p.author?.name ?? p.author ?? "", repo: p.repository?.url ?? p.repository, at: `https://www.npmjs.com/package/${p.name}/v/${p.version}`, texts: legal(dir) }));
const herd = [...crates, ...modules];

const MIT = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
// Some packages name a licence and forget the file: then a sibling's from the same repository, or the standard text.
const textsFor = (p) => {
  if (p.texts.length) return p.texts;
  const twin = herd.find((q) => q.texts.length && q.licence === p.licence && ((p.repo && q.repo === p.repo) || p.licence === "MPL-2.0"));
  if (twin) return twin.texts;
  if (/\bMIT\b/.test(p.licence ?? "")) return [MIT(p.by || `the ${p.name} authors`)];
  throw new Error(`${p.name} ${p.version} (${p.licence}) has no licence text: find it before this is released`);
};

const shared = new Map(); // one copy of each text, under everything that uses it
for (const p of herd) for (const t of textsFor(p)) shared.set(t, [...(shared.get(t) ?? []), `${p.name} ${p.version} (${p.licence}) ${p.at}`]);
const LINE = "=".repeat(80);
const notices = [`Matter Community is built with the work of others: ${herd.length} packages, each under its own licence.\nThe address beside each one has its source.`, ...[...shared].map(([t, who]) => `${[...new Set(who)].join("\n")}\n\n${t}`)].join(`\n\n${LINE}\n\n`);

const out = "src-tauri/target/legal";
mkdirSync(out, { recursive: true });
copyFileSync("../../LICENSE", join(out, "LICENSE.txt"));
writeFileSync(join(out, "THIRD_PARTY_NOTICES.txt"), `${notices}\n`);
console.log(`notices for ${crates.length} crates and ${modules.length} npm packages`);

const home = homedir();
execFileSync("npx", ["tauri", "build", "--config", "src-tauri/tauri.release.conf.json", "--", "--locked"], {
  stdio: "inherit",
  env: { ...process.env, CI: "true", RUSTFLAGS: `--remap-path-prefix=${home}=~`, CFLAGS: `-ffile-prefix-map=${home}=~` },
});
