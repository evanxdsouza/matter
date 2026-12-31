// The desktop's side of the execution session: trusted implementations for every built-in
// entry, and a HostAdapter that sends each read and write through the host's checks.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Dataset, Graph, RecordEnvelope, SchemaDefinition } from "@matter/protocol";
import { collectionSource, createSession, libraryImplementations, type BlockImplementation, type HostAdapter, type Query, type Session } from "@matter/runtime";
import { packages } from "./builtins";
import type { RegisteredSchema, StoredRecord } from "./host";

// The reading kit's blocks: their views do the reading and writing a person sees; the session
// keeps their declared outputs true, so anything connected to them gets real data.
const kit: [string, BlockImplementation][] = [
  ["builtin:sources", { ...collectionSource("records"), viewOutputs: ["selected", "file"] }],
  ["builtin:notes", collectionSource("notes")],
  ["builtin:tasks", collectionSource("tasks")],
  ["builtin:pdfViewer", { viewOutputs: ["passage"] }],
  ["builtin:citations", {}],
  // shortcut: declarative table views read through their own view, not the session; give them a query output once a manifest can declare one.
  ["declarative:table", {}],
];

export const implementations: ReadonlyMap<string, BlockImplementation> = new Map([...libraryImplementations, ...kit]);

const envelope = (r: StoredRecord<Record<string, unknown>>): RecordEnvelope => ({ id: r.id, version: r.version, values: r.values });

export const desktopHost = (appId: string, schemas: Map<string, SchemaDefinition>): HostAdapter => ({
  query: async (instanceId, collectionId, query?: Query) => {
    const ds = await invoke<Omit<Dataset, "records"> & { records: StoredRecord<Record<string, unknown>>[] }>("records_query", { appId, instanceId, collectionId, query: query ?? {} });
    return { ...ds, records: ds.records.map(envelope) };
  },
  create: async (instanceId, collectionId, values) => envelope(await invoke("record_create", { appId, instanceId, collectionId, schema: null, values })),
  update: async (instanceId, collectionId, id, values, version) => envelope(await invoke("record_update", { appId, instanceId, collectionId, id, values, version })),
  remove: (instanceId, collectionId, id, version) => invoke<void>("record_delete", { appId, instanceId, collectionId, id, version }),
  schema: (ref) => schemas.get(ref),
});

const loadSchemas = async (into: Map<string, SchemaDefinition>) => {
  const all = await invoke<RegisteredSchema[]>("schemas_list");
  into.clear();
  for (const s of all) into.set(s.ref, s.doc);
};

type Change = { owner: string; collection: string } | { all: true };

/** Starts the live session for one revision and keeps it told about committed data changes. */
export const openSession = async (graph: Graph): Promise<{ session: Session; close: () => void }> => {
  const schemas = new Map<string, SchemaDefinition>();
  await loadSchemas(schemas);
  const session = createSession({ graph, packages, implementations, host: desktopHost(graph.appId, schemas) });
  let closed = false;
  const stop = await listen<Change>("matter:changed", async (e) => {
    // A new collection may pin a schema registered a moment ago: refresh before blocks reload.
    await loadSchemas(schemas).catch(() => undefined);
    if (!closed) session.invalidate(e.payload);
  });
  return {
    session,
    close: () => {
      closed = true;
      stop();
      session.dispose();
    },
  };
};
