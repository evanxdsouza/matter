# Matter

A research workspace for your Mac, built from blocks. Import PDFs, read them, keep notes linked to the page you were on, track tasks, and rearrange it all. An optional assistant can propose layout changes; nothing changes until you approve. Everything stays on your computer.

**Status: beta.** macOS 12+ on Apple Silicon. Your data is backed up daily, but keep your own copy of anything you can't lose (rail → Export).

## Install

1. Download `Matter_<version>_aarch64.dmg` and drag Matter to Applications.
2. The beta isn't signed with an Apple Developer ID yet, so macOS will refuse to open it the first time. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Matter. You only do this once.

## Using it

- **Sources:** Import PDFs. Matter keeps its own copy; your originals are never changed.
- **Reader:** Pick a source to read it. Select text to quote it into a note.
- **Notes and Tasks:** Notes remember the source and page they came from.
- **Compose:** Add, remove, wire and move blocks. Errors (like connecting incompatible blocks) are shown before you can save. ⌘Z undoes.
- **History:** Every saved layout is kept. Restore any of them, or a backup.
- **Catalogue:** Install more blocks, like Citations (APA, MLA, Chicago) or Source Table.
- **Assistant:** Connect an Anthropic API key and ask for layout changes in plain words. It can only propose; you approve or decline each change. It sees your layout, not the contents of your notes. See [docs/PRIVACY.md](docs/PRIVACY.md).
- **Export:** A plain folder with your workspace, PDFs and notes as Markdown, readable without Matter.

Your data is in `~/Library/Application Support/dev.matter.desktop/`. Backups run once a day and the last seven are kept.

If Matter ever opens to a "needs repair" screen, pick the newest backup. The damaged copy is kept too.

## Build from source

Needs Node 22+ and Rust (stable).

```bash
npm install
```

```bash
cd apps/desktop && npm run tauri dev
```

Release build (writes the `.dmg` to `apps/desktop/src-tauri/target/release/bundle/dmg/`):

```bash
cd apps/desktop && npm run tauri build
```

Tests:

```bash
npm test && (cd apps/desktop/src-tauri && cargo test)
```

## Layout

| Path | What |
|---|---|
| `packages/protocol` | Graph and manifest contracts, validation, digests |
| `packages/runtime` | Patches, previews, commits, rollback, the port bus |
| `apps/desktop/src` | The interface: blocks, Compose, History, Catalogue, Assistant |
| `apps/desktop/src-tauri` | The Rust host: SQLite, files, grants, backups, the Anthropic client |
| `docs/` | ADRs, privacy, package format, pilot script |
| `PHASES.md` | What each build phase delivered and what it left out |

Two rules hold the design together: only you commit changes (the assistant and packages can only propose or render), and packages are data, never code ([ADR 004](docs/adr/README.md)).
