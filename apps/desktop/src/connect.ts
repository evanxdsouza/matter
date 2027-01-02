// What may be connected to what, and the edits built on it: adding a block beside another, moving,
// copying and swapping one. Everything comes from the blocks' contracts, and comes out as patch ops.
import { compatible, effectiveContracts, packageRef, type Graph, type Manifest, type PackageIndex, type Port, type Region } from "@matter/protocol";
import type { PatchOp } from "@matter/runtime";
import { defaultConfig, freshId } from "./draft";

const RECORD = "matter.record@1";
const VALUE = "matter.value@1";
const SCALARS = ["matter.number@1", "matter.text@1", "matter.boolean@1"];
// Ports that say how a block is doing, not what it's for. Offered, but never connected unasked.
const ASIDE = new Set(["problem", "problems", "valid", "info", "reset", "enabled", "when"]);
// What a figure is out of, as on a Metric Card. The figure itself goes in the port beside it.
const OUT_OF = "total";
const FLOWS = new Set<Port["type"]>(["value", "query"]);

/** One output that may feed one input. `exact` means the same kind of thing, not just something it can take. */
export type Link = { from: string; to: string; exact: boolean };

const joins = (out: Port, carried: string, inp: Port) => compatible(out, carried, inp, inp.schema).ok === true;
// A port called "value" that takes any value is there to show whatever it's given.
const exact = (carried: string, inp: Port, name: string) => carried === inp.schema || inp.schema === RECORD || (name === "value" && inp.schema === VALUE && SCALARS.includes(carried));

/** Everything in the app that could feed this input, best matches first. */
export const sourcesFor = (graph: Graph, packages: PackageIndex, id: string, port: string): Link[] => {
  const inp = packages.get(graph.instances[id]?.package ?? "")?.ports.inputs?.[port];
  if (!inp) return [];
  const contracts = effectiveContracts(graph, packages);
  return Object.entries(graph.instances)
    .filter(([other]) => other !== id)
    .flatMap(([other, inst]) =>
      Object.entries(packages.get(inst.package)?.ports.outputs ?? {}).flatMap(([name, out]) => {
        const carried = contracts.output(other, name) ?? out.schema;
        return joins(out, carried, inp) ? [{ from: `${other}.${name}`, to: `${id}.${port}`, exact: exact(carried, inp, port) }] : [];
      }),
    )
    .sort((a, b) => Number(b.exact) - Number(a.exact));
};

/** How a block that isn't in the app yet could take something from one that is. `to` is only the port's name. */
export const linksInto = (graph: Graph, packages: PackageIndex, near: string, m: Manifest): Link[] => {
  const contracts = effectiveContracts(graph, packages);
  return Object.entries(packages.get(graph.instances[near]?.package ?? "")?.ports.outputs ?? {}).flatMap(([name, out]) =>
    Object.entries(m.ports.inputs ?? {}).flatMap(([to, inp]) => {
      const carried = contracts.output(near, name) ?? out.schema;
      return joins(out, carried, inp) ? [{ from: `${near}.${name}`, to, exact: exact(carried, inp, to) }] : [];
    }),
  );
};

const portOf = (end: string) => end.slice(end.lastIndexOf(".") + 1);

/** The one link there can be no doubt about, if there is one. Two that would do equally well are a question for the person. */
export const obvious = (links: Link[]): Link | undefined => {
  const sure = links.filter((l) => l.exact && !ASIDE.has(portOf(l.from)) && !ASIDE.has(portOf(l.to)) && portOf(l.to) !== OUT_OF);
  if (sure.length < 2) return sure[0];
  const namesakes = sure.filter((l) => portOf(l.from) === portOf(l.to));
  return namesakes.length === 1 ? namesakes[0] : undefined;
};

export type Spot = { region: Region; before?: string; near?: string };

/**
 * Adds a block at a spot and connects it if there's one obvious way: first to the block beside it,
 * then to anything in the app. `choices` counts the connections left for the person to pick from.
 */
export const addOps = (graph: Graph, packages: PackageIndex, m: Manifest, at: Spot): { id: string; ops: PatchOp[]; link?: Link; choices: number } => {
  const id = freshId(graph, m.id.split(".").pop()!.replace(/-./g, (s) => s[1]!.toUpperCase()));
  const config = defaultConfig(m);
  const reaches = (from: string) => linksInto(graph, packages, from, m);
  // An action runs one thing. A button that already has a job isn't given another.
  const busy = new Set(graph.edges.map((e) => `${e.from.instance}.${e.from.port}`));
  const free = (l: Link) => !(busy.has(l.from) && m.ports.inputs![l.to]!.type === "action");
  const all = Object.keys(graph.instances).flatMap(reaches).filter(free);
  const beside = at.near ? reaches(at.near).filter(free) : [];
  const link = obvious(beside) ?? (beside.some((l) => l.exact) ? undefined : obvious(all));
  return {
    id,
    link,
    choices: link ? 0 : all.length,
    ops: [
      { op: "addInstance", id, package: packageRef(m), ...(config ? { config } : {}) },
      { op: "addPanel", instance: id, region: at.region, ...(at.before ? { before: at.before } : {}) },
      ...(link ? [{ op: "connect" as const, from: link.from, to: `${id}.${link.to}` }] : []),
    ],
  };
};

