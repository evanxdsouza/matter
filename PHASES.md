# Matter build phases

Follows section 33 of the blueprint. Each phase ends when its tests pass and the next phase can build on its interface.

| # | Phase | Status | Exit check |
|---|-------|--------|------------|
| 0 | Design: ADRs, contracts, fixture | **done** | `docs/adr/README.md`, `tests/fixtures/research.ts` |
| 1 | Runtime: typed graph, patches, revisions, port bus | **done** | `npm test` |
| 2 | Desktop: Tauri shell, SQLite, research kit | **done** | Import a PDF, write a linked note, restart, and the note is still there |
| 3 | Composition: React Flow editor, layout, undo, export | **done** | An incompatible edge is flagged before save; export and re-import round-trip |
| 4 | AI changes: agent tools, proposals, preview | **done** | The agent has no commit tool; a declined proposal changes nothing |
| 5 | Catalogue: local packages, read-only registry | **done** | Install pins a version; a digest mismatch is rejected |
| 6 | Pilot: recovery, usability and privacy tests | **built; pilot sessions not run** | Force-quit mid-update keeps the last committed graph |
| 7 | Beta: packaging, docs, vetted publishing | **built; unsigned** | `npm run tauri build` gives a `.dmg` that opens and renders |
| 8 | Platform generalisation: app library, templates, app-owned data | **done; general app creation not yet** | Boot into a blank app without the research kit; two apps keep separate graphs and data |
| 9 | Dynamic data model: schema registry, explicit collections, generic records, Data Manager | **done; real Tauri window not driven** | A Student Planner needs only a schema; a Phase 8 research store upgrades with every record intact |
| 9.1 | Data hardening: host defaults, schema dependencies, scoped grants, families everywhere | **done; real Tauri window still not driven** | `cargo test` H–M in `src/hardening.rs`; each check, switched off, fails one of them |
| 10 | Functional runtime: execution sessions, one contract registry, generic block library | **done; native smoke steps 1–6 and the planner flow passed, 7–11 not run** | `tests/acceptance.test.ts` and `src-tauri/src/phase10.rs`: a planner and a CRM from the same blocks; `packages/runtime/test/headless.test.ts` with no React or Tauri |
| 11 | Interactive applications and runtime hardening | **built; native steps 12–16 passed, 17–19 not run** | `tests/interactive.test.ts` and `src-tauri/src/phase11.rs`: an assignment manager, a 3000-record money organizer, a CRM and an evolution, from the generic library only |
| 12 | Blocks, clay and general-purpose components | **built; partly seen in the real window** | `tests/phase12.test.ts` and `src-tauri/src/phase12.rs`: three apps with no list, and a component carried into an unrelated app; [NATIVE.md](docs/phase12/NATIVE.md) |

## What Phase 1 delivers

- `@matter/protocol`: manifest and graph JSON Schemas, plus `validateGraph`, which follows steps 1–5, 7 and 8 of section 12. It checks the document's shape and size, pinned packages, config against each block's `configSchema`, port kind, schema name and major version, fan-in, and reactive cycles. Step 6 (grants) is handled by the runtime, and step 8 (digest) is `digest()` over canonical JSON.
- `@matter/runtime`: `applyPatch` (pure patch ops), `previewProposal`, `commitProposal` and `rollback`, built on a compare-and-set `RevisionStore`.
  - An approval is bound to the proposal's digest; editing the proposal afterwards gives `APPROVAL_MISMATCH`.
  - A proposal built on an old revision gets `REVISION_CONFLICT`, and nothing is changed.
  - Every capability a new block needs must be in `requestedGrants` (`GRANT_MISSING`), and the proposal can't ask for anything unneeded (`GRANT_EXCESS`).
  - Rollback adds a new revision rather than rewriting history, and it drops grants held by blocks that are no longer in the graph.

## Pushed to Phase 2, on purpose

- **SQLite persistence.** It belongs in the Tauri host (section 08: the renderer never gets a DB handle). `MemoryRevisionStore` sets the interface that the SQLite store will implement.
- **Collections and records** (CRUD with optimistic versions), plus resource-scoped grants such as `sources-db:read`. For now a grant is `instance:capability`.
- **Instance lifecycle and the event broker** (section 13). These need real blocks to mount, so they arrive with the research kit.

## What Phase 2 delivers

Run it with `cd apps/desktop && npm run tauri dev`. Data lives in `~/Library/Application Support/dev.matter.desktop/`.

- **Rust host** (`apps/desktop/src-tauri/src`) owns every write. The renderer gets 12 narrow commands and no filesystem or SQL access.
  - `db.rs`: one SQLite file and one writer, holding the section-14 tables. Revision commits are compare-and-set, and the host refuses commits authored by `agent`. Records use optimistic versions and are checked against the curated schemas (`matter.source@1`, `note@1`, `task@1`); unknown schemas are refused.
  - `authorize` runs on every data call. It checks that the calling instance is in the head graph, holds `instance:capability`, and that the collection matches the one its config is bound to.
  - New grants are approved in a **native** dialog, which the renderer can't draw over or click.
  - `assets.rs`: the host opens the file picker itself. Imports are checked for PDF magic bytes and a 200 MB cap enforced while copying, hashed with SHA-256, written to a temp file and renamed into place. The same file twice is de-duplicated, and the user's original is never touched.
  - Backups are `VACUUM INTO` snapshots plus an asset-hash manifest. Each one is re-opened and every blob re-hashed before it counts as done.
- **Research kit** (`apps/desktop/src`): Sources, Reader (pdf.js with a selectable text layer), Notes and Tasks, wired through the port bus. Picking a source opens it in the Reader. Selecting text quotes it into a note linked to the source and page. A crashing block falls back to a card and its data is untouched.
- **Tests:** 16 Rust tests (CAS, denied access, schema checks, import refusals, path escape, backup restore and tamper detection) and 28 TS tests.

