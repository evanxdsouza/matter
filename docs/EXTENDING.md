# Building on Matter

Matter is a whole app by itself. Another build can add to it without changing it. There are two small interfaces for that, one in the window and one in the host. Both are empty in this repository's own app, so nothing here depends on anyone filling them.

## In the window: `Edition`

`apps/desktop/src/edition.ts`. Pass one to `App`:

```tsx
<App templates={templates} edition={mine} />
```

| Part | What it adds |
|---|---|
| `start` | One more way to make an app, beside the ones that are always there |
| `hasModel` | This build's host answers `ai.generate`. Without it, blocks that ask a model aren't offered |
| `useWorkspace(tools)` | A tab, a tool button, a page and a side panel in an open app. `tools` has the app's saved version, its live session, and ways to move between pages and say what happened |
| `useHistory(tools)` | Something under each version in History |

Start from `community`, the empty one. Both `use…` functions are React hooks, so an edition is one constant object for the life of the app.

An edition gets no extra authority. It saves with the same calls the app's own pages use, and those end at the host.

## In the host: `Edition` and `Host`

`apps/desktop/src-tauri/src/lib.rs`. A build is its own small crate that depends on `matter_desktop_lib` and calls:

```rust
matter_desktop_lib::run(tauri::generate_context!(), edition)
```

| Part | What it adds |
|---|---|
| `commands`, `handler` | More commands the window can call. The handler is asked first, so don't reuse one of the host's names |
| `generate` | The answer to `ai.generate`. It runs only after the host has checked that the block holds that grant |

From a command, `State<Host>` gives four things:

- `race(id, work)` runs something until it's done or the person cancels it.
- `check_change(change)` does a whole change (packages, data models, lists and the new graph) inside one transaction, reports what it would do and need, and rolls it back.
- `apply_change(app, change, seal)` does it again and keeps it, if nothing moved since the check. New access is asked for in the host's own dialog, in the host's own words. There is no way past that dialog.
- `past_changes(app_id)` lists changes saved that way.

The database, the grants and the dialog stay private to the host. The grant rules are in [HOST_API.md](data/HOST_API.md).

## In your own code: the packages

`@matter/protocol` and `@matter/runtime` don't need the desktop app. Useful parts for a tool that changes apps:

- `applyPatch`, `previewProposal`, `commitProposal`, `rollback`: edit a graph, see what it needs, save it against the version it was made for.
- `validateGraph`, `validatePackage`: what's wrong with an app or a component.
- `createSession` and `createInterpreter`: run an app or a component with a host you supply.
- `runComponentTests` and `recordedHost`: run a component's tests with recorded answers and nothing real behind them.

`packages/runtime/test/headless.test.ts` runs an app this way with no window at all.
