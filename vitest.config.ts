import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: { "@matter/protocol": fileURLToPath(new URL("./packages/protocol/src/index.ts", import.meta.url)) },
  },
  // Other checkouts live in there, and would run their own copies of these tests.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
});
