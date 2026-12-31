// The app's CSP forbids eval, so a dependency that generates code works in `npm run dev`
// (no CSP there) and shows a blank window in the built app. Fail the build instead.
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../dist/assets/", import.meta.url);
const bad = /\bnew Function\s*\(|[^.\w]eval\s*\(/;
const hits = readdirSync(dir)
  .filter((f) => /\.m?js$/.test(f))
  .filter((f) => bad.test(readFileSync(new URL(f, dir), "utf8")));
if (hits.length) {
  console.error(`no-eval: ${hits.join(", ")} would be blocked by the app's CSP (eval / new Function)`);
  process.exit(1);
}
