// A nudge, worked out here from what a running app already says about itself. It looks at the one app
// that's open, sends nothing anywhere, and starts nothing: the person decides whether to ask.
import type { BlockDiagnostics } from "../session.js";
import type { Trouble } from "./describe.js";

// Waiting, being told no, or having nothing yet isn't a fault to fix.
const FINE = /^(CANCELLED|GRANT|COLLECTION_UNINITIALIZED|CONFIRMATION_REQUIRED|PREVIEW|DISABLED|BUSY|NETWORK)/;

export const troubles = (diagnostics: readonly BlockDiagnostics[], limit = 3): Trouble[] =>
  diagnostics
    .filter((d) => d.lifecycle === "failed" || d.lastResult?.ok === false)
    .map((d) => ({ block: d.instance, codes: [...new Set(d.log.filter((l) => l.level === "error" && !FINE.test(l.code)).map((l) => l.code))] }))
    .filter((t) => t.codes.length)
    .slice(0, limit);
