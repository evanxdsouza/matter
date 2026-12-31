import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanEmail } from "./email.mjs";

test("keeps a real address, lowercased and trimmed", () => {
  assert.equal(cleanEmail("  Ada@Example.COM "), "ada@example.com");
});

test("refuses what can't be an address", () => {
  for (const bad of ["", "ada", "ada@", "@example.com", "ada@example", "a b@example.com", 42, null, {}])
    assert.equal(cleanEmail(bad), null, String(bad));
  assert.equal(cleanEmail(`${"a".repeat(250)}@example.com`), null);
});
