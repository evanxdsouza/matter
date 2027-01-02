# Matter Community

A local-first platform for making your own desktop software from blocks. Put blocks together, turn what you made into a block of its own, write a little code when no block does the job, and use the result in any app. An app can keep lists, or keep nothing at all: read a document, follow a feed, work on text. Your data stays on your computer unless you allow an app to reach out. There's no account and no sign-up. Bring your own AI key if you want blocks that ask a model; everything else works without one.

**Status: beta.** macOS 12+ on Apple Silicon. Your data is backed up daily, but keep your own copy of anything you can't lose (rail → Export).

**Licence:** [GNU AGPL, version 3](LICENSE) (`AGPL-3.0-only`), copyright 2026–2027 Evan Xavier. You can use, change and share it. If you share a changed version, or let people use one over a network, you have to offer them its source under the same licence. It covers the files in this version, not ones that were here before the licence was added.

## Get it

Download the `.dmg` from [Releases](https://github.com/evanxdsouza/matter/releases), open it, and drag Matter Community to Applications.

The download can be older than what's described here. This is the source of 0.2.1; to run it before there's a release of it, [build it](#build-it).

The beta isn't signed with an Apple Developer ID yet, so macOS refuses to open it the first time. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**. You only do this once.

Press **Start building**. Nothing needs an account, and most ready-made apps work offline. A few blocks ask an AI model; for those, paste a key of your own (Anthropic, OpenAI, or a server that works like OpenAI's) on the first screen or later under **AI key**.

## Build it

Needs Node 22+ and Rust (stable).

```bash
npm install
```

```bash
cd apps/desktop && npm run tauri dev
```

Release build, with every licence notice inside (writes the `.dmg` to `apps/desktop/src-tauri/target/release/bundle/dmg/`):

```bash
npm run release -w apps/desktop
```

Tests. The Rust ones need the window built first (`npm run build -w apps/desktop`):

```bash
npm test && (cd apps/desktop/src-tauri && cargo test)
```

## What you can do

- **Make an app.** Start blank, start from a ready-made app, or build from components: choose the parts and Matter joins up the ones that fit. Or say what you want to keep track of. Each app keeps its own data.
- **Edit it.** In **Edit**, add, move, copy, replace and remove blocks on the app itself, try it, then save or discard. Compose is the same draft as a canvas of connections: every port shows what it carries, and one that can't work is refused with the reason.
- **Find anything.** ⌘K searches your apps, blocks and every action on the screen you're on.
- **Make a block.** In the workshop, build one from other blocks or from a little JavaScript, say what goes in and out, try it, test it and save a version. Or select blocks in Compose and choose **Make a component from…**. Code runs sealed off, with no access to your files, the web or your data.
- **Share a block.** Export it as a file. Opening one in Catalogue shows what's inside, what it will ask for and its test results before anything is installed. See [docs/packages](docs/packages/README.md).
- **Ask a model.** The Ask a Model block sends the text you connect to it, when you press its button, with your own key. The key stays in the macOS Keychain.
- **Keep data.** Lists have typed fields, forms, search, filters, sorting and migrations between versions. See [docs/data/SCHEMAS.md](docs/data/SCHEMAS.md).
- **Stay in charge of access.** A block that reads files, loads a web address or remembers something asks first, in a system dialog that names exactly what. Installing a block never gives it access.
- **Go back.** Every saved layout is kept. Restore any of them, or a backup. Backups run once a day and the last seven are kept.

Your data is in `~/Library/Application Support/dev.matter.community/`. [docs/PRIVACY.md](docs/PRIVACY.md) lists everything that can leave your Mac.

## Layout

| Path | What |
|---|---|
| `packages/protocol` | Graph and manifest contracts, validation, digests |
| `packages/runtime` | Patches, previews, commits, rollback, the execution session, components, the sandbox and the generic block library |
| `apps/desktop/src` | The interface: blocks, Edit, Compose, Data, History, Catalogue, the workshop |
| `apps/desktop/src-tauri` | The Rust host: SQLite, files, grants, the web, the model connection, backups |
| `examples/components` | Components as folders, the ones the ready-made apps use |
| `docs/` | Design decisions, data, runtime, the package format, privacy |

Blocks run in an execution session that owns ordering, validation, limits and authority ([ADR 013](docs/adr/013-functional-runtime.md), [writing a block](docs/runtime/BLOCKS.md)). To build something on top, start with [docs/EXTENDING.md](docs/EXTENDING.md).

Three rules hold the design together: only a person commits changes; code in a package can compute but never holds access; and the core never depends on an app or template ([all decisions](docs/adr/README.md)).
