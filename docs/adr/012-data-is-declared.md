# ADR 012: Data models are declared, not coded

Status: accepted (Phase 9)

## Context

After Phase 8 the host still knew three kinds of record by name. `db::validate_values` was a `match` on `matter.source@1`, `matter.note@1` and `matter.task@1`, and anything else was refused. A new kind of data (an assignment, a contact, a habit) meant a Rust change and a release. Collections only came into existence when a block first wrote to them, and assets could be read by anyone who knew the id.

## Decision

**Invariant: Matter's core holds no application data model. Apps and packages declare theirs as data, and the host enforces them.**

- **Schemas are documents.** A `matter/schema/v1` document names an id, an exact version and a definition in a small JSON Schema subset: text, whole numbers, numbers, yes/no, date, date-time, choices, lists, nested objects, nullable fields, links to records and files, plus min/max, length, required and defaults. Anything outside the subset (`$ref`, `pattern`, `oneOf`, unknown formats) is refused rather than ignored. See [docs/data/SCHEMAS.md](../data/SCHEMAS.md).
- **One validator, written twice, checked against one fixture.** The renderer validates for quick feedback (`@matter/protocol` `validateRecord`) and the host validates for real (`schemas.rs`). `packages/protocol/fixtures/data-cases.json` runs through both, so the two can't drift without a test failing.
- **The registry is immutable.** `id@x.y.z` never changes once registered. Registering identical content again is a no-op; different content under the same version is `VERSION_CONFLICT`. Ownership is per id: `matter.*` belongs to Matter, `<pkg>.*` to that package, everything else to the person. A version in use can't be deleted.
- **Collections are explicit and pinned.** A collection has an id, a display name, an owning app, timestamps, and one exact schema version. It never floats to a newer version on its own. Moving it is a migration: preview first (what fits, what doesn't, what changes), then a native confirmation, a backup, and an all-or-nothing rewrite. The only transform is filling the target's defaults. Anything that needs a real transform means fixing records first.
- **Queries are data too.** Filters (eq, ne, lt, lte, gt, gte, contains, empty), up to three sorts, and pages of at most 500. The host turns them into parameterised SQL over field paths it has checked against the schema. No caller ever sends SQL.
- **Sharing needs approval every time it changes.** A binding gives the host-derived grant `@bind:<local>=<app>/<collection>`. Pointing a binding somewhere new is a new grant, so the person approves again. Removing a binding revokes access on the next call.
- **Files are reachable, not guessable.** An app may read an asset only if a record it can reach (its own, or through an approved binding) holds that asset in an `asset-ref` field. A random id is not a permission.
- **Packages may ship schemas but never code.** A manifest's `data` section can provide schemas in its own namespace, require schema families, and say which family each collection setting expects. Install is one transaction; schemas outlive uninstall and can be deleted once unused.

## Consequences

- The reading blocks' schemas moved from Rust to `apps/desktop/src/schemas/*.json`. The host only knows them as built-ins to seed.
- A Student Planner, a contacts list or a habit tracker needs a schema and nothing else (tests B, C, F in `src-tauri/src/acceptance.rs`).
- Whitespace-only titles are now accepted (`minLength` counts characters, not visible ones). An empty `sourceId` or `assetId` no longer passes, because it isn't a valid link. Existing records like that are flagged, not deleted.
- The editor in the Data Manager covers flat fields. Nested objects and lists of non-text are edited as JSON, checked by the same validator.
- No regex patterns and no email format: both are easy to get subtly wrong across two implementations, and neither was needed by any test case.

## Phase 9.1: holes closed after review

An outside review found four places where Phase 9's invariant held only if the renderer behaved. Each was reproduced before it was fixed; [PHASES.md](../../PHASES.md#what-phase-91-delivers) has the details.

- **Defaults belong to the host.** "Missing fields get their defaults when a record is created" was true only for the form. `insert_record` now fills them for every caller, then validates and checks file references on the result. Updates don't re-fill: a record is replaced as sent, so a person can clear an optional field.
- **Dependencies include requirements.** A version can't be deleted while it's the last one of a family an installed package requires, through `requires` or `collections`. No hosted resolution: the check is against what's installed here.
- **A grant names its resource.** `instance:capability` said who and what, not where. The host now derives `@scope:instance:capability=package@version>owner/collection` from the graph, the same way it derives `@bind:` grants, and `authorize` checks both. Config is a request, not proof: a graph whose block points somewhere nobody approved gets nothing. The legacy migration copies only what each layout reaches today.
- **A package's family is held everywhere**, not only once a collection exists: at commit, create, first write, migration, and on every scoped call.
- **References are ids, not relationships.** `asset-ref` is authorised (reachability, now also for defaults and migrations). `record-ref` is a format check only. Typed, target-aware relationships are future work; see [SCHEMAS.md](../data/SCHEMAS.md#references).
- **Generic export is generic.** Domain-shaped extras (the research Markdown) are separate modules the export lists, not branches inside it.

What this doesn't change: renderer code isn't isolated from the shell, so these checks bound what a block can do through the host, not what the page itself can ask for.
