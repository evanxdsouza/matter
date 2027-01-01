// Graph patch operations (blueprint section 20). Pure: never touches the input graph.
import type { Diagnostic, Graph, PanelSize, Region } from "@matter/protocol";

export type PatchOp =
  | { op: "addInstance"; id: string; package: string; config?: Record<string, unknown> }
  | { op: "removeInstance"; id: string }
  | { op: "setConfig"; id: string; config: Record<string, unknown> }
  // Phase 12: another version (or another package) in the same place, connections and panel kept.
  | { op: "setPackage"; id: string; package: string }
  | { op: "connect"; from: string; to: string; id?: string } // "instance.port"
  | { op: "disconnect"; id: string }
  | { op: "addPanel"; instance: string; region: Region; before?: string }
  | { op: "removePanel"; instance: string }
  // Phase 11: a panel's title, size, starting state and condition; null takes a setting away.
  | { op: "setPanel"; instance: string; title?: string | null; size?: PanelSize | null; collapsed?: boolean | null; when?: string | null }
  | { op: "setLayout"; sizes: NonNullable<Graph["layout"]["sizes"]> }
  // Sharing: `local` names another app's collection inside this one. The host asks the person
  // before any new target takes effect.
  | { op: "bind"; local: string; app: string; collection: string }
  | { op: "unbind"; local: string };

export const MAX_OPS = 50;

const endpoint = (ref: string) => {
  const dot = ref.indexOf(".");
  return dot > 0 ? { instance: ref.slice(0, dot), port: ref.slice(dot + 1) } : undefined;
};

export const applyPatch = (
  base: Graph,
  ops: readonly PatchOp[],
): { ok: true; graph: Graph } | { ok: false; diagnostics: Diagnostic[] } => {
  const fail = (message: string) => ({
    ok: false as const,
    diagnostics: [{ code: "INVALID_PATCH", severity: "error" as const, message }],
  });
  if (ops.length > MAX_OPS) return fail(`patch has ${ops.length} ops; limit is ${MAX_OPS}`);

  const g = structuredClone(base);
  for (const [i, op] of ops.entries()) {
    const at = `op ${i} (${op.op})`;
    switch (op.op) {
      case "addInstance":
        if (g.instances[op.id]) return fail(`${at}: instance ${op.id} already exists`);
        g.instances[op.id] = op.config ? { package: op.package, config: op.config } : { package: op.package };
        break;
      case "removeInstance":
        if (!g.instances[op.id]) return fail(`${at}: no instance ${op.id}`);
        // Records live in collections, not the graph, so removing an instance never deletes data.
        delete g.instances[op.id];
        g.edges = g.edges.filter((e) => e.from.instance !== op.id && e.to.instance !== op.id);
        g.layout.panels = g.layout.panels.filter((p) => p.instance !== op.id);
        for (const p of g.layout.panels) if (p.when?.instance === op.id) delete p.when;
        break;
      case "setConfig": {
        const inst = g.instances[op.id];
        if (!inst) return fail(`${at}: no instance ${op.id}`);
        inst.config = op.config;
        break;
      }
      case "setPackage": {
        const inst = g.instances[op.id];
        if (!inst) return fail(`${at}: no instance ${op.id}`);
        inst.package = op.package;
        break;
      }
      case "connect": {
        const from = endpoint(op.from);
        const to = endpoint(op.to);
        if (!from || !to) return fail(`${at}: endpoints must look like "instance.port"`);
        const id = op.id ?? `${op.from}->${op.to}`;
        if (g.edges.some((e) => e.id === id)) return fail(`${at}: edge ${id} already exists`);
        g.edges.push({ id, from, to });
        break;
      }
      case "disconnect": {
        const before = g.edges.length;
        g.edges = g.edges.filter((e) => e.id !== op.id);
        if (g.edges.length === before) return fail(`${at}: no edge ${op.id}`);
        break;
      }
      case "addPanel": {
        const spot = op.before === undefined ? -1 : g.layout.panels.findIndex((p) => p.instance === op.before);
        g.layout.panels.splice(spot < 0 ? g.layout.panels.length : spot, 0, { instance: op.instance, region: op.region });
        break;
      }
      case "setPanel": {
        const panel = g.layout.panels.find((p) => p.instance === op.instance);
        if (!panel) return fail(`${at}: ${op.instance} has no panel`);
        const { op: _op, instance: _instance, when, ...rest } = op;
        for (const [k, v] of Object.entries(rest)) {
          if (v === null) delete (panel as Record<string, unknown>)[k];
          else if (v !== undefined) (panel as Record<string, unknown>)[k] = v;
        }
        if (when === null) delete panel.when;
        else if (when !== undefined) {
          const at2 = endpoint(when);
          if (!at2) return fail(`${at}: when must look like "instance.port"`);
          panel.when = at2;
        }
        break;
      }
      case "setLayout":
        g.layout.sizes = { ...op.sizes };
        break;
      case "removePanel": {
        const before = g.layout.panels.length;
        g.layout.panels = g.layout.panels.filter((p) => p.instance !== op.instance);
        if (g.layout.panels.length === before) return fail(`${at}: ${op.instance} has no panel`);
        break;
      }
      case "bind":
        if (g.bindings?.[op.local]) return fail(`${at}: ${op.local} is already shared from somewhere; unbind it first`);
        g.bindings = { ...g.bindings, [op.local]: { app: op.app, collection: op.collection } };
        break;
      case "unbind": {
        if (!g.bindings?.[op.local]) return fail(`${at}: nothing is shared as ${op.local}`);
        const { [op.local]: _gone, ...rest } = g.bindings;
        if (Object.keys(rest).length) g.bindings = rest;
        else delete g.bindings;
        break;
      }
      default:
        return fail(`${at}: unknown op`);
    }
  }
  return { ok: true, graph: g };
};
