// The agent's only way to change anything: a proposal the user approves or declines.
// Model output is untrusted, so it is checked against the same schema the host sends as the tool definition.
import { schemaCheck } from "@matter/protocol";
import schema from "./propose.schema.json" with { type: "json" };
import type { PatchOp } from "./patch.js";

export const proposeSchema = schema;

const check = schemaCheck(schema);

export const parseProposalInput = (input: unknown) => {
  const problems = check(input);
  if (problems.length) return { ok: false as const, error: problems.map((p) => `${p.path || "input"} ${p.message}`).join("; ") };
  // The schema just checked this shape.
  const ok = input as { reason: string; ops: PatchOp[] };
  return { ok: true as const, reason: ok.reason, ops: ok.ops };
};
