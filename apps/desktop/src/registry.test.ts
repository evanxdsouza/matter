import { describe, expect, it } from "vitest";
import { digest, packageRef, validatePackage, type Manifest } from "@matter/protocol";
import { manifests } from "./builtins";
import registry from "./registry.json";
import { formatReference } from "./blocks/Citations";

describe("catalogue", () => {
  it("every entry is a valid manifest whose digest matches (the host checks the same digests)", async () => {
    const index = new Map(manifests.map((m) => [packageRef(m), m] as const));
    for (const p of registry.packages) {
      expect(validatePackage(p.manifest, index)).toEqual([]); // so each comes after what it needs
      expect(await digest(p.manifest)).toBe(p.digest);
      index.set(packageRef(p.manifest as Manifest), p.manifest as Manifest);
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
