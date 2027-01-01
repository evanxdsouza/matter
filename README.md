# Matter

A local-first platform for making your own desktop software from blocks. Put blocks together, turn what you made into a block of its own, write a little code when no block does the job, and use the result in any app. An app can keep lists, or keep nothing at all: read a document, follow a feed, work on text. When an app falls short, say what's missing: Matter works out the change, tests it and shows you. Nothing changes until you approve, and each change can be taken back. Your data stays on your computer unless you allow an app to reach out.

**Status: beta.** macOS 12+ on Apple Silicon. Your data is backed up daily, but keep your own copy of anything you can't lose (rail → Export).

## Install

1. Download `Matter_<version>_aarch64.dmg` and drag Matter to Applications.
2. The beta isn't signed with an Apple Developer ID yet, so macOS will refuse to open it the first time. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Matter. You only do this once.

## Using it

- **Apps:** Matter opens to your apps. Start blank, put blocks together, describe what you want to the assistant, start from a ready-made app, or say what you want to keep track of; rename it, delete it (a backup is made first). Each app keeps its own data: two apps with a Notes block have separate notes. "← All apps" in the sidebar switches.

- **Ready-made apps:** Document workspace (open a PDF or text file, take its text out, change it, save a copy), Feed reader (one site's RSS or Atom feed), Text bench (change text, pull rows out of it) and Research Workspace. Each is only blocks: open Compose and change it.

- **Making a block:** In the workshop (All apps → Make a block), build one from other blocks or from a little JavaScript, say what goes in and out, try it, test it and save a version. Or select blocks in Compose and choose **Make a component from…**. Use it in any app, export it as a file, and move an app between versions and back. Code runs sealed off, with no access to your files, the web or your data. See [docs/packages](docs/packages/README.md).

- **Access:** A block that reads files, loads a web address, remembers something or uses your model provider asks first, in a system dialog that names exactly what. Installing a block never gives it access.

- **Blocks for lists:** The generic blocks (Collection Query, Filter, Sort, Count, Field Projection, Number Summary, Constant Value, Selected Record, Collection Table, Record Detail, Value Display, Button, Record Selector, Create/Update/Delete Record) work on any kind of data. A student planner and a CRM are the same blocks wired differently; see `tests/fixtures/apps.json`.

- **Data:** An app that keeps lists has a Data page. Make the first one from Change → A list. Say what you want to keep track of and what to write down for each one; add, edit, search, filter and sort entries; add another detail later without losing what's there. **From other apps** borrows a list from another app: Matter asks first, and stopping takes access away. Kinds of data, versions and moving a list between them are under **Advanced**. See [docs/data/SCHEMAS.md](docs/data/SCHEMAS.md).

In an app, with the Research Workspace as the example:

- **Sources:** Import PDFs. Matter keeps its own copy; your originals are never changed.
- **Reader:** Pick a source to read it. Select text to quote it into a note.
- **Notes and Tasks:** Notes remember the source and page they came from.
- **Change:** Add a search box, filter, count, total, form or note, and rename, move or remove what's there. No wiring.
- **Evolve:** Say what the app should do differently. Matter looks for something that already does it, makes a component if nothing does, tests it, and shows what changes, what stays and what access it needs. Try it on sample data, then approve it, turn it down or ask for something else. Needs a model of your own: Anthropic, or any server that works like OpenAI's, including one on your Mac. See [docs/phase13/EVOLUTION.md](docs/phase13/EVOLUTION.md).
- **Compose** (Change → Advanced): Add, remove, wire and move blocks. Each port shows its kind and what it carries; a connection that can't work is refused with the reason. Select a block to change its settings, see what it's doing right now, or move it to another version. ⌘Z undoes.
- **History:** Every saved layout is kept. Restore any of them, or a backup. A change made with Evolve can be undone on its own, keeping later ones.
- **Catalogue:** Install more blocks, or open a package file: you see what's inside, what it will ask for, and its test results before installing.
- **Assistant:** Connect a model and ask for changes or a new block in plain words. It can only propose; you approve or decline each one. It sees your layout, not the contents of your notes. See [docs/PRIVACY.md](docs/PRIVACY.md).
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
| `packages/runtime` | Patches, previews, commits, rollback, the execution session, components, the sandbox, the evolution engine and the generic block library |
| `apps/desktop/src` | The interface: blocks, Evolve, Compose, History, Catalogue, Assistant |
| `apps/desktop/src-tauri` | The Rust host: SQLite, files, grants, the web, backups, the model provider |
| `examples/components` | Components as folders, the ones the ready-made apps use |
| `apps/desktop/src/templates` | App templates, as JSON. The shell never imports them; `main.tsx` passes them in |
| `docs/` | ADRs, privacy, package format, pilot script |
| `docs/data/` | Schema format, queries, limits, the v2→v3 upgrade, host data commands |
| `PHASES.md` | What each build phase delivered and what it left out |

Blocks run in an execution session that owns ordering, validation, limits and authority ([ADR 013](docs/adr/013-functional-runtime.md), [writing a block](docs/runtime/BLOCKS.md)).

Three rules hold the design together: only you commit changes (the assistant can only propose); code in a package can compute but never holds access ([ADR 015](docs/adr/015-blocks-and-clay.md)), and data models are data ([ADR 012](docs/adr/012-data-is-declared.md)); and the core never depends on an app or template ([ADR 011](docs/adr/011-platform-not-app.md)).
