import { describe, expect, it } from "vitest";
import { digest, validateManifest } from "@matter/protocol";
import registry from "./registry.json";
import { formatReference } from "./blocks/Citations";

describe("catalogue", () => {
  it("every entry is a valid manifest whose digest matches (the host checks the same digests)", async () => {
    for (const p of registry.packages) {
      expect(validateManifest(p.manifest)).toEqual([]);
      expect(await digest(p.manifest)).toBe(p.digest);
    }
  });
});

describe("formatReference", () => {
  const src = { title: "Attention and memory", type: "pdf", authors: ["Smith, J.", "Lee, K."], date: "2021-04-02" };
  it("formats the three styles", () => {
    expect(formatReference(src, "apa")).toBe("Smith, J., & Lee, K. (2021). Attention and memory.");
    expect(formatReference(src, "mla")).toBe("Smith, J., and Lee, K. Attention and memory. 2021.");
    expect(formatReference(src, "chicago")).toBe("Smith, J., and Lee, K. 2021. Attention and memory.");
  });
  it("copes with missing authors and date", () => {
    expect(formatReference({ title: "Untitled scan", type: "pdf", authors: [] }, "apa")).toBe("Untitled scan. (n.d.).");
  });
});
