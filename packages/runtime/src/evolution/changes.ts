// Two versions of an app side by side: what's different in plain words, and how to take one change
// back out from under later ones.
import type { Graph, PackageIndex, Panel } from "@matter/protocol";
import { same } from "../testing.js";

export type Change = { kind: "added" | "removed" | "changed"; text: string };

export const blockName = (g: Graph, id: string, packages: PackageIndex) =>
  g.layout.panels.find((p) => p.instance === id)?.title ?? packages.get(g.instances[id]?.package ?? "")?.title ?? id;

export const changesBetween = (before: Graph, after: Graph, packages: PackageIndex): { changes: Change[]; kept: string[] } => {
  const changes: Change[] = [];
  const kept: string[] = [];
  const panel = (g: Graph, id: string) => g.layout.panels.find((p) => p.instance === id);
  const wires = (g: Graph, id: string) => g.edges.filter((e) => e.from.instance === id || e.to.instance === id).map((e) => e.id).sort();
  for (const [id, was] of Object.entries(before.instances)) {
    const now = after.instances[id];
    const name = blockName(before, id, packages);
    if (!now) { changes.push({ kind: "removed", text: `“${name}” goes away. Anything it saved to a list stays.` }); continue; }
    const notes: string[] = [];
    if (now.package !== was.package) {
      const [a, b] = [was.package.split("@"), now.package.split("@")];
      notes.push(a[0] === b[0] ? `moves from version ${a[1]} to ${b[1]}` : `is replaced by ${packages.get(now.package)?.title ?? now.package}`);
    }
    if (!same(now.config ?? {}, was.config ?? {})) notes.push("has new settings");
    if (!same(wires(before, id), wires(after, id))) notes.push("is connected differently");
    const [p, q] = [panel(before, id), panel(after, id)];
    if (p && !q) notes.push("is no longer shown");
    else if (!p && q) notes.push("is now shown");
    else if (!same(p, q)) notes.push("looks or sits differently");
    if (notes.length) changes.push({ kind: "changed", text: `“${name}” ${notes.join(", ")}.` });
    else kept.push(name);
  }
  for (const id of Object.keys(after.instances).filter((id) => !before.instances[id])) {
    const region = panel(after, id)?.region;
    changes.push({ kind: "added", text: `“${blockName(after, id, packages)}”${region ? ` appears ${region === "main" ? "in the middle" : region === "bottom" ? "at the bottom" : `on the ${region}`}` : " works behind the scenes"}.` });
  }
  const order = (g: Graph, other: Graph) => g.layout.panels.map((p) => p.instance).filter((i) => panel(other, i));
  if (!same(before.layout.sizes, after.layout.sizes) || !same(order(before, after), order(after, before))) changes.push({ kind: "changed", text: "The layout is rearranged." });
  if (!same(before.bindings, after.bindings)) changes.push({ kind: "changed", text: "It shares different lists with other apps." });
  return { changes, kept };
};

type Keyed = Record<string, unknown>;
const byKey = <T>(items: readonly T[], key: (t: T) => string): Record<string, T> => Object.fromEntries(items.map((t) => [key(t), t]));

/**
 * `now` without the change that turned `before` into `after`. Where someone has since altered the
 * very thing that change made, there's no right answer, so it stops and says what's in the way.
 */
export const takeBack = (before: Graph, after: Graph, now: Graph, packages: PackageIndex): { ok: true; graph: Graph } | { ok: false; inTheWay: string[] } => {
  const inTheWay: string[] = [];
  const merge = <T>(a: Record<string, T>, b: Record<string, T>, c: Record<string, T>, what: (key: string) => string): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const k of Object.keys({ ...c, ...a })) {
      const pick = same(a[k], b[k]) ? c[k] : same(c[k], b[k]) ? a[k] : c[k];
      if (!same(a[k], b[k]) && !same(c[k], b[k]) && !same(c[k], a[k])) inTheWay.push(what(k));
      if (pick !== undefined) out[k] = pick;
    }
    return out;
  };
  const name = (id: string) => blockName(now.instances[id] ? now : after, id, packages);
  const instances = merge(before.instances, after.instances, now.instances, (id) => `${name(id)} has changed since`);
  const edges = Object.values(merge(byKey(before.edges, (e) => e.id), byKey(after.edges, (e) => e.id), byKey(now.edges, (e) => e.id), () => "a connection has changed since"));
  const panels = merge<Panel>(byKey(before.layout.panels, (p) => p.instance), byKey(after.layout.panels, (p) => p.instance), byKey(now.layout.panels, (p) => p.instance), (id) => `the panel of ${name(id)} has changed since`);
  const sizes = merge<unknown>((before.layout.sizes ?? {}) as Keyed, (after.layout.sizes ?? {}) as Keyed, (now.layout.sizes ?? {}) as Keyed, () => "the column sizes have changed since") as NonNullable<Graph["layout"]["sizes"]>;
  const bindings = merge(before.bindings ?? {}, after.bindings ?? {}, now.bindings ?? {}, (k) => `the shared list ${k} has changed since`);
  for (const e of edges) {
    const [from, to] = [e.from.instance, e.to.instance];
    const gone = !instances[from] ? from : !instances[to] ? to : undefined;
    if (gone) inTheWay.push(`${name(gone)} has been connected to ${name(gone === from ? to : from)} since`);
  }
  for (const p of Object.values(panels)) if (!instances[p.instance] || (p.when && !instances[p.when.instance])) inTheWay.push(`the panel of ${name(p.instance)} depends on it now`);
  if (inTheWay.length) return { ok: false, inTheWay: [...new Set(inTheWay)] };
  // Panels keep today's order; one that comes back takes its old place.
  const order = now.layout.panels.map((p) => p.instance).filter((i) => panels[i]);
  before.layout.panels.forEach((p, i) => { if (panels[p.instance] && !order.includes(p.instance)) order.splice(i, 0, p.instance); });
  const { bindings: _old, ...rest } = now;
  return {
    ok: true,
    graph: {
      ...rest, revision: now.revision + 1, instances, edges,
      layout: { panels: order.map((i) => panels[i]!), ...(Object.keys(sizes).length ? { sizes } : {}) },
      ...(Object.keys(bindings).length ? { bindings } : {}),
    },
  };
};
