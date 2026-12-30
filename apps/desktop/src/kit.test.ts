import { describe, expect, it } from "vitest";
import { validateGraph, validateManifest } from "@matter/protocol";
import { manifests, packages, researchGrants, researchKit } from "./kit";

describe("research kit", () => {
  it("ships valid manifests", () => {
    for (const m of manifests) expect(validateManifest(m), m.id).toEqual([]);
  });

  it("validates cleanly and asks for exactly the grants it declares", () => {
    const v = validateGraph(researchKit(), packages);
    expect(v.diagnostics).toEqual([]);
    expect(v.required.map((r) => `${r.instance}:${r.capability}`).sort()).toEqual([...researchGrants].sort());
  });
});
