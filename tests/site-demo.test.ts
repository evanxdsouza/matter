import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createEvolution, libraryImplementations } from "@matter/runtime";
import { createEvolutionWorld, script } from "../packages/runtime/test/evolution-kit.js";
import { sandbox } from "../packages/runtime/test/kit.js";
import { graphFromTemplate } from "../apps/desktop/src/apps";
import { packages } from "../apps/desktop/src/builtins";
import { shelf } from "../apps/desktop/src/install";
import { templates } from "../apps/desktop/src/templates";
import { ASKED, replies } from "../site/src/live/evolve";

it("Matter accepts what the demo's model says, first time, with no new access", async () => {
  const world = createEvolutionWorld(new Map([...packages, ...shelf]));
  const head = await world.settle(graphFromTemplate(templates.find((t) => t.id === "text-bench")!, "app"));
  const evolution = createEvolution({ name: "Text bench", head, packages: world.packages, kit: { implementations: libraryImplementations, sandbox }, step: script(...replies()).step, host: world.host });
  await evolution.start(ASKED);
  expect(evolution.state.log.filter((l) => !l.ok)).toEqual([]);
  expect(evolution.state.ended).toBeNull();
  expect(evolution.state.phase).toBe("awaiting");
  expect(evolution.state.review!.report.access).toEqual([]);
});

// Commands the demos never reach. A new one in the app has to go here or into world.ts.
const UNUSED = [
  "app_delete", "assistant_step", "backup_restore", "bundle_export", "capability_request", "collection_delete", "collection_rename",
  "draft_delete", "draft_save", "drafts_list", "migration_apply", "migration_preview", "model_connect", "model_forget", "package_install", "package_pick_file", "package_uninstall",
  "records_list", "schema_delete", "sources_import",
];
it("the demo's Mac answers every command the app can send, or says it doesn't", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const sent = [...new Set([...`${read("../apps/desktop/src/host.ts")}${read("../apps/desktop/src/runtime.ts")}`.matchAll(/invoke(?:<.*?>)?\("([a-z_]+)"/g)].map((m) => m[1]!))];
  const answered = new Set([...read("../site/src/live/world.ts").matchAll(/^ {4}([a-z_]+):/gm)].map((m) => m[1]!));
  expect(sent.length).toBeGreaterThan(30);
  expect(sent.filter((c) => !answered.has(c) && !UNUSED.includes(c))).toEqual([]);
  expect(UNUSED.filter((c) => answered.has(c) || !sent.includes(c))).toEqual([]);
});
