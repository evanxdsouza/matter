// Block manifest contract (blueprint section 11). Ports reference schemas as `name@major`.

export type PortKind = "value" | "event" | "query" | "action";
export type Port = { type: PortKind; schema: string };

export type Manifest = {
  apiVersion: "matter/v1";
  id: string;
  version: string;
  kind: "view" | "data" | "action" | "transform" | "integration";
  title: string;
  description?: string;
  ports: { inputs?: Record<string, Port>; outputs?: Record<string, Port> };
  configSchema?: Record<string, unknown>;
  capabilities?: string[];
  // ADR 004: no arbitrary executable entry types in v1.
  entry: { type: "builtin"; handler: string } | { type: "declarative"; view: string };
};

export const PACKAGE_ID = "^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)+$";
export const SEMVER = "^\\d+\\.\\d+\\.\\d+$";
export const SCHEMA_REF = "^[a-z][a-zA-Z0-9.-]*@\\d+$";
export const CAPABILITY = "^[a-z]+(\\.[a-z]+)+$";

const port = {
  type: "object",
  required: ["type", "schema"],
  additionalProperties: false,
  properties: {
    type: { enum: ["value", "event", "query", "action"] },
    schema: { type: "string", pattern: SCHEMA_REF },
  },
} as const;

const portMap = {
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
