import { describe, expect, it } from "vitest";
import { configDefaults, validateManifest } from "@matter/protocol";
import { manifests } from "./builtins";

describe("built-in blocks", () => {
  it("ship valid manifests", () => {
    for (const m of manifests) expect(validateManifest(m), m.id).toEqual([]);
  });

  it("declare their own starting config, so no template is needed to add one", () => {
    const notes = manifests.find((m) => m.id === "matter.notes")!;
    expect(configDefaults(notes)).toEqual({ collectionId: "notes" });
    const reader = manifests.find((m) => m.id === "matter.pdf-viewer")!;
    expect(configDefaults(reader)).toBeUndefined();
  });
});
