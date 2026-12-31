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
