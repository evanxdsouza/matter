// Synthetic research-kit fixture (blueprint section 06). No real user data.
import type { Graph, Manifest } from "@matter/protocol";

export const sources: Manifest = {
  apiVersion: "matter/v1",
  id: "matter.sources",
  version: "1.0.0",
  kind: "view",
  title: "Sources",
  ports: {
    outputs: {
      records: { type: "query", schema: "matter.source@1" },
      selected: { type: "value", schema: "matter.selection@1" },
    },
  },
  configSchema: {
    type: "object",
    required: ["collectionId"],
    properties: { collectionId: { type: "string" } },
    additionalProperties: false,
  },
  capabilities: ["collection.read", "collection.write"],
  entry: { type: "builtin", handler: "sources" },
};

export const notes: Manifest = {
  apiVersion: "matter/v1",
  id: "matter.notes",
  version: "1.0.0",
  kind: "view",
  title: "Notes",
  ports: {
    inputs: { source: { type: "value", schema: "matter.selection@1" } },
    outputs: { notes: { type: "query", schema: "matter.note@1" } },
  },
  capabilities: ["collection.read", "collection.write"],
  entry: { type: "builtin", handler: "notes" },
};

export const citations: Manifest = {
  apiVersion: "matter/v1",
  id: "matter.citations",
  version: "1.0.0",
  kind: "view",
  title: "Citation Manager",
  ports: {
    inputs: { sources: { type: "query", schema: "matter.source@1" } },
    outputs: { references: { type: "value", schema: "matter.referenceList@1" } },
  },
  configSchema: {
    type: "object",
    properties: { style: { enum: ["apa", "mla", "chicago"] } },
    additionalProperties: false,
  },
  capabilities: ["collection.read"],
  entry: { type: "builtin", handler: "citationManager" },
};

// A v2 citation block that only speaks matter.source@2, for schema-mismatch tests.
export const citationsV2: Manifest = {
  ...citations,
  version: "2.0.0",
  ports: { ...citations.ports, inputs: { sources: { type: "query", schema: "matter.source@2" } } },
};

export const packages = new Map(
  [sources, notes, citations, citationsV2].map((m) => [`${m.id}@${m.version}`, m] as const),
);

export const researchGraph = (): Graph => ({
  schemaVersion: 1,
  appId: "research-01",
  revision: 1,
  instances: {
    sources: { package: "matter.sources@1.0.0", config: { collectionId: "sources-db" } },
    notes: { package: "matter.notes@1.0.0" },
  },
  edges: [{ id: "edge-1", from: { instance: "sources", port: "selected" }, to: { instance: "notes", port: "source" } }],
  layout: {
    panels: [
      { instance: "sources", region: "left" },
      { instance: "notes", region: "main" },
    ],
  },
});

export const researchGrants = [
  "sources:collection.read",
  "sources:collection.write",
  "notes:collection.read",
  "notes:collection.write",
];
