# ADR 011: Matter is a platform; apps and templates are data on top of it

Status: accepted (Phase 8)

## Context

Phases 1–7 built Matter around one app. The research kit's graph and grants lived in the shell (`kit.ts`), boot created it on first launch, Compose copied new blocks' config from it, the registry carried defaults for it, and the assistant's system prompt described it. Records were keyed by collection name across the whole workspace, so a second app with a `notes` block would have read the first app's notes.

## Decision

**Invariant: Matter's core never depends on an app kit. Kits depend on Matter.**

| Layer | What it knows | Where |
|---|---|---|
| Protocol | Graphs, manifests, bindings, config defaults, digests | `packages/protocol` |
| Runtime | Patches, previews, commits, rollback, the bus | `packages/runtime` |
| Host | Apps, revisions, grants, app-owned collections, assets, backups | `apps/desktop/src-tauri` |
| Shell | App library, workspace, Compose, History, Catalogue, Assistant | `apps/desktop/src` |
| Built-in blocks | Sources, Reader, Notes, Tasks, Citations | `apps/desktop/src/builtins.ts`, `blocks/` |
| Templates | Starting graphs, as JSON | `apps/desktop/src/templates/` |

- **Apps are generic.** The library lists every app the host has and opens, creates, renames and deletes them. A blank app is a graph with no instances. Boot reopens the last app, or the only app, or shows the library. It never creates one.
- **Templates are data.** A template is a graph without an `appId`. Instantiating it gives it a fresh id and asks for exactly the grants its blocks declare. `main.tsx` is the composition root: it hands the template list to the shell, and nothing else imports a template. `tests/boundary.test.ts` fails if the shell, protocol or runtime imports a template or mentions the research app.
- **Defaults belong to packages.** A new block's config comes from `default` values in its own manifest's `configSchema` (`configDefaults`). What a package doesn't default, the person fills in (Compose shows the missing field before Save).
- **Collections belong to apps.** Storage keys are `(app, collection)`. The same name in two apps is two collections.
- **Sharing is explicit.** `graph.bindings` maps a name used inside one app to another app's collection: `{ "readingNotes": { "app": "app-1234", "collection": "notes" } }`. The host resolves it on every read and write, after the grant check. Bindings are one hop, must name another existing app, can't shadow a collection the app already owns, and block deleting the app they point at. The assistant can't propose binding changes (`bind`/`unbind` are not in its tool schema), so only a person can share data, from the Data tab. (Phase 9 added the ops and the grant; see ADR 012.)
- **The assistant is told nothing about any particular app.** It reads the graph and the installed blocks with `read_workspace`.

## Migration

The database goes from `user_version` 1 to 2 on open: `collections` and `records` gain an `app_id` and are rebuilt with it in their keys. v1 had exactly one app, so all v1 data goes to the oldest app. Restoring an old backup runs the same migration. Tested in `db::tests::v1_data_moves_to_the_app_that_existed`.

## Not done here

See "Phase 8 limitations" in `PHASES.md`. In short: record schemas are still the three the host knows, declarative blocks have one read-only view, there's no UI for creating bindings, and the assistant can rearrange blocks but not define new ones. **General-purpose app creation is not complete until those are solved.** Phase 9 solved the schemas and the binding UI ([ADR 012](012-data-is-declared.md)).
