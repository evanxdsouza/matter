// Typed wrappers over the host's commands. This file is the renderer's only door to data.
import type { Reply, Turn } from "./agent";
import type { InstalledPackage } from "./builtins";
import type { AppSummary } from "./apps";
import { invoke } from "@tauri-apps/api/core";
import { RevisionConflict, type Revision, type RevisionStore } from "@matter/runtime";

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

export const appLibrary = {
  list: () => invoke<AppSummary[]>("apps_list"),
  rename: (appId: string, name: string) => invoke<void>("app_rename", { appId, name }),
  // false when the person cancels the native confirmation.
  remove: (appId: string) => invoke<boolean>("app_delete", { appId }),
};

export const createBackup = () => invoke<BackupReport>("backup_create");
export const revisionHistory = (appId: string) => invoke<Revision[]>("revision_history", { appId });
export type ExportReport = { path: string; records: number; assets: number };
export const assistant = {
  status: () => invoke<boolean>("assistant_status"),
  connect: (key: string) => invoke<void>("assistant_connect", { key }),
  forget: () => invoke<void>("assistant_forget"),
  step: (messages: Turn[]) => invoke<Reply>("assistant_step", { messages }),
};
export const packageHost = {
  list: () => invoke<InstalledPackage[]>("packages_list"),
  install: (manifest: unknown, digest: string) => invoke<InstalledPackage>("package_install", { manifest, digest }),
  // null when the user cancels the picker.
  installFile: () => invoke<InstalledPackage | null>("package_install_file"),
  uninstall: (key: string) => invoke<void>("package_uninstall", { key }),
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
  update: <T>(collectionId: string, record: StoredRecord<T>, values: T) =>
    invoke<StoredRecord<T>>("record_update", { appId, instanceId, collectionId, id: record.id, values, version: record.version }),
  remove: (collectionId: string, record: StoredRecord<unknown>) =>
    invoke<void>("record_delete", { appId, instanceId, collectionId, id: record.id, version: record.version }),
  importSources: <T>(collectionId: string) => invoke<ImportReport<T>>("sources_import", { appId, instanceId, collectionId }),
  readAsset: (assetId: string) => invoke<ArrayBuffer>("asset_read", { appId, instanceId, assetId }),
});

export type ScopedHost = ReturnType<typeof scopedHost>;
