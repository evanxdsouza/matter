// A component being made: its manifest as it stands, plus what the person is trying it with.
// Everything here is pure; the screen saves the draft after each change, and only "Save version"
// turns one into a package.
import { configRef, expandGraph, packageRef, validateGraph, type ComponentTest, type Endpoint, type Graph, type Manifest, type PackageIndex, type Region, type UiNode } from "@matter/protocol";
import { describeGrant, hostGrants } from "@matter/runtime";
import { versionsOf } from "../draft";

export type Sample = { config: Record<string, unknown>; inputs: Record<string, unknown>; host: NonNullable<ComponentTest["host"]> };
export type Draft = { id: string; manifest: Manifest; sample: Sample };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether the workshop can open what was stored. An unfinished component can, whatever else is wrong with it. */
export const isDraft = (doc: unknown): doc is Omit<Draft, "id"> => {
  if (!isObject(doc) || !isObject(doc.manifest) || !isObject(doc.sample)) return false;
  const { manifest: m, sample: s } = doc;
  const { entry } = m;
  const inside = isObject(entry) && (entry.type === "sandboxed" ? typeof entry.source === "string"
    : entry.type === "composite" && isObject(entry.graph) && isObject(entry.graph.instances) && Array.isArray(entry.graph.edges));
  return inside && [m.id, m.version, m.title].every((v) => typeof v === "string") && isObject(m.ports) && isObject(s.config) && isObject(s.inputs) && Array.isArray(s.host);
};

/** The id the draft's inner graph goes by while Compose has it open. No app has it. */
export const INSIDE = "component-draft";

export const slug = (title: string) => title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[-0-9]+|-+$/g, "").slice(0, 60) || "component";

const draft = (manifest: Manifest, sample: Partial<Sample> = {}): Draft => ({ id: crypto.randomUUID(), manifest, sample: { config: {}, inputs: {}, host: [], ...sample } });
const base = (title: string) => ({ apiVersion: "matter/v2" as const, kind: "component" as const, runtime: 1, id: `my.${slug(title)}`, version: "1.0.0", title });

export const newComposite = (title: string): Draft =>
  draft({
    ...base(title), ports: { inputs: {}, outputs: {} }, configSchema: { type: "object", additionalProperties: false, properties: {} }, dependencies: {},
    entry: { type: "composite", graph: { instances: {}, edges: [], expose: { inputs: {}, outputs: {} } } },
  });

const SOURCE = `// Gets the inputs and settings, gives back the outputs. It can't reach files, the web or your data.
function run({ inputs, config }) {
  const text = inputs.text ?? "";
  return { outputs: { text: text.toUpperCase() } };
}
`;
export const newCode = (title: string): Draft =>
  draft(
    {
      ...base(title),
      ports: { inputs: { text: { type: "value", schema: "matter.text@1" } }, outputs: { text: { type: "value", schema: "matter.text@1" } } },
      configSchema: { type: "object", additionalProperties: false, properties: {} },
      entry: { type: "sandboxed", language: "javascript", source: SOURCE },
    },
    { inputs: { text: "hello" } },
  );

/** The next free version of a package: a published one never changes. */
export const nextVersion = (id: string, packages: PackageIndex) => {
  const [last] = versionsOf(id, packages);
  if (!last) return "1.0.0";
  const [major, minor] = last.split(".");
  return `${major}.${Number(minor) + 1}.0`;
};

/** Opens an installed component for changing: as its own next version, or as a new component. */
export const draftFrom = (m: Manifest, packages: PackageIndex, copyAs?: string): Draft => {
  const id = copyAs ? `my.${slug(copyAs)}` : m.id;
  return draft({ ...structuredClone(m), id, title: copyAs ?? m.title, version: nextVersion(id, packages) }, { inputs: structuredClone(m.tests?.[0]?.inputs ?? {}), config: structuredClone(m.tests?.[0]?.config ?? {}), host: structuredClone(m.tests?.[0]?.host ?? []) });
};

type Composite = Extract<Manifest["entry"], { type: "composite" }>;
export const insideOf = (m: Manifest) => (m.entry.type === "composite" ? m.entry.graph : undefined);
const withInside = (m: Manifest, graph: Composite["graph"]): Manifest => ({ ...m, entry: { type: "composite", graph } });

const settingsOf = (d: Draft) => {
  const props = (d.manifest.configSchema?.properties ?? {}) as Record<string, { default?: unknown }>;
  return Object.fromEntries(Object.entries(props).map(([k, p]) => [k, d.sample.config[k] ?? p.default]));
};

// A view that's only a stack of blocks is the one Compose's "Place in" can describe.
const shownBlocks = (ui: UiNode | undefined): string[] | undefined => {
  if (!ui) return [];
  if (ui.type === "block") return [ui.block];
  if (ui.type === "column" && ui.children.every((c) => c.type === "block")) return ui.children.map((c) => (c as Extract<UiNode, { type: "block" }>).block);
  return undefined;
};