## Not covered yet

- The renderer is trusted. Every v1 block is first-party code in one webview, so host checks are defence in depth, not isolation. Real isolation arrives with third-party code (L3, gated).
- No automated end-to-end test of the window yet. Playwright against Tauri is listed for the Phase 6 hardening pass.
- Restoring a backup is tested (open the copy, check counts and hashes), but there's no "restore" button yet.
- PDFs whose fonts aren't embedded may render with fallback fonts, because pdf.js's standard font data isn't bundled.

## What Phase 3 delivers

- **Compose** (`apps/desktop/src/Compose.tsx`): React Flow canvas of the blocks and their ports.
  - Drag output → input to connect; select a link or block and press Delete to remove it.
  - Add blocks from the palette; place each in left, main, right, bottom or hidden; change its collection.
  - An incompatible link turns red and dashed with the reason listed, and Save stays off until it's fixed.
- **One save path.** Edits are patch ops on top of the head (`draft.ts`), saved as a proposal through `previewProposal` → `commitProposal`. A new block's grants go through the host's native Allow dialog, and only that block's grants are asked for. Phase 4's agent will produce the same ops.
- **Undo.** ⌘Z or Undo drops the last unsaved op. **History** lists saved revisions (the host walks parent links) and Restore writes a new revision with the old graph, re-asking for any removed block's grants.
- **Export** writes `Matter export <time>/` into a folder you pick: `workspace.json` (graph, collections, records, asset list), the PDFs, and a readable `notes.md`. It never overwrites, and stages in `.partial` so a failure leaves nothing half-written. Grants and local paths aren't exported.
- Several blocks can share a region and stack; empty regions take no space.
- **Tests:** 18 Rust and 40 TS tests.

### Phase 3 gaps

- Node positions on the canvas aren't saved; it re-lays out by data flow each time.
- No import of an export yet. The format is versioned (`"format": 1`) so import can be added later.
- Compose was checked in a browser with a stubbed host; the native Allow dialog for a new block's grants wasn't clicked through in the real window.

## What Phase 4 delivers

- **Assistant panel** (rail → Assistant). Ask for a layout change in plain words; the assistant reads the workspace and proposes a change, shown as a review card with each step in plain words, any new access it needs, and Approve / Decline.
- **The agent can't save.** It has two tools, `read_workspace` and `propose_change`, and the host fixes that list (`src-tauri/src/assistant.rs`); the renderer sends only the conversation. Approve runs the same `commitProposal` as Compose, recorded as author `user` with an `assistant:` reason. Decline drops the proposal and the store is untouched (tested).
- **Untrusted model output is checked.** `propose_change` input is validated against `packages/runtime/src/propose.schema.json`, the same file the host sends as the tool schema. Bad ops or an incompatible link go back to the model as an error so it can fix them; nothing is shown or saved.
- **Privacy.** The assistant sees the graph and the block catalogue, never sources, notes or tasks.
- **Model and key.** Claude Opus 5.6 at medium effort, with server-side refusal fallbacks on. The key is taken from the environment or an `ant auth login` profile, else pasted once into the panel and kept in the macOS Keychain. It never reaches the webview. Opus 5.6 requires 30-day data retention on the Anthropic account.
- **Tests:** 20 Rust (including "exactly two tools") and 47 TS (approve, decline, bad proposals, fallback trimming, step limit).

### Phase 4 gaps

- The conversation lives in memory and is gone on restart. Long chats aren't compacted; each turn resends the full history.
- One pending proposal at a time; a newer one replaces the older card.

## What Phase 5 delivers

- **Catalogue** (rail → Catalogue): the built-in blocks, the bundled registry (`apps/desktop/src/registry.json`) with **Citations** (APA/MLA/Chicago, copy all) and **Source Table** (declarative), and **Install from file…**.
- **Pinned and verified.** Install sends the manifest and its digest; the host recomputes SHA-256 over canonical JSON and refuses a mismatch. Once `id@version` is installed its bytes can't change; a different manifest under the same version is a `VERSION_CONFLICT`. Graph instances already name `id@version`, so a workspace keeps the exact version it was built with.
- **No package code (ADR 004).** The host refuses any entry other than `builtin` or `declarative`. Declarative entries pick one of the app's own views (`table:field,…`), so a package from a file is data, not code.
- **Uninstall** is refused while the current workspace uses the package. Installing grants nothing: adding the block in Compose asks for its access as usual.
- Package file format and a sample: `docs/packages/`.
- **Tests:** 26 Rust (the TS-generated registry digests verify in Rust, tampering, pinning, script entries refused, in-use uninstall, the sample file) and 50 TS.

### Phase 5 gaps (deliberate)

- **No hosted registry.** The registry is a file shipped with the app. A remote one needs hosting and signing keys, and isn't useful until there are publishers; the install path already takes `manifest + digest`, so a fetched index can reuse it.
- Updating a block to a newer version is manual: install the new version, then swap the block in Compose.
- One declarative view (`table`). More views are app releases, not packages.

## What Phase 6 delivers

