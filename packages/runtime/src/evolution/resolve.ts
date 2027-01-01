// Is there already something that does this? Everything here is worked out from the packages
// themselves, so what the person is told about a change is what it is, not what the model called it.
import type { Graph, Manifest, PackageIndex, Port } from "@matter/protocol";

const COMMON = new Set(["the", "and", "for", "from", "with", "into", "that", "this", "its", "one", "you", "your", "can", "any", "all", "has", "are", "out", "each", "gives", "takes", "turns", "block", "component", "matter", "value", "data"]);
// "counts", "counting" and "counted" should all find "count".
const stem = (w: string) => w.replace(/(ing|ies|ed|es|s)$/, "");
const words = (s: string) => [...new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !COMMON.has(w)).map(stem))];
const about = (m: Manifest) => ({ name: words(`${m.id.split(".").slice(1).join(" ")} ${m.title}`), rest: words(`${m.description ?? ""} ${Object.values(m.ports).flatMap((p) => Object.keys(p ?? {})).join(" ")} ${m.documentation?.slice(0, 2000) ?? ""}`) });

/** The closest existing components, best first. A name says more than a description. */
export const findComponents = (query: string, packages: PackageIndex, limit = 12): [string, Manifest][] => {
  const wanted = words(query);
  return [...packages]
    .map(([key, m]) => {
      const a = about(m);
      return { key, m, score: wanted.reduce((n, w) => n + (a.name.includes(w) ? 3 : a.rest.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.key < b.key ? 1 : -1))
    .slice(0, limit)
    .map((x) => [x.key, x.m]);
};

const shape = (ports: Record<string, Port> | undefined) => Object.values(ports ?? {}).map((p) => `${p.type} ${p.schema}`).sort().join();

/** Something installed or on the shelf that takes the same, gives the same, and talks about the same thing. */
export const lookalike = (made: Manifest, packages: PackageIndex): string | undefined => {
  const mine = about(made);
  const all = [...mine.name, ...mine.rest];
  const hit = [...packages].find(([, m]) => {
    if (m.id === made.id || shape(m.ports.inputs) !== shape(made.ports.inputs) || shape(m.ports.outputs) !== shape(made.ports.outputs)) return false;
    return about(m).name.filter((w) => all.includes(w)).length >= Math.min(2, about(m).name.length);
  });
  return hit?.[0];
};

// Cheapest first. A change is called by the most it takes.
export const ROUTES = ["reconfigure", "recompose", "reuse", "compose", "create"] as const;
export type Route = (typeof ROUTES)[number];

export const routeOf = (before: Graph, after: Graph, made: readonly Manifest[]): Route => {
  if (made.some((m) => m.entry.type === "sandboxed")) return "create";
  if (made.length) return "compose";
  const had = new Set(Object.values(before.instances).map((i) => i.package));
  if (Object.values(after.instances).some((i) => !had.has(i.package))) return "reuse";
  const wiring = (g: Graph) => JSON.stringify([Object.entries(g.instances).map(([id, i]) => [id, i.package]), g.edges, g.layout, g.bindings]);
  return wiring(before) === wiring(after) ? "reconfigure" : "recompose";
};

export type InterfaceChange = { breaking: boolean; text: string };
/** What someone using the old version would notice at its edges. */
export const interfaceChanges = (from: Manifest, to: Manifest): InterfaceChange[] => {
  const out: InterfaceChange[] = [];
  for (const dir of ["inputs", "outputs"] as const) {
    const [a, b] = [from.ports[dir] ?? {}, to.ports[dir] ?? {}];
    const kind = dir.slice(0, -1);
    for (const [n, p] of Object.entries(a)) {
      if (!b[n]) out.push({ breaking: true, text: `the ${kind} ${n} is gone` });
      else if (b[n].type !== p.type || b[n].schema !== p.schema) out.push({ breaking: true, text: `the ${kind} ${n} now carries ${b[n].type} ${b[n].schema}, not ${p.type} ${p.schema}` });
    }
    for (const n of Object.keys(b)) if (!a[n]) out.push({ breaking: false, text: `it has a new ${kind}, ${n}` });
  }
  const settings = (m: Manifest) => m.configSchema as { properties?: object; required?: string[] } | undefined;
  const [had, has] = [Object.keys(settings(from)?.properties ?? {}), Object.keys(settings(to)?.properties ?? {})];
  for (const k of had.filter((k) => !has.includes(k))) out.push({ breaking: true, text: `the setting ${k} is gone` });
  for (const k of has.filter((k) => !had.includes(k))) {
    const must = settings(to)?.required?.includes(k) ?? false;
    out.push({ breaking: must, text: `it has a new setting, ${k}${must ? ", which has to be filled in" : ""}` });
  }
  for (const c of (to.capabilities ?? []).filter((c) => !from.capabilities?.includes(c))) out.push({ breaking: false, text: `it newly asks for ${c}` });
  return out;
};
