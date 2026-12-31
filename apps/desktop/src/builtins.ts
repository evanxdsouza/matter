// Blocks that ship inside Matter, and the live package index. No app or template lives here:
// templates are data that use these blocks (see templates/).
import { validateManifest, type Manifest } from "@matter/protocol";

// Each block names the collection it starts on; collections are private to the app they're in.
const collectionConfig = (startOn: string) => ({
  type: "object",
  required: ["collectionId"],
  properties: { collectionId: { type: "string", minLength: 1, default: startOn } },
  additionalProperties: false,
});

export const manifests: Manifest[] = [
  {
    apiVersion: "matter/v1",
    id: "matter.sources",
    version: "1.0.0",
    kind: "view",
    title: "Sources",
    description: "Import PDFs and keep their metadata.",
    ports: {
      outputs: {
        records: { type: "query", schema: "matter.source@1" },
        selected: { type: "value", schema: "matter.selection@1" },
        file: { type: "value", schema: "matter.fileRef@1" },
      },
    },
    configSchema: collectionConfig("sources"),
    capabilities: ["collection.read", "collection.write", "asset.import"],
    entry: { type: "builtin", handler: "sources" },
  },
  {
    apiVersion: "matter/v1",
    id: "matter.pdf-viewer",
    version: "1.0.0",
    kind: "view",
    title: "Reader",
    description: "Read a PDF and pick passages by page.",
    ports: {
      inputs: { file: { type: "value", schema: "matter.fileRef@1" } },
      outputs: { passage: { type: "value", schema: "matter.passage@1" } },
    },
    capabilities: ["asset.read"],
    entry: { type: "builtin", handler: "pdfViewer" },
  },
  {
    apiVersion: "matter/v1",
    id: "matter.notes",
    version: "1.0.0",
    kind: "view",
    title: "Notes",
    description: "Notes linked to a source and page.",
    ports: {
      inputs: {
        source: { type: "value", schema: "matter.selection@1" },
        passage: { type: "value", schema: "matter.passage@1" },
      },
      outputs: { notes: { type: "query", schema: "matter.note@1" } },
    },
    configSchema: collectionConfig("notes"),
    capabilities: ["collection.read", "collection.write"],
    entry: { type: "builtin", handler: "notes" },
  },
  {
    apiVersion: "matter/v1",
    id: "matter.tasks",
    version: "1.0.0",
    kind: "view",
    title: "Tasks",
    description: "Things to do, with optional due dates.",
    ports: { outputs: { tasks: { type: "query", schema: "matter.task@1" } } },
    configSchema: collectionConfig("tasks"),
    capabilities: ["collection.read", "collection.write"],
    entry: { type: "builtin", handler: "tasks" },
  },
];

const live = new Map<string, Manifest>(manifests.map((m) => [`${m.id}@${m.version}`, m] as const));

// shortcut: one module-level index that installs mutate, so every caller sees new packages
// without threading a prop through; move to React context if packages ever change mid-render.
export const packages: ReadonlyMap<string, Manifest> = live;

export type InstalledPackage = { key: string; digest: string; manifest: unknown; source: string; installedAt: string };

// Built-in kit blocks always win; installed manifests that fail validation are skipped and reported.
export const applyInstalled = (installed: InstalledPackage[]) => {
  for (const key of [...live.keys()]) if (!manifests.some((m) => `${m.id}@${m.version}` === key)) live.delete(key);
  const skipped: string[] = [];
  for (const p of installed) {
    // The cast is safe: validateManifest just checked the shape against the manifest schema.
    if (validateManifest(p.manifest).length === 0) {
      if (!live.has(p.key)) live.set(p.key, p.manifest as Manifest);
    } else skipped.push(p.key);
  }
  return skipped;
};

export type Source = { title: string; type: string; authors: string[]; date?: string | null; assetId?: string | null };
export type Note = { content: string; sourceId?: string | null; page?: number | null; quote?: string | null };
export type Task = { title: string; status: "todo" | "doing" | "done"; dueAt?: string | null };
export type Selection = { collectionId: string; recordIds: string[] };
export type FileRef = { assetId: string; mime: string; name: string };
export type Passage = { assetId: string; page: number; text: string };
