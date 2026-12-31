# ADR 013: Blocks run in an execution session, and the graph decides what happens

Status: accepted (Phase 10)

## Context

Up to Phase 9.1 a graph described layout and wiring, but nothing executed it. Blocks were React components that loaded their own data and pushed values through an in-memory bus with no validation, no ordering and no limits. Sources, Notes and Tasks declared query outputs they never emitted. Built-in blocks lived in a TypeScript literal the host couldn't see, so the host's family checks skipped them. Nothing could run without React, and a reactive loop would have run until the stack gave out.

## Decision

**Invariant: an app's behaviour is its graph, executed by a session that owns ordering, validation, limits and authority. Views only draw what the session holds and report what a person did.**

### Unified contract resolution

- One contract per `id@x.y.z`, wherever it comes from. Built-in manifests are JSON files (`packages/runtime/src/library.json`, `apps/desktop/src/blocks/kit.json`) read by both the renderer (`builtins.ts`) and the host (`packages.rs`, `include_str!`). Installed packages come from the `packages` table. The host's `packages::manifest` looks in both, built in first.
- Built in doesn't mean exempt: the same `data.collections` family checks, grant scopes and payload validation apply.
- An installed package can't use a built-in key (`VERSION_CONFLICT`), and the renderer skips one if it somehow appears.
- Contracts never change in place. The reading kit's 1.0.0 manifests stay byte-for-byte; 1.1.0 adds the collection family. Moving a block is an explicit upgrade in Compose, never a silent swap.
- Implementations are a separate registry (`ImplementationIndex`, keyed `builtin:<handler>` or `declarative:<view kind>`). A manifest without an implementation is `ENTRY_UNSUPPORTED`; an unknown package is `PACKAGE_UNRESOLVED`. Either one fails that block only.

### Execution contract

A trusted block implements `BlockImplementation` (`packages/runtime/src/session.ts`): `compute` (a pure transform of ready inputs), or the lifecycle hooks `start`, `update`, `event`, `view`, `perform`, `invalidate`, `dispose`. It gets a `BlockContext` scoped to itself: its config, its manifest, `data` (its own configured collection only, through the host), schema lookup, `input`, `publish`, `emit`, `request`, `task`, `show`, `log`. It never sees another block, the graph, or the host adapter.

### Lifecycle

Per block: `initialising → idle | running | loading | ready | failed → disposed`. `failed` carries the reason, and the next successful publish clears it. Disposal aborts every task, rejects further dispatches with `CANCELLED`, and calls `dispose`.

### Scheduling

- Value and query changes mark consumers dirty; a flush runs on a microtask, so many changes in one tick become one pass.
- Each pass recomputes dirty blocks in topological order, ties broken alphabetically, so the same graph always runs the same way. A cycle among value and query edges is refused when the session starts.
- Events go through one FIFO queue, delivered after the value pass that produced them. They are never replayed to late listeners. Values and queries replay their current state.
- Async work goes through `ctx.task(key, work, done)`: a newer task with the same key aborts the older one, and a reply that arrives after a newer one, after disposal, or for a replaced revision is dropped.
- Opening an app runs `start` and pure transforms only. No action runs because an app opened.

### Port semantics

| Kind | Carries | Delivery |
|---|---|---|
| `value` | current state, may be an explicit `null` | replayed to late subscribers; `unset` until produced |
| `query` | a dataset: collection `{owner, id, schema}`, records `{id, version, values}`, `total`, optional `fields` | replayed; `loading`/`failed` propagate downstream |
| `event` | something happened, with a payload | queued, delivered once, never replayed |
| `action` | a request with a trigger payload, returning an `ActionResult` | one performer per caller (`ACTION_FAN_OUT`); one request at a time per block (`BUSY`) |

`matter.record@1` is the generic record contract. A port narrows it with `from: "config:<field>"` (the family of the collection that setting names) or `from: "input:<port>"` (whatever arrives there). `effectiveContracts` works this out from the graph, so a Filter after a query of assignments carries assignments.

### Payload validation

`validatePayload` in `packages/protocol/src/contracts.ts` checks every delivery against the receiving port's effective contract: size (1 MB of JSON), the built-in contract schemas, dataset and record shape, the schema family, and each record against its exact pinned schema (projected records relax `required`). A rejected payload is logged on the receiving block as `CONNECTION_REJECTED` and goes no further. Records that fail their own schema (flagged by an old migration) are left out by the collection source with a `RECORDS_LEFT_OUT` note.

### Reactive invalidation

The host emits `matter:changed` with `{owner, collection}` after a write commits, and `{all: true}` after a restore or an app deletion. It names collections, never records, and never fires for a failed write. The desktop refreshes its schema cache, then calls `session.invalidate`; every block whose configured collection resolves to that target reloads. No polling. Apps sharing a collection through a binding all refresh.

### Action authorisation

- A connection carries data, not authority. A write block writes only its own configured collection; a record from elsewhere is refused (`WRONG_COLLECTION`), as is a projected one (`PROJECTED`).
- The host checks every call against the instance's grant and its `@scope:` key, so removing a grant or re-pointing a block stops access on the next call.
- Delete runs only on a person's confirm in the Delete Record block itself (`meta.source === "user"`); a chain of blocks gets `CONFIRMATION_REQUIRED`.
- Failed actions aren't retried. Results go to the caller and out of the block's `done` event.
- Preview sessions (`mode: "preview"`) refuse every action (`PREVIEW`), and a block's `ctx.data` refuses every write in preview too, so a block that writes outside `perform` still can't.

### Errors

Host errors keep their code (`GRANT_MISSING`, `VERSION_CONFLICT`, `INVALID`, …). A throwing hook fails its block, logs the message, and leaves the rest of the app running. Logs hold codes and messages, never record contents, and keep the last 20 entries per block.

### Limits (`RUNTIME_LIMITS`)

256 queued events, event chains 16 deep, action chains 4 deep, 10 000 steps per flush, 16 concurrent tasks, 20 actions a second. Hitting one fails the offending step with a code (`EVENT_QUEUE_FULL`, `EVENT_CHAIN_LIMIT`, `ACTION_CHAIN_LIMIT`, `TOO_MUCH_WORK`, `ACTION_RATE_LIMIT`, `RUNAWAY`) instead of hanging the window.

### Headless

`createSession` takes a graph, a package index, an implementation index and a `HostAdapter`. Nothing in `packages/runtime` imports React or Tauri; `packages/runtime/test/headless.test.ts` runs whole apps against an in-memory host.

### Revision activation

One live session per revision. Saving, restoring or switching apps disposes the old session before the new one starts; late replies for the old revision are dropped. Compose edits a draft, which never runs; its inspector shows the saved revision's live state and says so.

## Consequences

- Any app built from the generic library runs with no app-specific code: the student planner and the CRM in `tests/fixtures/apps.json` share every block.
- Built-in views still run in the same page as the shell (Phase 9.1 limitation 4). The session limits what a block's implementation can do through its context; it doesn't sandbox renderer code.
- Declarative entries resolve to the same session; see [docs/runtime/BLOCKS.md](../runtime/BLOCKS.md).