- **Force-quit safety, tested.** `recovery::tests::force_quit_mid_commit_keeps_the_last_committed_graph` re-runs the test binary as a child that commits as fast as it can, SIGKILLs it five times mid-write, and checks each time that the store passes its integrity check and the head is the last full commit.
- **Startup health check.** SQLite's `quick_check`, then every app's head must match its digest and its history must reach revision 1. If not, Matter opens a repair screen instead of the workspace.
- **Daily automatic backups.** Taken in the background at launch when the newest backup is a day old. The last seven automatic ones are kept; manual ones are never pruned.
- **Restore you can undo.** History → Backups. The host asks with a native dialog, refuses a backup that fails its own health check or whose PDFs are missing, and saves the current store first (as a raw copy if the store is too damaged to back up normally).
- **Privacy.** Tests fail if the window's CSP lets the page reach any network or the window gains plugin permissions. `docs/PRIVACY.md` lists what's stored where and what the assistant sends (the layout, never record contents).
- **Pilot script.** `docs/PILOT.md`: nine tasks, a recovery drill, five questions, and a pass bar.
- **Tests:** 34 Rust, 50 TS.

### Phase 6 gaps

- **The pilot itself hasn't run.** That needs five people; the bar is in `docs/PILOT.md`.
- **Backups sit on the same disk.** Fine for a broken store or a bad change, useless if the disk dies. Time Machine covers that; pointing backups at another folder is a small change if pilots ask.
- **PDFs are never deleted**, so restoring an old backup always finds its files, and the assets folder only grows.

## What Phase 7 delivers

- **An installable app.** `npm run tauri build` writes `Matter_0.1.0_aarch64.dmg` (about 8 MB). Opened and checked: the workspace and Compose render in the release build.
- **A bug only a real build could find.** The packaged app opened to a blank window: Ajv compiles schemas with `new Function`, and the app's CSP forbids eval. The dev server doesn't apply the CSP, so seven phases of testing never saw it. Validation now uses `@cfworker/json-schema`, which doesn't generate code, and the CSP stays strict (this page renders untrusted PDFs). `npm run build` now fails if eval shows up in the bundle, and `public/boot-guard.js` shows any startup error instead of a blank window.
- **Vetted publishing.** `npm run pack-package -- manifest.json` validates a manifest the way Matter will, pins its digest, and writes an installable file or (with `--registry`) a catalogue entry. Catalogue additions land by pull request, with a review checklist in `docs/packages/README.md`.
- **Docs.** `README.md` covers install, everyday use, where data lives, recovery, and building from source.

### Phase 7 gaps

- **Not signed or notarized.** That needs an Apple Developer ID (paid, tied to a person). Until then testers click Open Anyway once, as the README says. Signing is two environment variables for `tauri build` once there's an ID.
- **No auto-update.** Tauri's updater needs a signing key and somewhere to host releases. Testers download the next `.dmg` by hand.
- **No CI.** The repo has no remote. `npm test`, `cargo test` and `npm run build` are the checks to wire up once it does.
- **Apple Silicon only.** An Intel build needs `--target universal-apple-darwin` and the x86_64 Rust toolchain.
- **Version is still 0.1.0.**

## What Phase 8 delivers

Matter is a platform; the Research Workspace is its first template. Architecture: [ADR 011](docs/adr/011-platform-not-app.md).

- **App library.** Matter boots into the last app you had open, the only app, or the library. The library lists apps and opens, creates, renames and deletes them. Delete asks natively, backs up first, and is refused while another app binds to that app's data.
- **Blank apps.** A graph with no instances. The workspace shows "This app is empty" with a way into Compose.
- **Research is a template.** `apps/desktop/src/templates/research.json`, plain data with no app id. `main.tsx` hands templates to the shell; a test fails if the shell, protocol or runtime imports one or mentions research.
- **Package-defined defaults.** New blocks start from `default` values in their own manifest (`configDefaults`). The research kit no longer supplies Compose's defaults, and the registry's out-of-band `defaultConfig` is gone.
- **App-owned collections.** Records are keyed by `(app, collection)`, so same-named collections in two apps never meet. `graph.bindings` is the one explicit way to share, resolved by the host after the grant check.
- **Migration.** Databases move to `user_version` 2 on open; v1 data goes to the single app that existed. Tested with v1 data in `db::tests::v1_data_moves_to_the_app_that_existed`. Also run on a copy of a real v1 database: integrity `ok`, no foreign-key errors, but that copy held no records, so it checks the schema rebuild, not the data move.
- **Generic assistant.** The system prompt describes no particular app, and a test keeps app words out of it. Export covers what the app owns and binds, not the whole workspace.
- **Tests:** 41 Rust, 60 TS (`npx vitest run`). New: blank boot with no template package ever committed, two independent apps through edits, template isolation, import boundary, bindings (share, refuse missing, self or shadowing), delete scope, v1 migration.

### Phase 8 limitations

General-purpose app creation is **not** complete. What stands in the way:

