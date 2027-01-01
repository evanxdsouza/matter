// Block manifest contract (blueprint section 11). Ports reference schemas as `name@major`.
import { FAMILY_REF, FIELD_NAME, type SchemaDefinition } from "./data.js";
import type { ComponentGraph, ComponentTest, UiNode } from "./component.js";

export type PortKind = "value" | "event" | "query" | "action";
// `from` narrows a generic RECORD port: "config:<field>" is the family of the collection that
// config field names, "input:<port>" is whatever arrives on that input (ADR 013).
export type Port = { type: PortKind; schema: string; from?: string };

// matter/v1 is a block Matter ships code for. matter/v2 is a component: made of other blocks, or
// code that runs in the sandbox (component.ts). Each has its own schema; v1's hasn't changed.
export type Manifest = {
  apiVersion: "matter/v1" | "matter/v2";
  id: string;
  version: string;
  kind: "view" | "data" | "action" | "transform" | "integration" | "component";
  title: string;
  description?: string;
  ports: { inputs?: Record<string, Port>; outputs?: Record<string, Port> };
  configSchema?: Record<string, unknown>;
  capabilities?: string[];
  // ADR 004: no executable entry types in v1. ADR 015: `sandboxed` source runs only in the sandbox.
  entry:
    | { type: "builtin"; handler: string }
    | { type: "declarative"; view: string }
    | { type: "composite"; graph: ComponentGraph }
    | { type: "sandboxed"; language: "javascript"; source: string };
  // Data models the package brings, the families it needs, and which family each collection
  // field of its config must hold. All refs to families are `id@major`.
  data?: { provides?: SchemaDefinition[]; requires?: string[]; collections?: Record<string, string> };
  // The rest is matter/v2 only.
  runtime?: number;
  documentation?: string;
  dependencies?: Record<string, string>; // id → exact version
  state?: Record<string, unknown>;
  ui?: UiNode;
  assets?: Record<string, { mime: string; data: string }>;
  tests?: ComponentTest[];
};

export const PACKAGE_ID = "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)+$";
export const SEMVER = "^\\d+\\.\\d+\\.\\d+$";
export const SCHEMA_REF = "^[a-z][a-zA-Z0-9.-]*@\\d+$";
export const CAPABILITY = "^[a-z]+(\\.[a-z]+)+$";
export const PORT_FROM = "^(config|input):[a-zA-Z][a-zA-Z0-9_]*$";

const port = {
  type: "object",
  required: ["type", "schema"],
  additionalProperties: false,
  properties: {
    type: { enum: ["value", "event", "query", "action"] },
    schema: { type: "string", pattern: SCHEMA_REF },
    from: { type: "string", pattern: PORT_FROM },
  },
} as const;

export const portMap = {
  type: "object",
  maxProperties: 32,
  propertyNames: { pattern: "^[a-zA-Z][a-zA-Z0-9_]*$" },
  additionalProperties: port,
} as const;

export const manifestSchema = {
  type: "object",
  required: ["apiVersion", "id", "version", "kind", "title", "ports", "entry"],
  additionalProperties: false,
  properties: {
    apiVersion: { const: "matter/v1" },
    id: { type: "string", pattern: PACKAGE_ID, maxLength: 128 },
    version: { type: "string", pattern: SEMVER },
    kind: { enum: ["view", "data", "action", "transform", "integration"] },
    title: { type: "string", minLength: 1, maxLength: 80 },
    description: { type: "string", maxLength: 2000 },
    ports: {
      type: "object",
      additionalProperties: false,
      properties: { inputs: portMap, outputs: portMap },
    },
    configSchema: { type: "object" },
    capabilities: {
      type: "array",
      uniqueItems: true,
      maxItems: 16,
      items: { type: "string", pattern: CAPABILITY },
    },
    data: {
      type: "object",
      additionalProperties: false,
      properties: {
        // Each document is checked in full by checkSchemaDefinition (see validateManifest).
        provides: { type: "array", maxItems: 16, items: { type: "object" } },
        requires: { type: "array", maxItems: 32, uniqueItems: true, items: { type: "string", pattern: FAMILY_REF } },
        collections: { type: "object", maxProperties: 16, propertyNames: { pattern: FIELD_NAME }, additionalProperties: { type: "string", pattern: FAMILY_REF } },
      },
    },
    entry: {
      oneOf: [
        {
          type: "object",
          required: ["type", "handler"],
          additionalProperties: false,
          properties: { type: { const: "builtin" }, handler: { type: "string" } },
        },
        {
          type: "object",
          required: ["type", "view"],
          additionalProperties: false,
          properties: { type: { const: "declarative" }, view: { type: "string" } },
        },
      ],
    },
  },
} as const;

export const packageRef = (m: Pick<Manifest, "id" | "version">) => `${m.id}@${m.version}`;

// A new block's starting config is whatever its package declares as `default` in its config
// schema. Anything required without a default is left for the person to fill in.
export const configDefaults = (manifest: Manifest): Record<string, unknown> | undefined => {
  const props = manifest.configSchema?.properties;
  if (typeof props !== "object" || props === null) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(props)) {
    if (typeof spec === "object" && spec !== null && "default" in spec) out[key] = structuredClone((spec as { default: unknown }).default);
  }
  return out;
};
