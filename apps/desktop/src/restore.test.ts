// A restore has to reach the app that's open, or the window goes on showing the old version.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Revision } from "@matter/runtime";

const shown = vi.hoisted(() => ({ restored: undefined as ((r: Revision) => void) | undefined }));
vi.mock("./pdf", () => ({})); // pdf.js wants a real window
vi.mock("./AppView", () => ({ useSession: () => null, AppView: () => null }));
vi.mock("./History", () => ({ History: (p: { onRestored: (r: Revision) => void }) => ((shown.restored = p.onRestored), null) }));
vi.stubGlobal("localStorage", { getItem: () => null });
import { Workspace } from "./App";
import { blankGraph } from "./apps";
import { community, EditionProvider } from "./edition";

it("the open app takes up the version History restored", () => {
  const at = (n: number): Revision => ({ id: `r${n}`, appId: "a", parentId: null, graph: { ...blankGraph("a"), revision: n }, digest: "", author: "user", reason: "", createdAt: "" });
  const onChanged = vi.fn();
  const atHistory = { ...community, useWorkspace: ({ mode, go }: Parameters<typeof community.useWorkspace>[0]) => (mode !== "history" && go("history"), {}) };
  renderToStaticMarkup(createElement(EditionProvider, { value: atHistory }, createElement(Workspace, { common: async () => [], name: "A", revision: at(1), trouble: null, onChanged, onLibrary: () => undefined })));
  shown.restored!(at(2));
  expect(onChanged).toHaveBeenCalledWith(at(2));
});
