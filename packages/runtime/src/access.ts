// The access a graph really asks for, worked out the way the host does (db::grants_needed), so a
// preview can say what the native dialog will say. The host still derives these itself and is
// the one that decides; packages/protocol/fixtures/grant-cases.json keeps the two in step.
import { collectionTarget, type Graph } from "@matter/protocol";

/** "https://example.com" from an address, or undefined if it isn't a plain https one. */
export const originOf = (url: unknown) => {
  if (typeof url !== "string" || !URL.canParse(url)) return undefined;
  const u = new URL(url);
  return u.protocol === "https:" && !u.username && !u.password ? u.origin : undefined;
};

/** What a capability reaches for this instance, as the host writes it: components::resource. */
const resourceOf = (graph: Graph, config: Record<string, unknown>, capability: string) => {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const joined = (items: (string | undefined)[]) => [...new Set(items.filter((i) => i !== undefined))].sort().join(",") || "-";
  if (capability.startsWith("collection.") && typeof config.collectionId === "string") return collectionTarget(graph, config.collectionId).join("/");
  if (capability === "net.fetch") return joined([config.url, ...list(config.alsoAllow)].map(originOf));
  if (capability === "file.pick") return joined(list(config.accept ?? ["pdf", "text"]).map(String));
  return "-";
};

const scopeGrant = (graph: Graph, grant: string) => {
  const [instance = "", capability = ""] = grant.split(/:(.*)/s);
  const inst = graph.instances[instance];
  const resource = resourceOf(graph, inst?.config ?? {}, capability);
  return `@scope:${instance}:${capability}=${inst?.package ?? ""}>${resource}`;
};

/**
 * `graph` is the opened-up graph (expandGraph), so blocks inside components have keys of their own.
 * Block grants plus the host's scope twin for each and a grant per binding. `@` keys sent in are dropped.
 */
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
    : capability === "asset.read" ? "open files you picked here or that this app's records point to"
    : capability === "file.pick" ? `ask you to choose a file (${resource.replace(",", " or ")})`
    : capability === "file.export" ? "save text to a file, where you choose each time"
    : capability === "net.fetch" ? (resource === "-" ? "reach no web address yet" : `load from ${resource.replaceAll(",", ", ")} over the internet`)
    : capability === "state.persist" ? "remember its own data between visits"
    : capability === "ai.generate" ? "send text to your model provider when you press its button"
    : capability;
  return `${instance} (${pkg}): ${what}`;
};
