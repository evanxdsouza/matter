# Rust host commands for data

Tauri commands in `apps/desktop/src-tauri/src/lib.rs`. The renderer calls them through `apps/desktop/src/host.ts`. Errors are `{ code, message }`, with codes `NOT_FOUND`, `INVALID` (validation, bad query, refused delete), `VERSION_CONFLICT`, `REVISION_CONFLICT`, `GRANT_MISSING`, `GRANT_DENIED`, `ASSET_REJECTED`.

## Block-scoped (what blocks and packages use)

Each one checks that `instanceId` is in the app's graph and holds the capability, resolves the collection through the app's own collections or an approved binding, and checks the block's `data.collections` family if its package declared one.

| Command | Args | Capability |
|---|---|---|
| `records_list` | appId, instanceId, collectionId | `collection.read` |
| `records_query` | appId, instanceId, collectionId, query | `collection.read` |
| `record_create` | appId, instanceId, collectionId, schema?, values | `collection.write` |
| `record_update` | appId, instanceId, collectionId, id, values, version | `collection.write` |
| `record_delete` | appId, instanceId, collectionId, id, version | `collection.write` |
| `asset_read` | appId, instanceId, assetId | `asset.read`, and the asset must be held by a record the app can reach |

`record_create` with no schema uses the collection's pin; a family (`matter.note@1`) is accepted if the pin is in it. A collection that doesn't exist yet is created on the first valid write, pinned to the newest version of that family.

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
| `migration_apply` | appId, collectionId, target, expectedFrom | the preview, or `null` if declined; backs up first |

## Sharing

There's no command for it. Bindings are part of the graph, changed with the `bind` and `unbind` patch ops through the normal preview → approve → `revision_commit` path. `revision_commit` adds the `@bind:` grants the graph needs and asks natively for any that are new. The assistant's `propose_change` schema doesn't include these ops.

## Updating records in Rust

`db::create_record`, `update_record`, `delete_record` and `query_records` take an owner app and a collection name that `resolve_collection` already checked. Don't call them with ids from the renderer directly.
