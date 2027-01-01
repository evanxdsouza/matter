// The Mac side of the app, played by this page: the same commands, kept in memory and thrown
// away with the demo. The app above it is the real one and can't tell the difference.
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { digest, applyDefaults, packageRef, schemaRef, validateRecord, type SchemaDefinition } from "@matter/protocol";
import { MemoryRevisionStore, RevisionConflict, runQuery, type Bundle, type HostChange, type Query, type Revision } from "@matter/runtime";
import type { Reply } from "../../../apps/desktop/src/agent";
import type { AppSummary } from "../../../apps/desktop/src/apps";
import type { InstalledPackage } from "../../../apps/desktop/src/builtins";
import type { BackupInfo, CollectionInfo, DataRecord, ModelStatus } from "../../../apps/desktop/src/host";
import note from "../../../apps/desktop/src/schemas/matter.note.json";
import source from "../../../apps/desktop/src/schemas/matter.source.json";
import task from "../../../apps/desktop/src/schemas/matter.task.json";
import paperUrl from "./night-bus.pdf?url";

type Collection = { info: CollectionInfo; rows: { record: DataRecord; created: number; updated: number }[] };
// What the app sends with each command; every command reads only its own.
type Args = {
  appId: string; id: string; name: string; collectionId: string; schema: string; version: number;
  values: Record<string, unknown>; query: Query; doc: SchemaDefinition; bundle: Bundle; change: HostChange;
  revision: Revision; expectedHeadId: string | null; grants: string[];
  new: { revision: Revision; grants: string[]; name: string; schemas: SchemaDefinition[]; collections: { id: string; name: string; schema: string }[] };
};

const refuse = (code: string, message: string) => ({ code, message });
const DAY = 86_400_000;

