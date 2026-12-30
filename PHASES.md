# Matter build phases

Follows section 33 of the blueprint. Each phase ends when its tests pass and the next phase can build on its interface.

| # | Phase | Status | Exit check |
|---|-------|--------|------------|
| 0 | Design: ADRs, contracts, fixture | **done** | `docs/adr/README.md`, `tests/fixtures/research.ts` |
| 1 | Runtime: typed graph, patches, revisions | **done (in-memory)** | `npm test`: 21 tests |
| 2 | Desktop: Tauri shell, SQLite, research kit | next | Import a PDF, write a linked note, restart, and the note is still there |
| 3 | Composition: React Flow editor, layout, undo, export | | An incompatible edge is flagged before save; export and re-import round-trip |
| 4 | AI changes: agent tools, proposals, preview | | The agent has no commit tool; a declined proposal changes nothing |
| 5 | Catalogue: local packages, read-only registry | | Install pins a version; a digest mismatch is rejected |
| 6 | Pilot: recovery, usability and privacy tests | | Force-quit mid-update keeps the last committed graph |
| 7 | Beta: packaging, docs, vetted publishing | | |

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

## Phase 2 plan (W03–W06)

1. Scaffold `apps/desktop` with Tauri v2, React and TypeScript. Rust and Cargo are already installed.
2. Rust host: one SQLite file per profile, the section-14 tables, and a single writer. IPC commands are narrow: `revision.commit`, `record.*` and `asset.import`. There is no generic bridge.
3. Content-addressed asset import through the native file picker (SHA-256, temp file, then atomic rename).
4. Built-in blocks Sources, PDF viewer, Notes and Tasks, wired into the research kit graph from the fixture.
5. Tests: denied-IPC cases, restart persistence, and backup/restore with the record count checked.
