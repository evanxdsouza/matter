// Typed wrappers over the host's commands. This file is the renderer's only door to data.
import type { Turn } from "./agent";
import type { InstalledPackage } from "./builtins";
import type { AppSummary } from "./apps";
import { Channel, invoke } from "@tauri-apps/api/core";
import { RevisionConflict, type Bundle, type EvolutionHost, type HostReport, type ModelReply, type Outcome, type Revision, type RevisionStore, type Step } from "@matter/runtime";
import type { SchemaDefinition } from "@matter/protocol";
import type { Draft } from "./studio/draft";

export type HostError = { code: string; message: string };

export const isHostError = (e: unknown): e is HostError =>
  typeof e === "object" && e !== null && "code" in e && "message" in e;

export const errorText = (e: unknown) => (isHostError(e) ? e.message : e instanceof Error ? e.message : String(e));

export type StoredRecord<T> = {
  id: string;
  collectionId: string;
  values: T;
  version: number;
  createdAt: string;
  updatedAt: string;
};

export type ImportReport<T> = { records: StoredRecord<T>[]; rejected: { name: string; reason: string }[] };
export type BackupReport = { path: string; records: number; assets: number };

export const revisionStore: RevisionStore = {
  head: async (appId) => (await invoke<Revision | null>("revision_head", { appId })) ?? undefined,
  get: async (id) => (await invoke<Revision | null>("revision_get", { id })) ?? undefined,
  grants: async (appId) => new Set(await invoke<string[]>("grants_list", { appId })),
  commit: async (revision, expectedHeadId, grants) => {
    try {
      await invoke("revision_commit", { revision, expectedHeadId, grants: [...grants] });
    } catch (e) {
      if (isHostError(e) && e.code === "REVISION_CONFLICT") throw new RevisionConflict(e.message);
      throw e;
    }
  },
};

type Starts = { name: string; schemas?: SchemaDefinition[]; collections?: { id: string; name: string; schema: string }[] };
/** A store whose first commit makes the app, its name, its kinds of data and its lists together, or nothing. */
export const newAppStore = ({ name, schemas = [], collections = [] }: Starts): RevisionStore => ({
  ...revisionStore,
  commit: async (revision, _head, grants) => void (await invoke("app_create", { new: { revision, grants: [...grants], name, schemas, collections } })),
});

export const appLibrary = {
  list: () => invoke<AppSummary[]>("apps_list"),
  rename: (appId: string, name: string) => invoke<void>("app_rename", { appId, name }),
  // false when the person cancels the native confirmation.
  remove: (appId: string) => invoke<boolean>("app_delete", { appId }),
};

export const createBackup = () => invoke<BackupReport>("backup_create");
export const revisionHistory = (appId: string) => invoke<Revision[]>("revision_history", { appId });
export type ExportReport = { path: string; records: number; assets: number };
export type ModelStatus = { connected: boolean; provider: "anthropic" | "compatible"; model: string; endpoint: string | null; models: string[] };
export const modelHost = {
  status: () => invoke<ModelStatus>("model_status"),
  // A new address is confirmed natively. An empty key keeps the one already given for that address.
  connect: (ask: { provider: ModelStatus["provider"]; model?: string; endpoint?: string; key?: string }) => invoke<ModelStatus>("model_connect", { ask }),
  forget: () => invoke<void>("model_forget"),
};
export const assistant = {
  /** `onText` hears the words as they come; the reply is what counts. */
  step: (messages: Turn[], onText: (text: string) => void) => {
    const channel = new Channel<string>();
    channel.onmessage = onText;
    return invoke<ModelReply>("assistant_step", { messages, onText: channel });
  },
};
/** Runs a host call that `signal` can stop. */
export const cancelling = async <T>(signal: AbortSignal, call: (requestId: string) => Promise<T>): Promise<T> => {
  const requestId = crypto.randomUUID();
  const cancel = () => void invoke("capability_cancel", { requestId }).catch(() => undefined); // it may have just finished
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await call(requestId);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
};
export type PastEvolution = {
  id: string; beforeId: string; afterId: string; undoes: string | null; undone: boolean; createdAt: string;
  request: string; summary: string; route: string; installs: string[]; access: string[]; drops: string[]; tests: Outcome[]; lists: string[]; schemas: string[];
};
const step: Step = (messages, { signal, onText }) =>
  cancelling(signal, (requestId) => {
    const channel = new Channel<string>();
    channel.onmessage = onText;
    return invoke<ModelReply>("evolution_step", { messages, requestId, onText: channel });
  });