const createWorld = () => {
  const revisions = new MemoryRevisionStore();
  const apps = new Map<string, string>(); // id to name
  const schemas = new Map([note, source, task].map((s) => [schemaRef(s as unknown as SchemaDefinition), s as unknown as SchemaDefinition]));
  const collections = new Map<string, Collection>(); // "app/collection"
  let ticks = 0;
  const installed = new Map<string, InstalledPackage>();
  /** What the model answers with, one per step. The demo writes these; no model is called. */
  const replies: Reply[] = [];

  const grab = ({ appId, collectionId }: Args) => {
    const c = collections.get(`${appId}/${collectionId}`);
    if (!c) throw refuse("COLLECTION_UNINITIALIZED", `${collectionId} has no records yet`);
    return c;
  };
  const fit = (c: Collection, values: Record<string, unknown>) => {
    const schema = schemas.get(c.info.schema)!;
    const full = applyDefaults(schema, values);
    const [problem] = validateRecord(schema, full);
    if (problem) throw refuse("INVALID", `${problem.path} ${problem.message}`);
    return full;
  };
  const changed = (c: Collection, a: Args) => {
    c.info = { ...c.info, records: c.rows.length, updatedAt: new Date().toISOString() };
    void emit("matter:changed", { owner: a.appId, collection: a.collectionId });
  };
  const rowFor = (c: Collection, a: Args) => {
    const row = c.rows.find((r) => r.record.id === a.id);
    if (!row) throw refuse("NOT_FOUND", `no record ${a.id}`);
    if (row.record.version !== a.version) throw refuse("VERSION_CONFLICT", "this record changed since you opened it");
    return row;
  };

  const create = (a: Args) => {
    const c = grab(a);
    const now = new Date().toISOString();
    const at = ++ticks;
    const record: DataRecord = { id: `r${at}`, collectionId: a.collectionId, values: fit(c, a.values), version: 1, createdAt: now, updatedAt: now };
    c.rows.push({ record, created: at, updated: at });
    changed(c, a);
    return record;
  };
  const update = (a: Args) => {
    const c = grab(a);
    const row = rowFor(c, a);
    row.record = { ...row.record, values: fit(c, a.values), version: a.version + 1, updatedAt: new Date().toISOString() };
    row.updated = ++ticks;
    changed(c, a);
    return row.record;
  };
  const remove = (a: Args) => {
    const c = grab(a);
    const row = rowFor(c, a);
    c.rows = c.rows.filter((r) => r !== row);
    changed(c, a);
  };
  const query = (a: Args) => {
    const c = grab(a);
    const page = runQuery(c.rows, a.query, schemas.get(c.info.schema)!);
    const whole = page.records.map((r) => c.rows.find((x) => x.record.id === r.id)!.record);
    return { collection: { owner: a.appId, id: a.collectionId, schema: c.info.schema }, ...page, records: whole, ...(a.query.offset ? { offset: a.query.offset } : {}) };
  };
  const everything = () => [...collections.values()].reduce((n, c) => n + c.rows.length, 0);

  const collect = (a: Pick<Args, "appId" | "id" | "name" | "schema">) => {
    const now = new Date().toISOString();
    const info: CollectionInfo = { id: a.id, name: a.name, schema: a.schema, records: 0, flagged: 0, createdAt: now, updatedAt: now, boundTo: null };
    collections.set(`${a.appId}/${a.id}`, { info, rows: [] });
    return info;
  };

  const install = (added: Bundle["packages"]) => {
    for (const { digest, manifest } of added) {
      const key = packageRef(manifest);
      installed.set(key, { key, digest, manifest, source: "made", installedAt: new Date().toISOString() });
    }
  };
  // The app has checked the change by now. The real host checks it all again; this one only saves it.
  const evolve = async ({ change: c }: Args): Promise<Revision> => {
    install(c.packages);
    const next: Revision = { id: crypto.randomUUID(), appId: c.appId, parentId: c.baseId, graph: c.graph, digest: await digest(c.graph), author: "user", reason: c.summary, createdAt: new Date().toISOString() };
    await revisions.commit(next, c.baseId, await revisions.grants(c.appId)); // the demo's change asks for nothing new
    return next;
  };

  const commands: Record<string, (a: Args) => unknown> = {
    health_check: () => ({ ok: true, problems: [] }),
    packages_list: () => [...installed.values()],
    bundle_install: ({ bundle }) => install(bundle.packages),
    apps_list: () =>
      Promise.all(
        [...apps].sort(([, a], [, b]) => a.localeCompare(b)).map(async ([id, name]): Promise<AppSummary> => {
          const head = (await revisions.head(id))!;
          return { id, name, headRevisionId: head.id, revision: head.graph.revision, updatedAt: head.createdAt };
        }),
      ),
    app_rename: (a) => void apps.set(a.appId, a.name),
    revision_head: async (a) => (await revisions.head(a.appId)) ?? null,
    revision_get: async (a) => (await revisions.get(a.id)) ?? null,
    revision_history: (a) => revisions.history(a.appId),
    revision_commit: async (a) => {
      await revisions.commit(a.revision, a.expectedHeadId, new Set(a.grants)).catch((e: unknown) => {
        throw e instanceof RevisionConflict ? refuse(e.code, e.message) : e;
      });
      if (!apps.has(a.revision.appId)) apps.set(a.revision.appId, a.revision.appId);
    },
    grants_list: async (a) => [...(await revisions.grants(a.appId))],
    schemas_list: () => [...schemas].map(([ref, doc]) => ({ ref, owner: ref.startsWith("matter.") ? "system" : "user", digest: "", doc, usedBy: [] })),
    schema_register: (a) => {
      schemas.set(schemaRef(a.doc), a.doc);
      return schemaRef(a.doc);
    },
    collections_list: (a) => [...collections].filter(([key]) => key.startsWith(`${a.appId}/`)).map(([, c]) => c.info),
    collection_create: collect,
    app_create: async ({ new: { revision, grants, name, schemas: docs, collections: lists } }) => {
      await revisions.commit(revision, null, new Set(grants));
      apps.set(revision.appId, name);
      for (const doc of docs) schemas.set(schemaRef(doc), doc);
      for (const c of lists) collect({ ...c, appId: revision.appId });
    },
    files_release: () => undefined,
    records_query: query,
    data_query: query,
    record_create: create,
    data_create: create,
    record_update: update,
    data_update: update,
    record_delete: remove,
    data_delete: remove,
    asset_read: async () => (await fetch(paperUrl)).arrayBuffer(),
    backups_list: (): BackupInfo[] =>
      Array.from({ length: 7 }, (_, i) => ({ name: String(i), createdAt: Math.floor((Date.now() - (i + 1) * DAY) / 1000), automatic: true, records: everything() - Math.ceil(i / 2) })),
    backup_create: () => ({ path: "", records: everything(), assets: 0 }),
    workspace_export: () => ({ path: "~/Documents/Matter export", records: everything(), assets: 0 }),
    model_status: (): ModelStatus => ({ connected: true, provider: "anthropic", model: "claude-opus-5-6", endpoint: null, models: [] }),
    evolution_step: async () => {
      await new Promise((done) => setTimeout(done, 900)); // or the steps go by too fast to read
      return replies.shift() ?? { content: [], stop_reason: "end_turn" };
    },
    evolution_check: ({ change }) => ({ seal: "demo", access: [], drops: [], installs: change.packages.map((p) => packageRef(p.manifest)), alsoUsed: [] }),
    evolution_apply: evolve,
    evolution_history: () => [],
    capability_cancel: () => undefined,
  };

  return {
    replies,
    answer: (cmd: string, args: unknown) => {
      const command = commands[cmd];
      if (!command) throw refuse("NOT_IN_DEMO", `the demo has no ${cmd}`);
      return command(args as Args);
    },
  };
};

let world = createWorld();
mockIPC((cmd, args) => world.answer(cmd, args), { shouldMockEvents: true });

/** An empty Mac for the next demo. */
export const freshWorld = () => (world = createWorld());