/** The inside as a graph Compose can edit. Settings the component passes on show their value for now. */
export const openInside = (d: Draft): Graph => {
  const g = insideOf(d.manifest)!;
  const now = settingsOf(d);
  const instances = Object.fromEntries(
    Object.entries(g.instances).map(([id, inst]) => {
      if (!inst.config) return [id, inst];
      const config = Object.entries(inst.config).flatMap(([k, v]) => { const ref = configRef(v); return ref === undefined ? [[k, v]] : now[ref] === undefined ? [] : [[k, now[ref]]]; });
      return [id, { ...inst, config: Object.fromEntries(config) as Record<string, unknown> }];
    }),
  );
  const panels = (shownBlocks(d.manifest.ui) ?? Object.keys(instances)).filter((id) => instances[id]).map((instance) => ({ instance, region: "main" as Region }));
  return { schemaVersion: 1, appId: INSIDE, revision: 1, instances, edges: structuredClone(g.edges), layout: { panels } };
};

/** What the blocks inside can reach, as the component must declare it. */
const reach = (graph: Pick<Graph, "instances">, packages: PackageIndex) => [...new Set(Object.values(graph.instances).flatMap((i) => packages.get(i.package)?.capabilities ?? []))].sort();

/** Takes the inside back from Compose: settings it passes on stay passed on unless they were changed there. */
export const closeInside = (d: Draft, graph: Graph, packages: PackageIndex): Draft => {
  const before = insideOf(d.manifest)!;
  const was = openInside(d);
  const now = settingsOf(d);
  const instances = Object.fromEntries(
    Object.entries(graph.instances).map(([id, inst]) => {
      const config = { ...inst.config };
      if (before.instances[id]?.package.split("@")[0] === inst.package.split("@")[0]) {
        for (const [k, v] of Object.entries(before.instances[id]!.config ?? {})) {
          const ref = configRef(v);
          if (ref !== undefined && JSON.stringify(config[k]) === JSON.stringify(now[ref])) config[k] = v;
        }
      }
      return [id, { package: inst.package, ...(inst.config || Object.keys(config).length ? { config } : {}) }];
    }),
  );
  const has = (e: Endpoint) => e.instance in instances;
  const inputs = Object.fromEntries(Object.entries(before.expose.inputs ?? {}).map(([n, ends]) => [n, ends.filter(has)] as const).filter(([, ends]) => ends.length));
  const outputs = Object.fromEntries(Object.entries(before.expose.outputs ?? {}).filter(([, e]) => has(e)));
  const kept = <T,>(ports: Record<string, T> | undefined, still: object) => Object.fromEntries(Object.entries(ports ?? {}).filter(([n]) => n in still));
  const capabilities = reach(graph, packages);
  const { ui, capabilities: _old, ...rest } = d.manifest;
  const order = graph.layout.panels.map((p): UiNode => ({ type: "block", block: p.instance }));
  const plain = shownBlocks(ui) !== undefined;
  const same = JSON.stringify(graph.layout.panels.map((p) => p.instance)) === JSON.stringify(was.layout.panels.map((p) => p.instance));
  const view = !plain || same ? ui : order.length > 1 ? { type: "column" as const, children: order } : order[0];
  return {
    ...d,
    manifest: {
      ...withInside(rest, { instances, edges: graph.edges, expose: { inputs, outputs } }),
      ports: { inputs: kept(rest.ports.inputs, inputs), outputs: kept(rest.ports.outputs, outputs) },
      dependencies: Object.fromEntries([...new Set(Object.values(instances).map((i) => i.package))].sort().map((ref) => ref.split("@") as [string, string])),
      ...(capabilities.length ? { capabilities } : {}),
      ...(view ? { ui: view } : {}),
    },
  };
};

export type Door = { dir: "inputs" | "outputs"; end: Endpoint; port: { type: string; schema: string }; /** Its public name, when it has one. */ name?: string };

/** Every port inside that could be part of the public interface. An input something inside already feeds isn't offered. */
export const doors = (m: Manifest, packages: PackageIndex): Door[] => {
  const g = insideOf(m);
  if (!g) return [];
  const same = (a: Endpoint, b: Endpoint) => a.instance === b.instance && a.port === b.port;
  return Object.entries(g.instances).flatMap(([instance, inst]) => {
    const ports = packages.get(inst.package)?.ports;
    const door = (dir: Door["dir"]) => ([port, p]: [string, { type: string; schema: string }]): Door => {
      const end = { instance, port };
      const name = dir === "inputs" ? Object.entries(g.expose.inputs ?? {}).find(([, ends]) => ends.some((e) => same(e, end)))?.[0] : Object.entries(g.expose.outputs ?? {}).find(([, e]) => same(e, end))?.[0];
      return { dir, end, port: { type: p.type, schema: p.schema }, name };
    };
    const fed = (d: Door) => !d.name && (d.port.type === "value" || d.port.type === "query") && g.edges.some((e) => same(e.to, d.end));
    return [...Object.entries(ports?.inputs ?? {}).map(door("inputs")).filter((d) => !fed(d)), ...Object.entries(ports?.outputs ?? {}).map(door("outputs"))];
  });
};

