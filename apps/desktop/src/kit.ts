// First-party block manifests and the Research Workspace kit (blueprint sections 06 and 28).
import { validateManifest, type Graph, type Manifest } from "@matter/protocol";

const collectionConfig = {
  type: "object",
  required: ["collectionId"],
  properties: { collectionId: { type: "string", minLength: 1 } },
  additionalProperties: false,
};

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
    configSchema: collectionConfig,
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
    configSchema: collectionConfig,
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
    configSchema: collectionConfig,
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

export const RESEARCH_APP = "research";

// A blank workspace: the graph and layout only, no sample records (section 06, step 1).
export const researchKit = (): Graph => ({
  schemaVersion: 1,
  appId: RESEARCH_APP,
  revision: 1,
  instances: {
    sources: { package: "matter.sources@1.0.0", config: { collectionId: "sources" } },
    reader: { package: "matter.pdf-viewer@1.0.0" },
    notes: { package: "matter.notes@1.0.0", config: { collectionId: "notes" } },
    tasks: { package: "matter.tasks@1.0.0", config: { collectionId: "tasks" } },
  },
  edges: [
    { id: "pick-file", from: { instance: "sources", port: "file" }, to: { instance: "reader", port: "file" } },
    { id: "pick-source", from: { instance: "sources", port: "selected" }, to: { instance: "notes", port: "source" } },
    { id: "quote", from: { instance: "reader", port: "passage" }, to: { instance: "notes", port: "passage" } },
  ],
  layout: {
    panels: [
      { instance: "sources", region: "left" },
      { instance: "reader", region: "main" },
      { instance: "notes", region: "right" },
      { instance: "tasks", region: "bottom" },
    ],
  },
});

// Exactly what the kit's blocks declare; validateGraph's `required` must match this.
export const researchGrants = [
  "sources:collection.read",
  "sources:collection.write",
  "sources:asset.import",
  "reader:asset.read",
  "notes:collection.read",
  "notes:collection.write",
  "tasks:collection.read",
  "tasks:collection.write",
];

export type Source = { title: string; type: string; authors: string[]; date?: string | null; assetId?: string | null };
export type Note = { content: string; sourceId?: string | null; page?: number | null; quote?: string | null };
export type Task = { title: string; status: "todo" | "doing" | "done"; dueAt?: string | null };
export type Selection = { collectionId: string; recordIds: string[] };
export type FileRef = { assetId: string; mime: string; name: string };
export type Passage = { assetId: string; page: number; text: string };
