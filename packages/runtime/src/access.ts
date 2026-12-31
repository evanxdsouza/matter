// The access a graph really asks for, worked out the way the host does (db::grants_needed), so a
// preview can say what the native dialog will say. The host still derives these itself and is
// the one that decides; packages/protocol/fixtures/grant-cases.json keeps the two in step.
import { collectionTarget, type Graph } from "@matter/protocol";

const scopeGrant = (graph: Graph, grant: string) => {
  const [instance = "", capability = ""] = grant.split(/:(.*)/s);
  const inst = graph.instances[instance];
  const local = inst?.config?.collectionId;
  const resource = typeof local === "string" && capability.startsWith("collection.") ? collectionTarget(graph, local).join("/") : "-";
  return `@scope:${instance}:${capability}=${inst?.package ?? ""}>${resource}`;
};

/** Block grants plus the host's scope twin for each and a grant per binding. `@` keys sent in are dropped. */
export const hostGrants = (graph: Graph, blockGrants: readonly string[]) => {
  const own = blockGrants.filter((g) => !g.startsWith("@"));
  const binds = Object.entries(graph.bindings ?? {}).map(([local, b]) => `@bind:${local}=${b.app}/${b.collection}`);
  return [...own, ...own.map((g) => scopeGrant(graph, g)), ...binds];
};

/** The native dialog's line for a host key, minus the bullet; undefined for plain block grants. */
export const describeGrant = (appId: string, grant: string, appName: (id: string) => string = (id) => id) => {
  if (grant.startsWith("@bind:")) {
    const [local = "", target = ""] = grant.slice(6).split(/=(.*)/s);
    const [app = "", collection = ""] = target.split(/\/(.*)/s);
    return `share "${collection}" from ${appName(app)} into this app as ${local}`;
  }
  if (!grant.startsWith("@scope:")) return undefined;
  const [who = "", target = ""] = grant.slice(7).split(/=(.*)/s);
  const [instance = "", capability = ""] = who.split(/:(.*)/s);
  const [pkg = "", resource = "-"] = target.split(/>(.*)/s);
  const [owner = "", collection = ""] = resource.split(/\/(.*)/s);
  const place = owner === appId ? `"${collection}" in this app` : `"${collection}" from ${appName(owner)}`;
  const what =
    capability === "collection.read" ? `read records in ${place} (read-only)`
    : capability === "collection.write" ? `add, change and delete records in ${place}`
    : capability === "asset.import" ? "import files you pick"
    : capability === "asset.read" ? "open files that its app's records point to"
    : capability;
  return `${instance} (${pkg}): ${what}`;
};
