// Getting packages onto this Mac. Every route ends at the host, which checks each package again
// and installs a set whole or not at all. Nothing installed can reach anything until an app that
// uses it is saved and the person allows it.
import { digest, packageRef, validatePackage, withDependencies, type Graph, type Manifest } from "@matter/protocol";
import { makeBundle, type Bundle } from "@matter/runtime";
import { applyInstalled, isBuiltIn, packages } from "./builtins";
import { createAppFromGraph } from "./apps";
import { newAppStore, packageHost } from "./host";
import registry from "./registry.json";

/** What ships beside Matter, ready to install. */
export const shelf: ReadonlyMap<string, Manifest> = new Map(registry.packages.map((p) => [packageRef(p.manifest as Manifest), p.manifest as Manifest]));

/** Re-reads what's installed. Returns the packages that can't be used. */
export const refreshPackages = async () => applyInstalled(await packageHost.list());

/** What a graph needs from the shelf, each package after what it's made of. */
export const missingFor = (graph: Pick<Graph, "instances">, installed: ReadonlyMap<string, Manifest> = packages) => {
  const all = new Map([...shelf, ...installed]);
  const refs = new Set<string>();
  for (const { package: ref } of Object.values(graph.instances)) {
    const need = withDependencies(ref, all);
    if (!need.ok) throw new Error(`This needs ${need.missing}, which Matter doesn't have.`);
    for (const r of need.refs) if (!installed.has(r)) refs.add(r);
  }
  return [...refs];
};

export const installFor = async (graph: Pick<Graph, "instances">) => {
  const refs = missingFor(graph);
  if (!refs.length) return;
  const entries = await Promise.all(refs.map(async (r) => ({ digest: await digest(shelf.get(r)!), manifest: shelf.get(r)! })));
  await packageHost.installBundle({ format: "matter/bundle/v1", packages: entries }, "made");
  await refreshPackages();
};

/**
 * Saves a new app, whole or not at all. What it's made with is installed first, which gives it no
 * access; the host then asks natively for whatever its blocks declare. A blank app asks for nothing.
 */
export const makeApp = async (name: string, graph: Graph) => {
  await installFor(graph);
  return createAppFromGraph(newAppStore({ name }), packages, graph);
};

/** Installs a component made here. Throws with every reason if it isn't sound. */
export const installMade = async (manifest: Manifest) => {
  const problems = validatePackage(manifest, packages);
  if (problems.length) throw new Error(problems.map((p) => p.message).join("; "));
  const bundle: Bundle = { format: "matter/bundle/v1", packages: [{ digest: await digest(manifest), manifest }] };
  await packageHost.installBundle(bundle, "made");
  await refreshPackages();
};

/** Saves a component, and everything it's made of that isn't part of Matter, to a file the person picks. */
export const exportPackage = async (ref: string) => packageHost.export(await makeBundle(ref, packages, isBuiltIn), ref);
