// The agent's only way to change anything: a proposal the user approves or declines.
// Model output is untrusted, so it is checked against the same schema the host sends as the tool definition.
import { Ajv } from "ajv";
import schema from "./propose.schema.json" with { type: "json" };
import type { PatchOp } from "./patch.js";

export const proposeSchema = schema;

const check = new Ajv({ allErrors: true }).compile<{ reason: string; ops: PatchOp[] }>(schema);

export const parseProposalInput = (input: unknown) =>
  check(input)
    ? { ok: true as const, reason: input.reason, ops: input.ops }
    : { ok: false as const, error: (check.errors ?? []).map((e) => `${e.instancePath || "input"} ${e.message}`).join("; ") };