export const evolutionHost: EvolutionHost & { step: Step; history: (appId: string) => Promise<PastEvolution[]> } = {
  step,
  check: (change) => invoke<HostReport>("evolution_check", { change }),
  apply: (change, seal) => invoke<Revision>("evolution_apply", { change, seal }),
  history: (appId) => invoke<PastEvolution[]>("evolution_history", { appId }),
};
export const packageHost = {
  list: () => invoke<InstalledPackage[]>("packages_list"),
  install: (manifest: unknown, digest: string) => invoke<InstalledPackage>("package_install", { manifest, digest }),
  /** What's in a package file the person picks, to look over first. null when they cancel. */
  pickFile: () => invoke<unknown>("package_pick_file"),
  installBundle: (bundle: Bundle, source: "file" | "made") => invoke<InstalledPackage[]>("bundle_install", { bundle, source }),
  // false when the person cancels the save dialog.
  export: (bundle: Bundle, name: string) => invoke<boolean>("bundle_export", { bundle, name }),
  uninstall: (key: string) => invoke<void>("package_uninstall", { key }),
};
export const draftHost = {
  list: async () => (await invoke<{ id: string; doc: Draft; updatedAt: string }[]>("drafts_list")).map((d) => ({ ...d.doc, id: d.id })),
  save: (draft: Draft) => invoke<void>("draft_save", { id: draft.id, doc: draft }),
  remove: (id: string) => invoke<void>("draft_delete", { id }),
};
export type BackupInfo = { name: string; createdAt: number; automatic: boolean; records: number | null };
export const recovery = {
  health: () => invoke<{ ok: boolean; problems: string[] }>("health_check"),
  backups: () => invoke<BackupInfo[]>("backups_list"),
  // null when the person cancels the native confirmation; otherwise the safety backup's name.
  restore: (name: string) => invoke<string | null>("backup_restore", { name }),
};
// null when the user cancels the folder picker.
export const exportWorkspace = (appId: string) => invoke<ExportReport | null>("workspace_export", { appId });

// Every data call carries the calling instance; the host checks its grant and collection binding.
export const scopedHost = (appId: string, instanceId: string) => ({
  list: <T>(collectionId: string) => invoke<StoredRecord<T>[]>("records_list", { appId, instanceId, collectionId }),
  create: <T>(collectionId: string, schema: string, values: T) =>
    invoke<StoredRecord<T>>("record_create", { appId, instanceId, collectionId, schema, values }),
  update: <T>(collectionId: string, record: Pick<StoredRecord<T>, "id" | "version">, values: T) =>
    invoke<StoredRecord<T>>("record_update", { appId, instanceId, collectionId, id: record.id, values, version: record.version }),
  remove: (collectionId: string, record: Pick<StoredRecord<unknown>, "id" | "version">) =>
    invoke<void>("record_delete", { appId, instanceId, collectionId, id: record.id, version: record.version }),
  importSources: <T>(collectionId: string) => invoke<ImportReport<T>>("sources_import", { appId, instanceId, collectionId }),
  readAsset: (assetId: string) => invoke<ArrayBuffer>("asset_read", { appId, instanceId, assetId }),
});

export type ScopedHost = ReturnType<typeof scopedHost>;

// ---------- data: schemas, collections and records, for the Data Manager ----------

export type RegisteredSchema = { ref: string; owner: string; digest: string; doc: SchemaDefinition; usedBy: string[] };
export type CollectionInfo = {
  id: string;
  name: string;
  schema: string;
  records: number;
  flagged: number;
  createdAt: string;
  updatedAt: string;
  boundTo: { app: string; collection: string } | null;
};
export type DataRecord = StoredRecord<Record<string, unknown>> & { problems?: string };
export type Filter = { field: string; op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte" | "contains" | "empty"; value: unknown };
export type Query = { filter?: Filter[]; sort?: { field: string; desc?: boolean }[]; search?: { fields: string[]; term: string }; limit?: number; offset?: number };
export type MigrationPreview = {
  from: string;
  to: string;
  /** Names the exact collection and record versions this preview saw; applying sends it back. */
  fingerprint: string;
  compatible: number;
  incompatible: { id: string; problems: string }[];
  changes: string[];
  canProceed: boolean;
};

export const schemaHost = {
  list: () => invoke<RegisteredSchema[]>("schemas_list"),
  register: (doc: SchemaDefinition) => invoke<string>("schema_register", { doc }),
  remove: (reference: string) => invoke<void>("schema_delete", { reference }),
};

// The person acting on one app's data: the host still keeps it inside that app and its approved bindings.
export const dataHost = (appId: string) => ({
  collections: () => invoke<CollectionInfo[]>("collections_list", { appId }),
  createCollection: (id: string, name: string, schema: string) => invoke<CollectionInfo>("collection_create", { appId, id, name, schema }),
  renameCollection: (id: string, name: string) => invoke<void>("collection_rename", { appId, id, name }),
  // false when the person cancels the native confirmation.
  deleteCollection: (id: string) => invoke<boolean>("collection_delete", { appId, id }),
  query: (collectionId: string, query: Query) => invoke<{ records: DataRecord[]; total: number }>("data_query", { appId, collectionId, query }),
  create: (collectionId: string, values: Record<string, unknown>) => invoke<DataRecord>("data_create", { appId, collectionId, values }),
  update: (collectionId: string, record: DataRecord, values: Record<string, unknown>) =>
    invoke<DataRecord>("data_update", { appId, collectionId, id: record.id, values, version: record.version }),
  remove: (collectionId: string, record: DataRecord) => invoke<void>("data_delete", { appId, collectionId, id: record.id, version: record.version }),
  previewMigration: (collectionId: string, target: string) => invoke<MigrationPreview>("migration_preview", { appId, collectionId, target }),
  // null when the person cancels the native confirmation.
  migrate: (collectionId: string, preview: MigrationPreview) =>
    invoke<MigrationPreview | null>("migration_apply", { appId, collectionId, target: preview.to, expectedFrom: preview.from, expectedFingerprint: preview.fingerprint }),
});