/** Gives a door a public name, or closes it. Two inputs may share a name: both get what arrives. */
export const setDoor = (m: Manifest, door: Door, name: string | null): Manifest => {
  const g = insideOf(m)!;
  const mine = (e: Endpoint) => e.instance === door.end.instance && e.port === door.end.port;
  const inputs = { ...g.expose.inputs };
  const outputs = { ...g.expose.outputs };
  const ports = { inputs: { ...m.ports.inputs }, outputs: { ...m.ports.outputs } };
  if (door.name && door.dir === "inputs") {
    const left = (inputs[door.name] ?? []).filter((e) => !mine(e));
    if (left.length) inputs[door.name] = left;
    else delete inputs[door.name], delete ports.inputs[door.name];
  } else if (door.name) delete outputs[door.name], delete ports.outputs[door.name];
  if (name && door.dir === "inputs") {
    inputs[name] = [...(inputs[name] ?? []), door.end];
    ports.inputs[name] ??= door.port as NonNullable<Manifest["ports"]["inputs"]>[string];
  } else if (name) {
    if (outputs[name]) return m; // an output comes from one place
    outputs[name] = door.end;
    ports.outputs[name] = door.port as NonNullable<Manifest["ports"]["outputs"]>[string];
  }
  return { ...withInside(m, { ...g, expose: { inputs, outputs } }), ports };
};

export type Knob = { instance: string; key: string; value: unknown; /** The public setting it takes its value from. */ name?: string; schema: Record<string, unknown> };

/** Every setting inside, and which of them apps can change. */
export const knobs = (m: Manifest, packages: PackageIndex): Knob[] =>
  Object.entries(insideOf(m)?.instances ?? {}).flatMap(([instance, inst]) => {
    const props = (packages.get(inst.package)?.configSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
    return Object.keys({ ...props, ...inst.config }).map((key): Knob => ({ instance, key, value: inst.config?.[key] ?? props[key]?.default, name: configRef(inst.config?.[key]), schema: props[key] ?? {} }));
  });

/** Lets apps change an inner setting, or fixes it at its value again. */
export const setKnob = (m: Manifest, k: Knob, name: string | null): Manifest => {
  const g = insideOf(m)!;
  const { properties: old, required, ...schema } = (m.configSchema ?? { type: "object", additionalProperties: false }) as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  const properties = { ...old };
  const config = { ...g.instances[k.instance]!.config };
  const fixed = k.name ? properties[k.name]?.default : k.value;
  if (name) config[k.key] = { $config: name };
  else if (fixed === undefined) delete config[k.key];
  else config[k.key] = fixed;
  const instances = { ...g.instances, [k.instance]: { ...g.instances[k.instance]!, config } };
  const used = (n: string) => Object.values(instances).some((i) => Object.values(i.config ?? {}).some((v) => configRef(v) === n));
  // A list belongs to one app, so the next app names its own; anything else starts as it is here.
  if (name) properties[name] ??= { ...k.schema, ...(k.key === "collectionId" || fixed === undefined ? {} : { default: fixed }) };
  if (k.name && !used(k.name)) delete properties[k.name];
  const must = [...new Set([...(required ?? []), ...(name && k.key === "collectionId" ? [name] : [])])].filter((n) => n in properties);
  return { ...withInside(m, { ...g, instances }), configSchema: { type: "object", ...schema, properties, ...(must.length ? { required: must } : {}) } };
};

/** What the person is trying right now, kept as a test with the results on screen as the expected ones. */
export const testFrom = (name: string, d: Draft, outputs: Record<string, unknown>): ComponentTest => ({
  name,
  ...(Object.keys(d.sample.config).length ? { config: d.sample.config } : {}),
  ...(Object.keys(d.sample.inputs).length ? { inputs: d.sample.inputs } : {}),
  ...(d.sample.host.length ? { host: d.sample.host } : {}),
  expect: { outputs },
});

/** An app that is this component and nothing else, to start from. */
export const appAround = (m: Manifest, appId: string, config: Record<string, unknown>): Graph => ({
  schemaVersion: 1, appId, revision: 1,
  instances: { main: { package: packageRef(m), config } }, edges: [], layout: { panels: [{ instance: "main", region: "main", title: m.title }] },
});

/** What an app using this component will be asked to allow, in the native dialog's words. */
export const accessLines = (m: Manifest, packages: PackageIndex): string[] => {
  const index = new Map([...packages, [packageRef(m), m]]);
  const graph = appAround(m, INSIDE, {});
  const grants = validateGraph(graph, index).required.map((r) => `${r.instance}:${r.capability}`);
  return [...new Set(hostGrants(expandGraph(graph, index).graph, grants).flatMap((g) => describeGrant(INSIDE, g)?.replace(/^main\//, "") ?? []))];
};
