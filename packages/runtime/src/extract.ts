// Turning blocks that are already in an app into a component: what crosses the edge of the
// selection becomes its public interface, and the selection is replaced by one instance of it.
import { type ComponentGraph, type Edge, type Endpoint, type Graph, type Manifest, type PackageIndex, type Port, type UiNode } from "@matter/protocol";
import type { PatchOp } from "./patch.js";

export type Opening = { name: string; port: Port; inside: Endpoint[]; outside: Endpoint[] };
export type Setting = { name: string; instance: string; key: string; value: unknown; schema: unknown; /** Worth exposing: it names something of this app's. */ suggested: boolean };
export type Extraction = { instances: string[]; inputs: Opening[]; outputs: Opening[]; settings: Setting[]; conditions: { instance: string; output: string }[]; problems: string[] };
export type Naming = { id: string; version: string; title: string; description?: string; inputs?: Record<string, string>; outputs?: Record<string, string>; /** Settings to expose: found name → public name. */ settings?: Record<string, string> };

const at = (e: Endpoint) => `${e.instance}.${e.port}`;

/** What a component made of `selection` would look like. Nothing changes. */
export const findComponent = (graph: Graph, packages: PackageIndex, selection: readonly string[]): Extraction => {
  const chosen = new Set(selection);
  const problems: string[] = [];
  const names = { inputs: new Set<string>(), outputs: new Set<string>(), settings: new Set<string>() };
  const pick = (kind: keyof typeof names, want: string, fallback: string) => {
    let name = names[kind].has(want) ? fallback : want;
    for (let i = 2; names[kind].has(name); i++) name = `${fallback}${i}`;
    names[kind].add(name);
    return name;
  };
  const joined = (instance: string, port: string) => `${instance.replace(/[^a-zA-Z0-9]/g, "_")}_${port}`;
  const portOf = (e: Endpoint, dir: "inputs" | "outputs") => packages.get(graph.instances[e.instance]?.package ?? "")?.ports[dir]?.[e.port];
  if (!chosen.size) problems.push("Pick at least one block.");
  for (const id of chosen) {
    if (!graph.instances[id]) problems.push(`There's no block ${id}.`);
    else if (!packages.has(graph.instances[id]!.package)) problems.push(`${graph.instances[id]!.package} isn't installed, so ${id} can't go in a component.`);
  }

  const inputs: Opening[] = [];
  const outputs: Opening[] = [];
  const bySource = new Map<string, Opening>();
  const byInner = new Map<string, Opening>();
  for (const e of graph.edges) {
    const [src, dst] = [chosen.has(e.from.instance), chosen.has(e.to.instance)];
    if (src === dst) continue;
    const port = src ? portOf(e.from, "outputs") : portOf(e.to, "inputs");
    if (!port) continue; // its package is missing, and that's already said
    if (dst) {
      // One thing outside feeding two blocks inside is one input, not two.
      const key = `${at(e.from)}>${port.type}:${port.schema}`;
      const same = bySource.get(key);
      if (same && port.type !== "action") {
        same.inside.push(e.to);
        continue;
      }
      // An inner action several callers share is still one door.
      const shared = inputs.find((o) => o.inside.some((i) => at(i) === at(e.to)));
      if (shared && (port.type === "action" || port.type === "event") && shared.inside.length === 1) {
        shared.outside.push(e.from);
        continue;
      }
      const o: Opening = { name: pick("inputs", e.to.port, joined(e.to.instance, e.to.port)), port: { type: port.type, schema: port.schema }, inside: [e.to], outside: [e.from] };
      bySource.set(key, o);
      inputs.push(o);
    } else {
      const same = byInner.get(at(e.from));
      if (same) {
        same.outside.push(e.to);
        continue;
      }
      const o: Opening = { name: pick("outputs", e.from.port, joined(e.from.instance, e.from.port)), port: { type: port.type, schema: port.schema }, inside: [e.from], outside: [e.to] };
      byInner.set(at(e.from), o);
      outputs.push(o);
    }
  }

  // Panels outside that appear because of something inside need that something published.
  const conditions: Extraction["conditions"] = [];
  for (const p of graph.layout.panels) {
    if (!p.when) continue;
    const [panelIn, whenIn] = [chosen.has(p.instance), chosen.has(p.when.instance)];
    if (panelIn && !whenIn) problems.push(`${p.instance} shows only while ${at(p.when)} says yes; pick ${p.when.instance} too.`);
    if (panelIn || !whenIn) continue;
    let o = byInner.get(at(p.when));
    if (!o) {
      o = { name: pick("outputs", p.when.port, joined(p.when.instance, p.when.port)), port: { type: "value", schema: "matter.boolean@1" }, inside: [p.when], outside: [] };
      byInner.set(at(p.when), o);
      outputs.push(o);
    }
    conditions.push({ instance: p.instance, output: o.name });
  }

  const settings = [...chosen].flatMap((instance) => {
    const inst = graph.instances[instance];
    const props = (packages.get(inst?.package ?? "")?.configSchema?.properties ?? {}) as Record<string, unknown>;
    return Object.entries(inst?.config ?? {}).map(([key, value]): Setting => ({
      name: pick("settings", key, joined(instance, key)), instance, key, value, schema: props[key] ?? {}, suggested: key === "collectionId",
    }));
  });
  return { instances: [...chosen], inputs, outputs, settings, conditions, problems };
};

