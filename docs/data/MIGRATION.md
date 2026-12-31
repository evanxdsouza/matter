# Upgrading a Phase 8 database (v2 → v3)

Matter upgrades its database the first time a Phase 9 build opens it. There's nothing to run by hand.

## What happens

All of it runs in one transaction. If any step fails, the database stays at v2 and Matter shows the error. (`acceptance::a_broken_migration_leaves_the_store_at_v2`.)

1. Collections get `name` (set to the id), `created_at` and `updated_at` (from the oldest and newest record in each).
2. Pins written as `matter.source@1`, `matter.note@1`, `matter.task@1` are rewritten to the exact `@1.0.0`.
3. The three built-in schemas are registered from `apps/desktop/src/schemas/`.
4. Every record is checked against its collection's schema. Records that don't fit get a row in `record_issues` saying why. **Nothing is deleted or rewritten.** They stay readable and show as "to fix" in the Data Manager; saving a valid edit clears the flag.
5. `PRAGMA user_version` becomes 3.

A v1 database goes through the Phase 8 step first, then this one.

## What can get flagged

- A note whose `sourceId` or `assetId` is `""`. An empty link was allowed before; it isn't a valid record id.
- Anything that was written by hand outside Matter and never matched the old checks.

## v3 → v4 (Phase 9.1): scoped grants

Also automatic, also one transaction. For every app, each block grant it holds (`n:collection.read`) gets its scope (`@scope:n:collection.read=matter.notes@1.0.0>app/notes`), worked out from the app's current layout: the package version each block runs and the collection its setting reaches today. Nothing else changes, and no access is added: a block that is later pointed elsewhere or upgraded is asked about again. An app whose stored layout can't be read gets no scopes, so its blocks lose access until it's saved again (less access, never more). Records, collections and schemas are untouched.

After it, `PRAGMA user_version` is 4, and a backup from any earlier phase still restores: it's opened and taken through each step in turn.

## Checking it worked

Matter keeps the last seven daily backups. The one taken on the first Phase 9 launch is already v3, because the automatic backup runs after the database opens; the ones from earlier days are untouched v2 copies, and restoring one of them upgrades it again. To look yourself:

```bash
sqlite3 ~/Library/Application\ Support/dev.matter.desktop/matter.sqlite "PRAGMA user_version; PRAGMA integrity_check; SELECT count(*) FROM records; SELECT count(*) FROM record_issues;"
```

Expect `4`, `ok`, the same record count as before, and usually `0` issues.

## Restoring an old backup

A backup from Phase 8 (or earlier) restores normally: it's opened, upgraded the same way, then swapped in (`acceptance::an_old_backup_restores_and_upgrades`).

## Tested against

- A hand-built v2 store with sources, notes and tasks, including a note with an empty `sourceId`: same bytes for every record afterwards, pins exact, timestamps filled, that note flagged, history intact, running the migration again changes nothing (`acceptance::a_phase8_research_store_upgrades_without_losing_anything`).
- A copy of a real v1 database from this machine, opened with the debug build: it reached v3 with the built-ins seeded. That copy held no records, so it checks the schema steps, not the data path.

## Phase 10: graphs and block versions

No database change; `user_version` stays 4. Nothing about existing apps is rewritten.

- Apps that use `matter.sources@1.0.0`, `matter.notes@1.0.0` or `matter.tasks@1.0.0` keep them. Those contracts are unchanged, and their query outputs now actually emit records.
- New apps from the template start on 1.1.0, which adds a collection family (`matter.source@1`, `matter.note@1`, `matter.task@1`). Compose offers the upgrade on any older block; it keeps the block's id, settings, panel and links, and saving it goes through the normal approval, so the native prompt asks for the new package's scope.
- `records_query` returns the dataset envelope instead of `{ records, total }`; only the runtime calls it.
- `migration_apply` takes an optional `expectedFingerprint`; callers without it get the Phase 9.1 behaviour.
- Fixtures: `tests/fixtures/apps.json` (two apps from the generic library) and `packages/protocol/fixtures/grant-cases.json` (graph → host grant keys) run through both the TypeScript and Rust tests.
