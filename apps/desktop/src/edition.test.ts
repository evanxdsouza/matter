import { expect, it } from "vitest";
import { manifests } from "./builtins";
import { community, works } from "./edition";

it("offers a block that asks a model only where something can answer it", () => {
  const without = manifests.filter((m) => !works(community, m)).map((m) => m.id);
  expect(without).toEqual(["matter.ask-model"]);
  expect(manifests.every((m) => works({ ...community, hasModel: true }, m))).toBe(true);
});
