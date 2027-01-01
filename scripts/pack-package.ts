// Turns a manifest, or a folder holding a component, into an installable package file: validates
// it the way Matter will and pins it with its digest. Components in the registry come after what
// they depend on.
//   npm run pack-package -- path/to/manifest.json|path/to/component-folder [--registry]
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { digest, packageRef, validatePackage, type Manifest } from "@matter/protocol";
import { declarativeView } from "../apps/desktop/src/blocks/Declarative.tsx";
import { manifests } from "../apps/desktop/src/builtins.ts";
import { loadComponent } from "./component-dir.ts";

const [path, flag] = process.argv.slice(2);
if (!path) {
  console.error("usage: npm run pack-package -- manifest.json|component-folder [--registry]");
  process.exit(2);
}
const file = new URL("../apps/desktop/src/registry.json", import.meta.url);
const registry = JSON.parse(readFileSync(file, "utf8")) as { packages: { manifest: Manifest }[] };
const known = new Map([...manifests, ...registry.packages.map((p) => p.manifest)].map((m) => [packageRef(m), m] as const));
const manifest = statSync(path).isDirectory() ? loadComponent(path) : (JSON.parse(readFileSync(path, "utf8")) as Manifest);
const problems = validatePackage(manifest, known).map((d) => d.message);
if (manifest.entry?.type === "declarative" && !declarativeView(manifest.entry.view)) {
  problems.push(`entry.view "${manifest.entry.view}" isn't a view Matter has (only table:field,field,…)`);
}
if (problems.length) {
  console.error(`${path} won't install:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
const pinned = { digest: await digest(manifest), manifest };
const key = `${manifest.id}@${manifest.version}`;

if (flag === "--registry") {
  if (registry.packages.some((p) => `${p.manifest.id}@${p.manifest.version}` === key)) {
    console.error(`${key} is already in the registry. Published versions never change: bump the version.`);
    process.exit(1);
  }
  registry.packages.push(pinned);
  writeFileSync(file, JSON.stringify(registry, null, 2) + "\n");
  console.log(`added ${key} to apps/desktop/src/registry.json`);
} else {
  const out = `${manifest.id}-${manifest.version}.json`;
  writeFileSync(out, JSON.stringify(pinned, null, 2) + "\n");
  console.log(`wrote ${out} (${pinned.digest})`);
}