1. **No dynamic schemas.** The host accepts records only for `matter.source@1`, `matter.note@1` and `matter.task@1`, validated by hand in `db::validate_values`. A new kind of record (a course, an invoice, a habit) needs a schema the person or a package defines, validated by the host at runtime. Until then, every new app is built from the reading blocks.
2. **Declarative blocks barely work.** The only declarative view is a read-only `table:`. There are no forms, no editing, no filters, no actions, and no way to declare which record schema a view expects. A package can't yet describe a functional block.
3. **No AI-generated capabilities.** The assistant can rearrange, add and remove existing blocks and change their config. It can't define a schema, a declarative block or a template, and can't create bindings (deliberately: there's no patch op for them).
4. **Bindings have no UI.** They work in the host and protocol and are tested, but you can only create one by committing a graph by hand. Compose needs a "use a collection from another app" control.
5. **Built-in record schemas live in the host.** `validate_values` and `notes.md` export know the reading blocks' schemas. That's package knowledge in the core; it moves out with dynamic schemas.
6. **Assets are workspace-wide.** Files are deduplicated across apps by hash. A block with `asset.read` can open any asset whose id it knows, even one imported by another app. Ids are random UUIDs that only reach an app through its own records or a binding, but the host doesn't check ownership.
7. **Templates ship with the build.** There's no way to install, share or save an app as a template yet.
8. **Existing apps keep their old names.** v1 created the research app with the name `research`. Rename it in the library.

## What Phase 9 delivers

The core no longer knows any kind of record. Apps and packages declare theirs. Architecture: [ADR 012](docs/adr/012-data-is-declared.md). Reference: [docs/data/](docs/data/).

- **Schema protocol.** `matter/schema/v1` in `@matter/protocol` (`data.ts`): a bounded JSON Schema subset with text, numbers, yes/no, date, date-time, choices, lists, nested objects, nullable fields, record and file links, constraints and defaults. Unsupported keywords are refused. Digest is the usual canonical SHA-256.
- **Registry in the host.** `schemas.rs` mirrors the validator. Versions are immutable and idempotent, ids are owned (`matter.*`, `<package>.*`, the person), used versions can't be deleted, and `usedBy` lists dependents. One fixture file runs through both validators.
- **Explicit collections.** Id, name, owning app, pinned exact schema, timestamps. Create, list, rename, query and delete (native confirm, backup, refused while shown or bound).
- **Generic records.** Validation against the pinned schema on every write, optimistic versions, and declarative queries (8 ops, 3 sorts, pages ≤ 500) turned into parameterised SQL. Invalid writes leave nothing behind, not even an empty collection.
- **Research kit migrated.** `matter.source`, `matter.note`, `matter.task` are JSON files in `apps/desktop/src/schemas/`. The `match` in `db.rs` is gone.
- **DB v3.** Transactional and repeatable. Old invalid records are flagged in `record_issues`, never deleted. See [docs/data/MIGRATION.md](docs/data/MIGRATION.md).
- **Packages with data.** `data.provides` / `requires` / `collections`, checked at pack time and install time; install is atomic. Sample: `docs/packages/habit-tracker.json`.
- **Evolution.** Collections stay pinned. Preview → native approval → backup → all-or-nothing migration that fills defaults.
- **Scoped access.** Bindings carry host-derived `@bind:` grants, so re-pointing one asks again and removing one revokes. Files are readable only through a record the app can reach.
- **Data Manager.** A Data tab per app: collections, a no-JSON schema editor (JSON fallback for nested fields), generated forms with inline validation, filter, sort, paging, flagged records, versions and migration, sharing through `bind`/`unbind` patch ops. Nothing in it knows a domain.
- **Export format 2.** Schema documents and collection metadata travel with the records.

### Phase 9 tests

- Rust: 60 (`cd apps/desktop/src-tauri && cargo test`). Acceptance A–G in `src/acceptance.rs`: upgrade of a populated Phase 8 store, old backup restore, failed migration rolls back, Student Planner across a restart, contacts, isolation and binding approval and revocation, asset reachability, pinning and migration, package-provided schema and its checks, bounded queries, rejected writes, export contents. Plus registry, date-time, defaults and the shared fixtures in `schemas.rs`.
- TypeScript: 118 (`npx vitest run`), including the shared schema/record fixtures, the editor's draft ↔ schema round trip, and the `bind`/`unbind` ops.
- In the browser against a stub host: built the Student Planner end to end in the Data tab (schema, collection, records, filter, sort, edit, 1.1.0, migrate, share, unshare). Fixed six layout and wording problems it found.
- Debug build opened a copy of this machine's real v1 database: reached v3, built-ins seeded. That copy had no records.

### Phase 9 limitations

1. **The real window wasn't driven.** The UI was clicked through in a browser with a stub host; the Rust side has its own tests. Native confirm dialogs and the Tauri bridge with the new commands were not exercised by hand.
2. **Migrations only fill defaults.** Renaming a field, changing a type or splitting one field into two means editing records first. Moving a collection to a different schema id isn't supported.
3. **Declarative blocks are still a read-only table.** Packages can bring data but not forms or actions; editing happens in the Data tab.
4. **The schema editor is flat.** Nested objects and lists of anything but text are edited as JSON.
5. **No `pattern` or `email` format**, on purpose (see ADR 012).
6. **The assistant can't define schemas or share data.** It still only rearranges blocks.
7. **Sorting puts missing values first** (SQLite's order for NULL), which is right for "no deadline yet" only half the time.


## What Phase 9.1 delivers

A hardening pass after an outside review of Phase 9. No new features. Architecture: the 9.1 section of [ADR 012](docs/adr/012-data-is-declared.md).

Each finding was reproduced against `c73aa38` with a throwaway test before it was fixed:

| Finding | On Phase 9 | Now |
|---|---|---|
| Defaults | Creating `{title}` where `completed` has `default: false` failed with "completed is required" unless the form had filled it | The host fills defaults on every create, then validates the whole record |
| Schema dependencies | The last `student.assignment@1` could be deleted while an installed package required it | Refused, naming the packages; another version in the family lets one go |
| Grant scope | Re-pointing a block from `notes` to `secrets` needed no approval and `authorize` allowed `secrets` | A new `@scope:` grant, asked for natively |
| Families | A block expecting `example.habits.habit@1` created its collection as `matter.task@1.0.0` on the first write | Refused; the first write uses the package's family |

- **Defaults on the host.** `db::insert_record` applies defaults, validates, checks file references for the writing app and inserts, all in one transaction. Sent values (false, 0, null, "") are kept. Nested defaults fill inside objects that are present; a missing object isn't invented. Updates take the record as sent and don't re-fill. `update_record` and `delete_record` are transactions now too.
- **Schema dependencies.** `schemas::delete` also refuses the last registered version of a family that an installed package needs through `data.requires` or `data.collections`, and says which. `usedBy` lists those packages. Install checks `data.collections` families exist, not just `requires`. Schemas still outlive the package that brought them.
- **Scoped grants.** Every block grant `instance:capability` gets a host-derived twin `@scope:instance:capability=package@version>owner/collection` (`-` for file capabilities). The renderer can't send or keep these: the host derives them from the graph on every commit and `authorize` checks them on every call. Re-pointing a block, re-pointing its binding, or changing its package version is a new grant. The native dialog now says which block, which package, which collection in which app, and whether it's read-only. DB v4 adds the scope for every existing grant from the layout each app uses today (`MIGRATION.md`).
- **Families on every path.** Commit (own and shared collections), collection create, a block's first write, migration preview and apply, and every scoped read and write.
- **References.** File references a default or a migration introduces must be openable by the writing app (and, for a migration, by the owner). `record-ref` is documented as an id, not a relationship ([SCHEMAS.md](docs/data/SCHEMAS.md#references)).
- **Migrations.** Apply re-plans inside its transaction and refuses unless the result equals the preview the dialog showed, so a record added or edited while the dialog was open stops it. Each rewrite must hit exactly one row.
- **Export.** `export.rs` knows no schema names. Research Markdown is a built-in extra in `research_export.rs`, registered in one list. Format 2 is unchanged.
- **CI.** `.github/workflows/ci.yml`: `npm ci`, both type checks, Vitest, the frontend build, then `cargo test --locked` on Ubuntu 24.04. Nothing is published. It hasn't run yet.

### Phase 9.1 tests

- Rust: 73 (`cd apps/desktop/src-tauri && cargo test`), 13 of them new in `src/hardening.rs`: H defaults (including asset-ref defaults on create and in a migration), I schema dependencies (multiple versions, two dependent packages, missing dependencies, uninstalling a provider, collections that outlive packages), J scopes (re-point, upgrade, new block, removal, a graph changed outside the commit path, binding target, v3 → v4 grants), K families (first write, existing, shared, new, migration, legacy mismatch at read time), L a record added after the preview, M export of a custom model.
- Each fix was switched off once to confirm a test catches it: no defaults (5 fail), no scope check (2), no family check at commit (1), no preview comparison (1).
- TypeScript: unchanged (the renderer's grant and preview code didn't need to change).

### Phase 9.1 limitations

1. **The real window still wasn't driven.** No native smoke test was run in this phase; [docs/data/SMOKE_TEST.md](docs/data/SMOKE_TEST.md) is the checklist to run by hand.
2. **The renderer's preview doesn't show scope changes.** The assistant's "needs new access" line lists block capabilities only. The native dialog is where collection-level scope shows, and it's the one that decides.
3. **Removing a block and adding one with the same id, package and collection in one save keeps the grant.** Inside one graph those are the same block.
4. **Renderer code isn't sandboxed from itself.** Built-in blocks run in the same page as the shell. The host checks every call, but a compromised renderer could call any command the window allows, including the Data Manager commands, which act as the person and skip block grants. Scoped grants limit blocks, not the page. Declarative packages run no code.
5. **`record-ref` is not checked.** It's a well-formed id; the target may be in another collection, another app, or gone.
6. Everything in the Phase 9 list above except 1 still stands.

## What Phase 10 delivers

Graphs now run. Plan and audit: [docs/runtime/PLAN.md](docs/runtime/PLAN.md). Architecture: [ADR 013](docs/adr/013-functional-runtime.md). Writing a block: [docs/runtime/BLOCKS.md](docs/runtime/BLOCKS.md).

- **Execution sessions** (`packages/runtime/src/session.ts`). One per revision, no React or Tauri inside. Topological, deterministic recompute on a microtask; a FIFO event queue; async work keyed so stale replies, disposal and revision swaps drop late results; per-block lifecycle and bounded diagnostics; limits on queued events, event and action chains, steps, concurrent work and action rate. The old port bus is deleted.
- **Port semantics and runtime validation.** `value`, `query`, `event` and `action` behave as ADR 013 says. Every delivery is checked against the receiving port's effective contract (`packages/protocol/src/contracts.ts`), down to each record against its pinned schema. Generic `matter.record@1` ports narrow through `from: "config:…"` / `from: "input:…"`.
- **One contract registry.** Built-in manifests are JSON read by the renderer and the host alike; built-in blocks get the host's family and scope checks; built-in keys can't be installed over; a manifest with no trusted implementation fails alone with `ENTRY_UNSUPPORTED`.
- **Generic library** (`packages/runtime/src/library.json`, `library.ts`): Collection Query, Selected Record, Constant Value; Filter, Sort, Count, Field Projection, Number Summary; Collection Table, Record Detail, Value Display; Button, Record Selector; Create, Update and Delete Record. Views in `apps/desktop/src/blocks/Generic.tsx`.
- **Reactive data.** The host emits `matter:changed` (owner and collection only) after each committed write; sessions reload affected blocks, including other apps sharing the collection. No polling.
- **Authority.** A connection carries data, never access: write blocks only write their configured collection (`WRONG_COLLECTION`, `PROJECTED`), every call is checked against the instance's grant and scope, failed actions aren't retried, Delete Record runs only on a person's confirm in its own view, previews refuse actions and writes.
- **Research blocks.** Sources, Notes and Tasks publish the query outputs they always declared; Reader's passage and Sources' selection go through the session and are validated. New apps start on 1.1.0 (adds the collection family); existing apps keep 1.0.0 until someone upgrades in Compose.
- **Permission previews and migration identity.** The renderer derives the host's `@scope:`/`@bind:` keys (`runtime/src/access.ts`, checked against the host by `grant-cases.json`), so Compose and the assistant list new access in the native prompt's words. This closes Phase 9.1 limitation 2. A migration approval carries a fingerprint of the exact collection and record versions previewed. Two blocks wanting different families in one collection are refused even before it exists.
- **Compose.** Port kind badges, effective contracts on hover, connections refused at drag time with the reason, settings forms from each block's config schema, the selected block's live state (labelled "saved version, not your draft" while editing), explicit upgrade to a newer block version, new access listed before saving. Undo and revisions unchanged.
- **Assistant.** `read_workspace` adds capabilities, data requirements, what each connection carries and the graph's problems. Collection names and fields only while the person ticks the box; never records. Still two tools, BYOK, no actions.

### Phase 10 tests

Run on 2026-12-31 against the working tree that became the last Phase 10 commit:

| Command | Result |
|---|---|
| `npx tsc --noEmit -p tsconfig.json` | clean |
| `cd apps/desktop && npx tsc -p tsconfig.json --noEmit` | clean |
| `npx vitest run` | 17 files, 158 passed (118 before) |
| `npm run build --workspace apps/desktop` | built; only the existing chunk-size warning |
| `cd apps/desktop/src-tauri && cargo test` | 82 passed (73 before) |

- **A** student planner and **B** CRM: `tests/acceptance.test.ts` (blank app → patch ops → session; filter change as new revisions; denied write changes nothing; selector → update; restart from the stored head) and `phase10.rs` (same fixture on the real SQLite store, reopened from a file).
- **C** headless: `packages/runtime/test/headless.test.ts`.
- **D** async and reactive: `packages/runtime/test/session.test.ts`, 24 cases including stale replies, cancellation, revision replacement, cycles, ping-pong loops, malformed payloads, wrong families through generic blocks, shared-collection refresh, cross-app isolation and previews.
- **E** contracts and permissions: `contracts.test.ts`, `access.test.ts`, and `phase10.rs` (built-in resolution and install refusal, built-in family checks, conflicts on a collection that doesn't exist yet, first-write family, grant keys equal to the renderer's, fingerprint invalidated by one edited record).
- Switched off once each to see a test fail: the family-conflict check, `WRONG_COLLECTION`, the delete confirmation, the action chain limit, the busy guard, the stale-reply guard.
- UI: checked in the browser pane with a temporary stub of the Tauri bridge serving the planner fixture (deleted afterwards): the planner renders filtered, sorted and counted; picking a record and pressing the button writes, the change notice reloads it, the count drops and the selector says the pick left the list; Compose shows kinds, settings and live state, labels the draft, and refuses Count → Sort with the reason. No console errors.

### Phase 10 limitations

1. **Native smoke test, half done.** Run on 2026-12-31, debug `Matter.app` built from 625b91d plus the fix below, macOS (Darwin 27.3.0), on a throwaway HOME. `docs/data/SMOKE_TEST.md` steps 1–6 passed: empty library, blank Planner, `student.assignment@1.0.0`, `assignments`, Essay/Lab with default, deadline, edit, filter and sort, all intact after quit and relaunch. In Compose, Collection Query → Collection Table saved through the native "Allow access?" dialog (read-only `assignments`, as previewed), showed both records, and picked up a record added in Data without a reload. Steps 7–11 (sharing, re-prompt and revoke, package refusal, migration, cancelled dialogs) were not run; each needs several native dialogs answered by hand.
   - The window found a bug the stubbed check missed: blocks sat at "Loading…" for good when the first reply landed between React's first render and its subscription. `useBlock` and Compose's live-state panel now look again right after subscribing. No DOM test harness exists to pin it; the native run is the check.
   - Smaller things seen: Enter in the Data tab's filter value doesn't apply it (the button does); the Data tab sorts empty deadlines first while the Sort block puts them last; a fresh Collection Query shows a raw schema error until its collection is set.
2. **CI passed** on 625b91d (run 52914214543). The fix above hasn't been through CI.
3. **A query over a collection that doesn't exist yet fails** (`NOT_FOUND`) until its first write. Sources' `records` output reads as failed before the first import; its own view is fine.
4. **Notes' `notes` output is every note in its collection,** not filtered by the selected source the way its view is.
5. **Kit views still do their own reads** for what they draw, so a change reloads twice (view and session). Declarative tables run in the session but publish nothing.
6. **Drafts don't run.** Compose shows the saved revision's live state; a draft executes only once saved. Preview sessions exist in the runtime and are tested, but Compose doesn't start one.
7. **View state isn't saved.** A table or selector pick resets on restart; the records don't.
8. **Settings forms** handle text, numbers, yes/no and choices; lists and maps are JSON text.
9. Every change notice refreshes the whole schema list once per open session.
10. Phase 9.1 limitations 1, 3, 4 and 5 still stand. Built-in views share the page with the shell; the session limits what an implementation reaches through its context, it doesn't sandbox renderer code.

## What Phase 11 delivers

Apps people can type into. Plan and audit: [docs/phase11/PLAN.md](docs/phase11/PLAN.md). Architecture: [ADR 014](docs/adr/014-interactive-apps.md). Details: [queries, pages and totals](docs/runtime/QUERIES.md), [interaction state, forms, writes, logic, preview isolation](docs/runtime/STATE.md), [Compose and layout](docs/runtime/COMPOSE.md).

- **Queries mean one thing.** Filters, search, sort with empty values last, summaries over every match, offsets and limits, implemented in `runtime/src/query.ts` and the host and held together by `packages/protocol/fixtures/query-cases.json`. Datasets say whether they're complete. Count, Number Summary and Collection Lookup refuse a slice (`PARTIAL_RESULT`); Collection Query 1.1.0 pages, searches, takes a `where` value and summarizes on the host. A collection that doesn't exist yet reads as "no data yet", not failed, and only to a block allowed to read it.
- **Scheduling.** Work is queued (at most 256 waiting), a newer task with the same key replaces the old one whether running or waiting, blocks feeding the screen go first without starving the rest, a disposed session starts nothing. Events are validated where they land.
- **Inputs** (text, text area, number, checkbox, select, multi-select, date, search), **Form** (create or edit, from the pinned schema, field errors, entries kept on failure, version conflicts refused, discard and reset), **Record Values**, **Create/Update Record 1.1.0** taking connected values or a submission, never another collection or record, **enabled** switches checked in the session.
- **Logic** without code: Compare, All Of, Any Of, Not, Condition, First Filled, Text Transform, Collection Lookup, Record Field. **Presentation:** Table 1.1.0 (pages, sorts only whole data, edits the picked row with its version), Record List, Metric Card, Progress, Message.
- **Kit blocks read once.** Notes 1.2.0 follows the selected source in the session; Notes, Tasks, Sources and declarative tables draw what the session holds.
- **Compose** previews the draft for real in an isolated session, groups and searches the palette, suggests what fits after a block and connects it, picks collections and fields from lists, edits panels (title, size, folding, show-only-while) and column sizes, and has redo.
- **Layout** ops `setPanel` and `setLayout`; conditions are checked by the validator (`LAYOUT_BAD_CONDITION`).
- **Assistant** knows the interactive blocks and layout ops; it still proposes only, and writes still need a person.

### Phase 11 tests

Run on 2026-12-31 against the working tree that became the last Phase 11 commit:

| Command | Result |
|---|---|
| `npx tsc --noEmit -p tsconfig.json` | clean |
| `npx tsc --noEmit -p apps/desktop/tsconfig.json` | clean |
| `npx vitest run` | 25 files, 255 passed (158 before) |
| `npm run build --workspace apps/desktop` | built; only the existing chunk-size and directive warnings |
| `cd apps/desktop/src-tauri && cargo test` | 88 passed (82 before) |

- Acceptance **A–D**: `tests/interactive.test.ts` on the in-memory host and `phase11.rs` on SQLite, from `tests/fixtures/interactive.json`. B checks totals over 3000 generated records against a brute-force sum on every page and filter. D migrates `student.assignment` to 1.1.0 (priority, default medium), applies eleven ops and counts open high-priority assignments.
- Runtime: `query.test.ts` and `phase11.rs` (shared cases), `queries.test.ts` (2000+ records, pages, totals, partial refusals), `scheduling.test.ts`, `boundaries.test.ts`, `interactive.test.ts`, `logic.test.ts`, `preview.test.ts`.
- Switched off once each to see a test fail (all failed as they should; the tree was restored after each): the task queue limit, latest-refresh replacement, disposal, event validation on delivery, projection write-back refusal, stale selection, Count on a partial dataset, Filter marking slices incomplete, uninitialized collections, `enabled`, a submission naming another record, saving against the base version, Create's schema check, the form refusing invalid input, edits surviving a concurrent change, Lookup on a partial page, table edits carrying a version, empty All Of.
- Native, debug `Matter.app` from 5ddea05 on a throwaway HOME, macOS (Darwin 27.3.0): smoke steps 12 and 13 passed (blocks built in Compose with the palette, "Fits after" and drag-connect; Preview ran the draft, drew the Form from the pinned schema and listed the unsaved query as not shown until saved, without asking for access). Step 14: the native prompt was answered by a person (Allow) and revision 2 saved with four grants. Step 15: Add with the form empty was refused with "is required" on each field and wrote nothing; Essay (English) and Lab report (Science) were added, completed defaulting to false, and the table updated without a reload. Step 16: `LAB` found only Lab report on the host ("1 of 1"); clearing showed both. After a quit and relaunch Planner reopened with both records, and a third was added. Step 17 stopped where it should: my app had no Update Record connected, and the table's Save said "table.edit isn't connected to an action" and wrote nothing. Steps 17–19 weren't run, because wiring Update Record needs another access prompt.
  - The window caught a bug the tests missed: a form cleared by a successful create showed "is required" under every field. The view now complains only once the person types or a submit fails; rebuilt and checked in the window.

### Phase 11 limitations

1. **Native check incomplete:** steps 17–19 of `docs/data/SMOKE_TEST.md` (table edits through Update Record, conflicts, folding panels) haven't been seen in the real window. Steps 7–11 from Phase 10 still haven't either. `<details>` folding inside the flex layout is unverified in WKWebView.
2. **Interaction state is session-only:** typed values, drafts, picks and pages reset on reopen or a new revision.
3. **Effective contracts are worked out at session start:** after a migration, blocks narrow to the new schema when the app reopens.
4. Kit views show at most 500 records (the session's read limit); Citations still reads through its own view; the Notes timestamp line was dropped when Notes moved to the session.
5. Notes 1.2.0's source following has no headless test; it's desktop-only code and needs the native check.
6. Seen in the native run: the "Fits after" list picks the first port pair that fits (Form → Create Record connects `values → values`, not `submit → submit`); Table's column picker doesn't offer fields from the connected query until the block is reselected; Summarize offers text fields though only numbers sum; a new data block is placed in the right column; a Table offers row editing even when its `edit` isn't connected (Save then explains, and writes nothing).
7. Local table sorting only works on a complete dataset; page through with the query's sort instead.
8. The assistant is still Anthropic only (BYOK); nothing else changed there.
9. CI hasn't run on this branch.

## What Phase 12 delivers

Design: [docs/phase12/ARCHITECTURE.md](docs/phase12/ARCHITECTURE.md), [ADR 015](docs/adr/015-blocks-and-clay.md).

- **Components** (`matter/v2`): made of blocks, or of a little code. Public inputs, outputs, events, actions and settings; exact dependencies; a declarative view; tests. Two of the same keep their own state.
- **Code from packages** runs in QuickJS in WebAssembly in a worker that can be killed, and can't be given access to anything.
- **One guarded door outside:** pick a file, save text, load one allowed site, remember a few values, use your model provider. The host checks each request against its own copy of the app.
- **Workshop:** make a component, try it against pretend answers, keep tests, save versions, export, use it in a new app.
- **Extraction** in Compose, and a version menu that goes both ways.
- **Package files** carry a component with what it needs, and are shown and tested before they're installed.
- **Apps without lists:** Document workspace, Feed reader, Text bench. The Data page appears only when an app keeps something.
- **Assistant** can propose a component. It's validated and tested, then a person reads it and decides. Words show as they arrive. Matter's own request types sit between it and the provider.
- **From Phase 11:** a save's answer stays with the record it was for; typing during a save survives; pressing twice saves once; equality means the same in both hosts; a new app is made in one transaction; Maker reports a bad schema instead of failing.

### Phase 12 tests

Run on 2027-01-01:

| Command | Result |
|---|---|
| `npm run typecheck`, and the same for `apps/desktop` | clean |
| `npx vitest run` | 33 files, 379 passed |
| `npm run build --workspace apps/desktop` | built; no `eval` in the bundle |
| `cd apps/desktop/src-tauri && cargo test` | 112 passed, 1 ignored (needs the internet; passed when run) |
| `npm run build` in `site` | built |

### Phase 12 limitations

1. **Native check is partial.** See [NATIVE.md](docs/phase12/NATIVE.md) for what was and wasn't seen.
2. **The assistant's component proposals have only met canned replies,** never the real model.
3. **One provider** behind the inference interface, so the seam is only proven on one side.
4. Code gets a second per call, 32 MB, and 1 MB in and out. It can read the clock, so a component can be less repeatable than its tests suggest.
5. Files must be picked again after an app is closed.
6. Pages that aren't UTF-8 lose their accents.
7. Upgrading a component that has access inside asks for that access again.
8. "Fits after" in Compose still suggests the first port that fits, which for text is often a list block.
9. No marketplace, sync, accounts, payments, managed inference or self-changing apps. Out of scope on purpose.
10. CI hasn't run on this branch.

### Before Phase 13

1. Finish steps 17–28 of the smoke test.
2. Try component proposals with a real key, and a second provider.
3. Write the host's side of the evolution proposal (ARCHITECTURE section 14): it must work out the access itself.
4. Decide on a licence and what is open. Nothing has been chosen or split.

## What Phase 13 delivers

Design: [docs/phase13/EVOLUTION.md](docs/phase13/EVOLUTION.md), [ADR 016](docs/adr/016-evolution.md).

- **Evolve:** say what an app should do differently. Matter reads how it's built, looks for something that does it, makes a component if nothing does, tests it, and shows one change to approve, turn down or send back.
- **A component has to earn it:** its own tests, the same tests against a hollow copy, awkward input, and the old version's tests if it's an upgrade. What fails goes back to the model, within limits.
- **Trying it** happens on recorded answers only, both in the checks and in the sample on the review page.
- **The host decides:** it works out the access itself, seals the exact change that was reviewed, and saves all of it in one transaction or none of it.
- **Undo one change** and keep the later ones. Where that can't be done, it says what's in the way.
- **A second kind of provider:** any server with OpenAI's chat completions, next to Anthropic. New addresses are approved natively, and a key stays with its address.
- **Runtime, from the audit:** two components can't set each other off forever through a later answer; old runs can't overwrite newer ones; limits count UTF-8 bytes; cancelled calls leave the queue; a component's public ports are checked after it's opened up.

### Phase 13 tests

Run on 2027-01-01:

| Command | Result |
|---|---|
| `npm run typecheck`, and the same for `apps/desktop` | clean |
| `npx vitest run` | 36 files, 444 passed |
| `npm run build --workspace apps/desktop` | built; no `eval` in the bundle |
| `cd apps/desktop/src-tauri && cargo test` | 134 passed, 1 ignored (needs the internet; not run this time) |

Scenarios A to G of the plan are in `tests/phase13.test.ts`, on the real templates with scripted model answers. What the host promises is in `src-tauri/src/phase13.rs`.

### Phase 13 limitations

1. **No real model has been used.** How often one writes a component that passes is unknown.
2. **Evolution hasn't been seen in the real window.** It was seen in a browser with a stand-in host. See [NATIVE.md](docs/phase13/NATIVE.md).
3. The model writes most of a component's tests. The extra checks catch careless code, not every wrong answer.
4. Port schemas are matched in the page, and test results are kept as the page reported them. Neither can add access.
5. Finding a component that exists is by words, not meaning.
6. An evolution can add lists, but can't change the shape of records you have.
7. Undo leaves added lists, records and installed components in place.
8. A running change is lost if the app is closed. Drafts that were kept are in the workshop.
9. A key pasted into an ordinary text setting isn't recognised, and would be sent to the model.
10. Prices are list prices written into the app in December 2026, and only for Anthropic models.
11. CI hasn't run on this branch.

### Before Phase 14

1. Smoke test steps 17–37, with a person at the dialogs.
2. Run scenarios A to G with a real model from each kind of provider, and count how often they pass.
3. Decide who a component comes from: signing, names, and who may publish under one. Today a package has a digest and no author.
4. Decide how a bad version is taken back once other people have it.
5. Have someone else review the sandbox before strangers' code is a click away.
6. Decide on a licence and what is open. Still nothing chosen.
