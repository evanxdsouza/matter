// The app's CSP forbids eval, so a dependency that generates code works in `npm run dev`
// (no CSP there) and shows a blank window in the built app. Fail the build instead.
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Run from the app that was built, so every edition of Matter gets the same check.
const dir = pathToFileURL(`${process.cwd()}/dist/assets/`);
const bad = /\bnew Function\s*\(|[^.\w]eval\s*\(/;
const hits = readdirSync(dir)
  .filter((f) => /\.m?js$/.test(f))
  .filter((f) => bad.test(readFileSync(new URL(f, dir), "utf8")));
if (hits.length) {
  console.error(`no-eval: ${hits.join(", ")} would be blocked by the app's CSP (eval / new Function)`);
  process.exit(1);
}