/** Moves a panel, keeping its title, size and the rest. Nothing if it's already there. */
export const placeOps = (graph: Graph, id: string, region: Region, before?: string): PatchOp[] => {
  const panels = graph.layout.panels;
  const { instance, region: was, when, ...rest } = panels.find((p) => p.instance === id)!;
  const here = panels.filter((p) => p.region === region);
  const next = here[here.findIndex((p) => p.instance === id) + 1]?.instance;
  if (before === id || (was === region && before === next)) return [];
  return [
    { op: "removePanel", instance },
    { op: "addPanel", instance, region, ...(before ? { before } : {}) },
    ...(Object.keys(rest).length || when ? [{ op: "setPanel" as const, instance, ...rest, ...(when ? { when: `${when.instance}.${when.port}` } : {}) }] : []),
  ];
};

/** The neighbour to go before when moving one place up or down its region, or null at the end of the road. */
export const stepIn = (graph: Graph, id: string, by: -1 | 1): { before?: string } | null => {
  const region = graph.layout.panels.find((p) => p.instance === id)!.region;
  const here = graph.layout.panels.filter((p) => p.region === region).map((p) => p.instance);
  const at = here.indexOf(id) + by;
  if (at < 0 || at >= here.length) return null;
  const before = by < 0 ? here[at] : here[at + 1];
  return before ? { before } : {};
};

/** A copy beside the original, fed by the same things. What it sends isn't copied: nothing should happen twice. */
export const copyOps = (graph: Graph, packages: PackageIndex, id: string): { id: string; ops: PatchOp[] } => {
  const inst = graph.instances[id]!;
  const copy = freshId(graph, id);
  const inputs = packages.get(inst.package)?.ports.inputs ?? {};
  const panels = graph.layout.panels;
  const panel = panels.find((p) => p.instance === id);
  const after = panel && panels.slice(panels.indexOf(panel) + 1).find((p) => p.region === panel.region)?.instance;
  const { instance: _i, region, when, ...rest } = panel ?? { instance: id, region: "main" as const };
  return {
    id: copy,
    ops: [
      { op: "addInstance", id: copy, package: inst.package, ...(inst.config ? { config: structuredClone(inst.config) } : {}) },
      ...(panel ? [
        { op: "addPanel" as const, instance: copy, region, ...(after ? { before: after } : {}) },
        { op: "setPanel" as const, instance: copy, ...rest, ...(when ? { when: `${when.instance}.${when.port}` } : {}) },
      ] : []),
      ...graph.edges
        .filter((e) => e.to.instance === id && FLOWS.has(inputs[e.to.port]?.type ?? "event"))
        .map((e) => ({ op: "connect" as const, from: `${e.from.instance}.${e.from.port}`, to: `${copy}.${e.to.port}` })),
    ],
  };
};

/**
 * Another block in the same place. A connection stays where the new block has a port of the same name
 * that fits, moves to its obvious port if there is one, and otherwise comes off. `lost` counts those.
 */
export const swapOps = (graph: Graph, packages: PackageIndex, id: string, m: Manifest): { ops: PatchOp[]; lost: number } => {
  const contracts = effectiveContracts(graph, packages);
  const config = defaultConfig(m);
  const ops: PatchOp[] = [{ op: "setPackage", id, package: packageRef(m) }, { op: "setConfig", id, config: config ?? {} }];
  const taken = new Set<string>();
  let lost = 0;
  for (const e of graph.edges) {
    if (e.from.instance === id) {
      const out = m.ports.outputs?.[e.from.port];
      const inp = packages.get(graph.instances[e.to.instance]?.package ?? "")?.ports.inputs?.[e.to.port];
      if (out && inp && joins(out, out.schema, inp)) continue;
    } else if (e.to.instance === id) {
      const from = packages.get(graph.instances[e.from.instance]?.package ?? "")?.ports.outputs?.[e.from.port];
      const carried = contracts.output(e.from.instance, e.from.port);
      const same = m.ports.inputs?.[e.to.port];
      if (from && carried && same && joins(from, carried, same)) {
        taken.add(e.to.port);
        continue;
      }
      const moved = obvious(linksInto(graph, packages, e.from.instance, m).filter((l) => l.from === `${e.from.instance}.${e.from.port}`));
      if (moved && !taken.has(moved.to)) {
        taken.add(moved.to);
        ops.push({ op: "disconnect", id: e.id }, { op: "connect", from: moved.from, to: `${id}.${moved.to}` });
        continue;
      }
    } else continue;
    ops.push({ op: "disconnect", id: e.id });
    lost++;
  }
  for (const p of graph.layout.panels) {
    const out = p.when?.instance === id ? m.ports.outputs?.[p.when.port] : undefined;
    if (p.when?.instance === id && out?.schema !== "matter.boolean@1") ops.push({ op: "setPanel", instance: p.instance, when: null });
  }
  return { ops, lost };
};
