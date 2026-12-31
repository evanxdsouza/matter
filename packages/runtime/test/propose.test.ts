import { describe, expect, it } from "vitest";
import { parseProposalInput } from "../src/propose.js";

describe("parseProposalInput", () => {
  it("accepts well-formed ops", () => {
    const r = parseProposalInput({ reason: "add tasks", ops: [{ op: "addPanel", instance: "tasks", region: "bottom" }] });
    expect(r.ok).toBe(true);
  });

  it("refuses ops it doesn't know, including anything shaped like a commit", () => {
    expect(parseProposalInput({ reason: "x", ops: [{ op: "commit" }] }).ok).toBe(false);
    expect(parseProposalInput({ reason: "x", ops: [{ op: "addPanel", instance: "t", region: "sky" }] }).ok).toBe(false);
    expect(parseProposalInput({ reason: "x", ops: [], approve: true }).ok).toBe(false);
  });
});
