# Matter

A local-first platform for building your own desktop apps from blocks. Say what you want to keep track of and Matter puts the blocks together, or start from a template. Under each app is a graph of blocks you can rewire in Compose. The first template, **Research Workspace**, imports PDFs, quotes passages into notes linked to the page, and tracks tasks. An optional assistant can propose changes; nothing changes until you approve. Everything stays on your computer.

**Status: beta.** macOS 12+ on Apple Silicon. Your data is backed up daily, but keep your own copy of anything you can't lose (rail → Export).

## Install

1. Download `Matter_<version>_aarch64.dmg` and drag Matter to Applications.
2. The beta isn't signed with an Apple Developer ID yet, so macOS will refuse to open it the first time. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Matter. You only do this once.

## Using it

- **Apps:** Matter opens to your apps. Create one by answering what you want to keep track of, from a template, or blank; rename it, delete it (a backup is made first). Each app keeps its own data: two apps with a Notes block have separate notes. "← All apps" in the sidebar switches.

- **Building from blocks:** The generic blocks (Collection Query, Filter, Sort, Count, Field Projection, Number Summary, Constant Value, Selected Record, Collection Table, Record Detail, Value Display, Button, Record Selector, Create/Update/Delete Record) work on any kind of data. A student planner and a CRM are the same blocks wired differently; see `tests/fixtures/apps.json`.

- **Data:** Every app has a Data page with its lists. Make a list by saying what you want to keep track of and what to write down for each one; add, edit, search, filter and sort entries; add another detail later without losing what's there. **From other apps** borrows a list from another app: Matter asks first, and stopping takes access away. Kinds of data, versions and moving a list between them are under **Advanced**. See [docs/data/SCHEMAS.md](docs/data/SCHEMAS.md).

In the Research Workspace template:

- **Sources:** Import PDFs. Matter keeps its own copy; your originals are never changed.
- **Reader:** Pick a source to read it. Select text to quote it into a note.
- **Notes and Tasks:** Notes remember the source and page they came from.
- **Change:** Add a search box, filter, count, total, form or note, and rename, move or remove what's there. No wiring.
- **Compose** (Change → Advanced): Add, remove, wire and move blocks. Each port shows its kind and what it carries; a connection that can't work is refused with the reason. Select a block to change its settings, see what it's doing right now, or upgrade it to a newer version. ⌘Z undoes.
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
| `packages/runtime` | Patches, previews, commits, rollback, the execution session and the generic block library |
| `apps/desktop/src` | The interface: blocks, Compose, History, Catalogue, Assistant |
| `apps/desktop/src-tauri` | The Rust host: SQLite, files, grants, backups, the Anthropic client |
| `apps/desktop/src/templates` | App templates, as JSON. The shell never imports them; `main.tsx` passes them in |
| `docs/` | ADRs, privacy, package format, pilot script |
| `docs/data/` | Schema format, queries, limits, the v2→v3 upgrade, host data commands |
| `PHASES.md` | What each build phase delivered and what it left out |

Blocks run in an execution session that owns ordering, validation, limits and authority ([ADR 013](docs/adr/013-functional-runtime.md), [writing a block](docs/runtime/BLOCKS.md)).

Three rules hold the design together: only you commit changes (the assistant and packages can only propose or render); packages and data models are data, never code ([ADR 004](docs/adr/README.md), [ADR 012](docs/adr/012-data-is-declared.md)); and the core never depends on an app or template ([ADR 011](docs/adr/011-platform-not-app.md)).