/** The component itself, unsaved. Validate it like any other before it goes anywhere. */
export const buildComponent = (graph: Graph, packages: PackageIndex, x: Extraction, naming: Naming): Manifest => {
  const chosen = new Set(x.instances);
  const instances: ComponentGraph["instances"] = Object.fromEntries(x.instances.map((id) => [id, structuredClone(graph.instances[id]!)]));
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const s of x.settings) {
    const name = naming.settings?.[s.name];
    if (!name) continue;
    instances[s.instance]!.config![s.key] = { $config: name };
    // A list belongs to the app it came from, so the next app has to name its own.
    if (s.key === "collectionId") (properties[name] = s.schema), required.push(name);
    else properties[name] = { ...(s.schema as object), default: s.value };
  }
  const label = (dir: "inputs" | "outputs", o: Opening) => naming[dir]?.[o.name] ?? o.name;
  const edges: Edge[] = graph.edges.filter((e) => chosen.has(e.from.instance) && chosen.has(e.to.instance)).map((e) => structuredClone(e));
  const views = graph.layout.panels.filter((p) => chosen.has(p.instance)).map((p): UiNode => {
    const block: UiNode = { type: "block", block: p.instance };
    return p.when ? { type: "when", from: `block:${at(p.when)}`, child: block } : block;
  });
  const capabilities = [...new Set(x.instances.flatMap((id) => packages.get(graph.instances[id]!.package)?.capabilities ?? []))].sort();
  return {
    apiVersion: "matter/v2", kind: "component", runtime: 1,
    id: naming.id, version: naming.version, title: naming.title, ...(naming.description ? { description: naming.description } : {}),
    ports: {
      inputs: Object.fromEntries(x.inputs.map((o) => [label("inputs", o), o.port])),
      outputs: Object.fromEntries(x.outputs.map((o) => [label("outputs", o), o.port])),
    },
    configSchema: { type: "object", additionalProperties: false, properties, ...(required.length ? { required } : {}) },
    ...(capabilities.length ? { capabilities } : {}),
    dependencies: Object.fromEntries(x.instances.map((id) => graph.instances[id]!.package.split("@") as [string, string]).sort(([a], [b]) => a.localeCompare(b))),
    entry: {
      type: "composite",
      graph: {
        instances, edges,
        expose: {
          inputs: Object.fromEntries(x.inputs.map((o) => [label("inputs", o), o.inside])),
          outputs: Object.fromEntries(x.outputs.map((o) => [label("outputs", o), o.inside[0]!])),
        },
      },
    },
    ...(views.length ? { ui: views.length === 1 ? views[0]! : { type: "column" as const, children: views } } : {}),
  };
};

/** The change that swaps the selection for one instance of `component`, everything outside still connected. */
export const replaceWith = (graph: Graph, x: Extraction, component: Manifest, naming: Naming, instance: string): PatchOp[] => {
  const ops: PatchOp[] = [];
  const mine = graph.layout.panels.find((p) => x.instances.includes(p.instance));
  const config = Object.fromEntries(x.settings.flatMap((s) => (naming.settings?.[s.name] ? [[naming.settings[s.name]!, s.value]] : [])));
  ops.push({ op: "addInstance", id: instance, package: `${component.id}@${component.version}`, config });
  if (mine) ops.push({ op: "addPanel", instance, region: mine.region, before: mine.instance }, { op: "setPanel", instance, title: component.title });
  for (const c of x.conditions) ops.push({ op: "setPanel", instance: c.instance, when: `${instance}.${naming.outputs?.[c.output] ?? c.output}` });
  for (const id of x.instances) ops.push({ op: "removeInstance", id });
  for (const o of x.inputs) for (const from of o.outside) ops.push({ op: "connect", from: at(from), to: `${instance}.${naming.inputs?.[o.name] ?? o.name}` });
  for (const o of x.outputs) for (const to of o.outside) ops.push({ op: "connect", from: `${instance}.${naming.outputs?.[o.name] ?? o.name}`, to: at(to) });
  return ops;
};
