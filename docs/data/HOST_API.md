# Rust host commands for data

Tauri commands in `apps/desktop/src-tauri/src/lib.rs`. The renderer calls them through `apps/desktop/src/host.ts`. Errors are `{ code, message }`, with codes `NOT_FOUND`, `INVALID` (validation, bad query, refused delete), `VERSION_CONFLICT`, `REVISION_CONFLICT`, `GRANT_MISSING`, `GRANT_DENIED`, `ASSET_REJECTED`.

## Block-scoped (what blocks and packages use)

Each one checks that `instanceId` is in the app's graph and holds the capability **and its scope** (`@scope:instance:capability=package@version>owner/collection`, derived by the host from the graph and approved natively), resolves the collection through the app's own collections or an approved binding, and checks the block's `data.collections` family if its package declared one. Built-in packages (`packages::manifest` reads `library.json` and `kit.json`) are checked the same way as installed ones. A family mismatch is `INVALID` with what to point the block at instead.

| Command | Args | Capability |
|---|---|---|
| `records_list` | appId, instanceId, collectionId | `collection.read` |
| `records_query` | appId, instanceId, collectionId, query | `collection.read`; returns `{ collection: { owner, id, schema }, records, total }`, with `schema` the exact pin |
| `record_create` | appId, instanceId, collectionId, schema?, values | `collection.write` |
| `record_update` | appId, instanceId, collectionId, id, values, version | `collection.write` |
| `record_delete` | appId, instanceId, collectionId, id, version | `collection.write` |
| `asset_read` | appId, instanceId, assetId | `asset.read`, and the asset must be held by a record the app can reach |

`record_create` with no schema uses the collection's pin; a family (`matter.note@1`) is accepted if the pin is in it. A collection that doesn't exist yet is created on the first valid write, pinned to the newest version of that family. If the block's package declares a family for that setting, the first write uses it, and naming another one is refused. Every create fills schema defaults before validating; `record_create`, `record_update`, `data_create` and `data_update` refuse values pointing at files the app can't already open.

## Data Manager (person-driven, per app)

These skip instance grants (the person is acting, not a block) but still resolve collections per app, so one app's Data tab can't reach another app's data except through a binding.

| Command | Args | Returns |
|---|---|---|
| `schemas_list` | | `[{ ref, owner, digest, doc, usedBy }]` |
| `schema_register` | doc | the exact ref; owner is `user` |
| `schema_delete` | reference | refused if used, built in, or package-provided |
| `collections_list` | appId | owned and bound collections |
| `collection_create` | appId, id, name, schema (exact) | the collection |
| `collection_rename` | appId, id, name | |
| `collection_delete` | appId, id | `false` if the person said no; backs up first |
| `data_query` | appId, collectionId, query | `{ records, total }` |
| `data_create` | appId, collectionId, values | the record |
| `data_update` | appId, collectionId, id, values, version | the record; `VERSION_CONFLICT` if it changed |
| `data_delete` | appId, collectionId, id, version | |
| `migration_preview` | appId, collectionId, target | the preview |
| `migration_apply` | appId, collectionId, target, expectedFrom, expectedFingerprint? | the preview, or `null` if declined; backs up first; `VERSION_CONFLICT` if the fingerprint differs or anything changed after the dialog's preview |

## Sharing

There's no command for it. Bindings are part of the graph, changed with the `bind` and `unbind` patch ops through the normal preview → approve → `revision_commit` path. `revision_commit` adds the `@bind:` and `@scope:` grants the graph needs (ignoring any `@` grant the page sends) and asks natively for any that are new; each line says which block and package, which collection in which app, and whether it's read-only. It also refuses a graph that points a block at an existing collection outside its package's family. The assistant's `propose_change` schema doesn't include these ops.

## Updating records in Rust

`db::insert_record`, `update_record`, `delete_record` and `query_records` take an owner app and a collection name that `resolve_collection` already checked, and the first two also the acting app, whose file access is checked. Don't call them with ids from the renderer directly. `db::create_record` is the host's own write (PDF import): defaults and validation, but no file check.

## Change notices

After a write commits, the host emits the Tauri event `matter:changed` with `{ owner, collection }`: `record_create`, `record_update`, `record_delete`, `data_create`, `data_update`, `data_delete`, `collection_create`, `collection_delete`, `migration_apply` and `sources_import`. `backup_restore` and `app_delete` send `{ all: true }`. A failed write sends nothing. The payload never names a record. The desktop's session reloads every block whose collection resolves to that target (`apps/desktop/src/runtime.ts`).

## Migration fingerprints

`migration_preview` returns `fingerprint`: a digest of the owner, collection, from and to versions, and every record's `(id, version)` at preview time. `migration_apply` refuses with `VERSION_CONFLICT` if the fingerprint it's given doesn't match a fresh preview, so an approval covers exactly the collection and records the person saw. Editing one record without changing any count is enough to invalidate it.

## Package contracts

`package_install` refuses a key that's built into Matter (`VERSION_CONFLICT`). Saving a layout where two blocks need different families in the same collection is refused, even before that collection exists.
