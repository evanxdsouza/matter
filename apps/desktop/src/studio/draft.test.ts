// What the workshop opens from storage, and what it only offers to delete.
import { describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => stored.rows }));
import { draftHost } from "../host";
import { newCode, newComposite } from "./draft";

const at = "2027-01-02T10:00:00Z";
const code = newCode("Shout");
const inside = newComposite("Timer");

describe("drafts that were stored", () => {
  it("opens the good ones and sets the damaged ones aside", async () => {
    stored.rows = [{ id: code.id, doc: code, updatedAt: at }, { id: "torn", doc: null, updatedAt: at }, { id: inside.id, doc: inside, updatedAt: at }];
    expect(await draftHost.list()).toEqual({ drafts: [code, inside], damaged: [{ id: "torn", updatedAt: at }] });
  });

  it("still opens one that isn't finished", async () => {
    const half = { ...code, manifest: { ...code.manifest, title: "", id: "Not An Id", ports: {} } };
    stored.rows = [{ id: code.id, doc: half, updatedAt: at }];
    expect((await draftHost.list()).drafts).toEqual([half]);
  });

  it.each([
    ["no manifest", { sample: code.sample }],
    ["no title", { ...code, manifest: { ...code.manifest, title: undefined } }],
    ["no ports", { ...code, manifest: { ...code.manifest, ports: null } }],
    ["code that isn't text", { ...code, manifest: { ...code.manifest, entry: { ...code.manifest.entry, source: 1 } } }],
    ["no blocks inside", { ...inside, manifest: { ...inside.manifest, entry: { type: "composite", graph: {} } } }],
    ["nothing to try it with", { manifest: code.manifest }],
    ["a list for a document", []],
  ])("never opens one with %s", async (_what, doc) => {
    stored.rows = [{ id: "x", doc, updatedAt: at }];
    expect(await draftHost.list()).toEqual({ drafts: [], damaged: [{ id: "x", updatedAt: at }] });
  });
});
