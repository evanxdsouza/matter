// Blocks that ship inside Matter, and the live package index. No app or template lives here:
// templates are data that use these blocks (see templates/).
import { validateManifest, type Manifest } from "@matter/protocol";
import { libraryManifests } from "@matter/runtime";
import kit from "./blocks/kit.json" with { type: "json" };

// The generic library and the reading kit: the same JSON files the host reads, so both sides
// resolve a block to the same contract. Built-in contracts don't change; new ones get new versions.
export const manifests: Manifest[] = [...libraryManifests, ...(kit as unknown as Manifest[])];

const shipped = new Set(manifests.map((m) => `${m.id}@${m.version}`));
export const isBuiltIn = (ref: string) => shipped.has(ref);

const live = new Map<string, Manifest>(manifests.map((m) => [`${m.id}@${m.version}`, m] as const));

// shortcut: one module-level index that installs mutate, so every caller sees new packages
// without threading a prop through; move to React context if packages ever change mid-render.
export const packages: ReadonlyMap<string, Manifest> = live;

export type InstalledPackage = { key: string; digest: string; manifest: unknown; source: string; installedAt: string };

// Built-in blocks always win, and an installed package can't take a built-in key (the host refuses
// it too). Installed manifests that fail validation or collide are skipped and reported.
export const applyInstalled = (installed: InstalledPackage[]) => {
  for (const key of [...live.keys()]) if (!isBuiltIn(key)) live.delete(key);
  const skipped: string[] = [];
  for (const p of installed) {
    // The cast is safe: validateManifest just checked the shape against the manifest schema.
    if (validateManifest(p.manifest).length === 0 && !live.has(p.key)) live.set(p.key, p.manifest as Manifest);
    else skipped.push(p.key);
  }
  return skipped;
};

export type Source = { title: string; type: string; authors: string[]; date?: string | null; assetId?: string | null };
export type Note = { content: string; sourceId?: string | null; page?: number | null; quote?: string | null };
export type Task = { title: string; status: "todo" | "doing" | "done"; dueAt?: string | null };
export type Selection = { collectionId: string; recordIds: string[] };
export type FileRef = { assetId: string; mime: string; name: string };
export type Passage = { assetId: string; page: number; text: string };
