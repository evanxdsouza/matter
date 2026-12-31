// Turns a manifest into an installable package file: validates it the way Matter will,
// refuses anything that isn't builtin or declarative, and pins it with its digest.
//   npm run pack-package -- path/to/manifest.json [--registry]
import { readFileSync, writeFileSync } from "node:fs";
import { digest, validateManifest, type Manifest } from "@matter/protocol";
import { declarativeView } from "../apps/desktop/src/blocks/Declarative.tsx";

const [path, flag] = process.argv.slice(2);
if (!path) {
  console.error("usage: npm run pack-package -- manifest.json [--registry]");
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(path, "utf8")) as Manifest;
const problems = validateManifest(manifest).map((d) => d.message);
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
  const file = new URL("../apps/desktop/src/registry.json", import.meta.url);
  const registry = JSON.parse(readFileSync(file, "utf8")) as { packages: { manifest: Manifest }[] };
  if (registry.packages.some((p) => `${p.manifest.id}@${p.manifest.version}` === key)) {
    console.error(`${key} is already in the registry. Published versions never change: bump the version.`);
    process.exit(1);
  }
  // Compose pre-fills this; blocks that read a collection start on your sources.
  const takesCollection = Boolean((manifest.configSchema?.properties as Record<string, unknown> | undefined)?.collectionId);
  registry.packages.push({ ...pinned, ...(takesCollection && { defaultConfig: { collectionId: "sources" } }) } as never);
  writeFileSync(file, JSON.stringify(registry, null, 2) + "\n");
  console.log(`added ${key} to apps/desktop/src/registry.json`);
} else {
  const out = `${manifest.id}-${manifest.version}.json`;
  writeFileSync(out, JSON.stringify(pinned, null, 2) + "\n");
  console.log(`wrote ${out} (${pinned.digest})`);
}
