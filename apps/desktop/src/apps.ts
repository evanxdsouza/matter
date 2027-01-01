// The app library's logic, independent of any template or block.
import { validateGraph, type Graph, type PackageIndex } from "@matter/protocol";
import { createApp, type RevisionStore } from "@matter/runtime";

export type AppSummary = { id: string; name: string; headRevisionId: string | null; revision: number | null; updatedAt: string | null };

// A template is data: a starting graph without identity. Instantiating one gives it an app id.
export type Template = {
  format: 1;
  id: string;
  name: string;
  description: string;
  graph: Pick<Graph, "instances" | "edges" | "layout" | "bindings">;
  /** A setting the person fills in before the app is made, such as an address. */
  ask?: { instance: string; key: string; label: string };
};

/** Whether anything in an app, components' insides included, keeps records in a list. */
export const usesData = (graph: Graph, packages: PackageIndex) =>
  validateGraph(graph, packages).required.some((r) => r.capability.startsWith("collection."));

export const newAppId = () => `app-${crypto.randomUUID().slice(0, 8)}`;

export const blankGraph = (appId: string): Graph => ({
  schemaVersion: 1,
  appId,
  revision: 1,
  instances: {},
  edges: [],
  layout: { panels: [] },
});

export const graphFromTemplate = (template: Template, appId: string): Graph => ({
  ...blankGraph(appId),
  ...structuredClone(template.graph),
});

// Exactly the access the graph's blocks declare; the host still asks the person natively.
export const grantsFor = (graph: Graph, packages: PackageIndex) =>
  validateGraph(graph, packages).required.map((r) => `${r.instance}:${r.capability}`);

export const createAppFromGraph = async (store: RevisionStore, packages: PackageIndex, graph: Graph) => {
  const made = await createApp(store, packages, graph, grantsFor(graph, packages));
  if (!made.ok) throw new Error(made.diagnostics.map((d) => d.message).join("; "));
  return graph.appId;
};

// Reopen what was open last; with nothing remembered, open the only app or show the library.
export const startApp = (apps: AppSummary[], lastOpened: string | null) =>
  apps.find((a) => a.id === lastOpened)?.id ?? (apps.length === 1 ? (apps[0]?.id ?? null) : null);

export type Opened = { ok: true; revision: Awaited<ReturnType<RevisionStore["head"]>> & object } | { ok: false; error: string };

export const openApp = async (store: RevisionStore, packages: PackageIndex, appId: string): Promise<Opened> => {
  const head = await store.head(appId);
  if (!head) return { ok: false, error: `there's no app ${appId}` };
  const check = validateGraph(head.graph, packages);
  if (!check.ok) {
    const why = check.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    return { ok: false, error: `this app's saved layout doesn't validate: ${why.join("; ")}` };
  }
  return { ok: true, revision: head };
};
