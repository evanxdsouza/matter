// The desktop's side of the execution session: trusted implementations for every built-in
// entry, and a HostAdapter that sends each read and write through the host's checks.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Dataset, Graph, RecordEnvelope, SchemaDefinition } from "@matter/protocol";
import { collectionSource, createSession, libraryImplementations, pooledSandbox, type BlockImplementation, type HostAdapter, type Query, type Session, type WorkerLike } from "@matter/runtime";
import { packages, type FileRef } from "./builtins";
import { extract } from "./documents";
import type { CollectionInfo, RegisteredSchema, StoredRecord } from "./host";

// Notes 1.2.0: the host returns only the selected source's notes, newest first, so the `notes`
// output means what the view shows.
const notesBySource = (): BlockImplementation => {
  const source = collectionSource("notes", (ctx) => {
    const s = ctx.input("source");
    const id = s.status === "ready" ? (s.value as { recordIds: string[] }).recordIds[0] : undefined;
    return { ...(id ? { filter: [{ field: "sourceId", op: "eq" as const, value: id }] } : {}), sort: [{ field: "createdAt", desc: true }], limit: 500 };
  });
  return { ...source, optional: ["source", "passage"], update: (ctx, changed) => void (changed.includes("source") && source.invalidate!(ctx)) };
};

// The reading kit's blocks: the session reads for them (their views show what it loaded) and
// keeps their declared outputs true; their views write through the host as the person acts.
const kit: [string, BlockImplementation][] = [
  ["builtin:sources", { ...collectionSource("records"), viewOutputs: ["selected", "file"] }],
  ["builtin:notes", collectionSource("notes")],
  ["builtin:notesBySource", notesBySource()],
  ["builtin:tasks", collectionSource("tasks")],
  ["builtin:pdfViewer", { viewOutputs: ["passage"] }],
  ["builtin:citations", {}],
  // A declarative table reads its collection in the session; a package declaring a `records` output gets it published.
  ["declarative:table", collectionSource("records")],
];

export const implementations: ReadonlyMap<string, BlockImplementation> = new Map([...libraryImplementations, ...kit]);

const envelope = (r: StoredRecord<Record<string, unknown>>): RecordEnvelope => ({ id: r.id, version: r.version, values: r.values });

// One pool for every open app: a worker is only ever given code and JSON, and keeps neither.
export const sandbox = pooledSandbox(() => {
  const worker = new Worker(new URL("./sandbox.worker.ts", import.meta.url), { type: "module" });
  const like: WorkerLike = { postMessage: (m) => worker.postMessage(m), terminate: () => worker.terminate(), onmessage: null, onerror: null };
  worker.onmessage = (e) => like.onmessage?.(e);
  worker.onerror = (e) => like.onerror?.(e);
  return like;
});

const outside = (appId: string): NonNullable<HostAdapter["call"]> => async ({ instance, package: pkg, operation, args }, signal) => {
  if (operation === "document.extract") {
    const file = args as FileRef; // the session checked it against matter.fileRef@1
    return extract(file, await invoke<ArrayBuffer>("asset_read", { appId, instanceId: instance, assetId: file.assetId }), signal);
  }
  const requestId = crypto.randomUUID();
  const cancel = () => void invoke("capability_cancel", { requestId }).catch(() => undefined); // it may have just finished
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await invoke("capability_request", { appId, instance, package: pkg, operation, args, requestId });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};

export const desktopHost = (appId: string, schemas: Map<string, SchemaDefinition>): HostAdapter => ({
  query: async (instanceId, collectionId, query?: Query) => {
    const ds = await invoke<Omit<Dataset, "records"> & { records: StoredRecord<Record<string, unknown>>[] }>("records_query", { appId, instanceId, collectionId, query: query ?? {} });
    return { ...ds, records: ds.records.map(envelope) };
  },
  create: async (instanceId, collectionId, values) => envelope(await invoke("record_create", { appId, instanceId, collectionId, schema: null, values })),
  update: async (instanceId, collectionId, id, values, version) => envelope(await invoke("record_update", { appId, instanceId, collectionId, id, values, version })),
  remove: (instanceId, collectionId, id, version) => invoke<void>("record_delete", { appId, instanceId, collectionId, id, version }),
  schema: (ref) => schemas.get(ref),
  call: outside(appId),
  sandbox,
});

const loadSchemas = async (into: Map<string, SchemaDefinition>) => {
  const all = await invoke<RegisteredSchema[]>("schemas_list");
  into.clear();
  for (const s of all) into.set(s.ref, s.doc);
};

type Change = { owner: string; collection: string } | { all: true };

/**
 * Which exact schema each collection name in `graph` is pinned to, filled in place so a session
 * holding the map sees a migration. Schema names only: no records.
 */
export const loadPins = async (graph: Graph, into: Map<string, string>) => {
  const lists = new Map<string, CollectionInfo[]>();
  const of = async (app: string) => {
    if (!lists.has(app)) lists.set(app, await invoke<CollectionInfo[]>("collections_list", { appId: app }).catch(() => []));
    return lists.get(app)!;
  };
  const next = new Map((await of(graph.appId)).map((c) => [c.id, c.schema]));
  for (const [local, b] of Object.entries(graph.bindings ?? {})) {
    const hit = (await of(b.app)).find((c) => c.id === b.collection);
    if (hit) next.set(local, hit.schema);
    else next.delete(local);
  }
  into.clear();
  for (const [k, v] of next) into.set(k, v);
};

/** Starts the live session for one revision and keeps it told about committed data changes. */
export const openSession = async (graph: Graph, mode: "live" | "preview" = "live"): Promise<{ session: Session; close: () => void }> => {
  const schemas = new Map<string, SchemaDefinition>();
  const pins = new Map<string, string>();
  await Promise.all([loadSchemas(schemas), loadPins(graph, pins)]);
  const session = createSession({ graph, packages, implementations, host: desktopHost(graph.appId, schemas), mode, context: { pins } });
  let closed = false;
  const stop = await listen<Change>("matter:changed", async (e) => {
    // A new collection may pin a schema registered a moment ago: refresh before blocks reload.
    await Promise.all([loadSchemas(schemas), loadPins(graph, pins)]).catch(() => undefined);
    if (!closed) session.invalidate(e.payload);
  });
  return {
    session,
    close: () => {
      closed = true;
      stop();
      session.dispose();
      // Files picked in an app are open only while it is. If the host is gone, so are they.
      if (mode === "live") void invoke("files_release", { appId: graph.appId }).catch(() => undefined);
    },
  };
};
