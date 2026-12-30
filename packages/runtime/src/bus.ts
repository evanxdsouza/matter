// In-memory port wiring for one active graph (blueprint sections 13 and 15).
// Value/query inputs replay their latest value to late subscribers; events don't.
// Best-effort and ephemeral: durable writes go through the host, never through here.
import type { Graph, PackageIndex } from "@matter/protocol";

export const MAX_CHAIN = 16;

type Listener = (value: unknown) => void;

export type Bus = {
  emit(instance: string, port: string, value: unknown): void;
  subscribe(instance: string, port: string, listener: Listener): () => void;
  latest(instance: string, port: string): unknown;
};

export const createBus = (graph: Graph, packages: PackageIndex): Bus => {
  const wires = new Map<string, string[]>(); // "from.port" -> ["to.port"]
  for (const e of graph.edges) {
    const from = `${e.from.instance}.${e.from.port}`;
    wires.set(from, [...(wires.get(from) ?? []), `${e.to.instance}.${e.to.port}`]);
  }
  const replays = (key: string) => {
    const [instance, port] = key.split(".") as [string, string];
    const pkg = graph.instances[instance]?.package;
    const kind = pkg ? packages.get(pkg)?.ports.inputs?.[port]?.type : undefined;
    return kind === "value" || kind === "query";
  };

  const latestByInput = new Map<string, unknown>();
  const listeners = new Map<string, Set<Listener>>();
  let depth = 0;

  return {
    emit(instance, port, value) {
      // A subscriber that emits re-enters here; a runaway chain is a wiring bug, so fail loudly.
      if (depth >= MAX_CHAIN) throw new Error(`event chain deeper than ${MAX_CHAIN} at ${instance}.${port}`);
      depth++;
      try {
        for (const target of wires.get(`${instance}.${port}`) ?? []) {
          if (replays(target)) latestByInput.set(target, value);
          for (const listener of [...(listeners.get(target) ?? [])]) listener(value);
        }
      } finally {
        depth--;
      }
    },
    subscribe(instance, port, listener) {
      const key = `${instance}.${port}`;
      const set = listeners.get(key) ?? new Set();
      set.add(listener);
      listeners.set(key, set);
      if (latestByInput.has(key)) listener(latestByInput.get(key));
      return () => void set.delete(listener);
    },
    latest: (instance, port) => latestByInput.get(`${instance}.${port}`),
  };
};
