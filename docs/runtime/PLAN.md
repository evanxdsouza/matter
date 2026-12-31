# Phase 10 plan: audit and execution architecture

Written before any Phase 10 code, from `ff5097e`. Baseline: 118 TS tests, 73 Rust tests, both green.

## 1. Audit

### Built-in block contracts vs. what the code does

| Block | Declared | Actually happens on `ff5097e` |
|---|---|---|
| `matter.sources@1.0.0` | out `records: query matter.source@1` | **Never emitted.** The component fetches its own list and keeps it in React state. |
| | out `selected: value matter.selection@1` | Emitted on click. |
| | out `file: value matter.fileRef@1` | Emitted on click when the source has a file. |
| `matter.pdf-viewer@1.0.0` | in `file`, out `passage` | Both work. `passage` is emitted with `text: ""` after every page render, so "no quote" and "a quote" share one shape. |
| `matter.notes@1.0.0` | in `source`, `passage` | Work. |
| | out `notes: query matter.note@1` | **Never emitted.** |
| `matter.tasks@1.0.0` | out `tasks: query matter.task@1` | **Never emitted.** |
| `matter.citations@1.0.0` (registry) | no ports | Reads its collection inside React. |
| `matter.source-table@1.0.0`, `docs/packages/*` (declarative) | no ports | Read inside React; never refresh after another block writes. |

None of the record-query outputs exist at runtime. Every block reads data itself in a `useEffect`, reloads only after its *own* writes, and so never sees a write made by another block, the Data tab or a migration until it remounts.

### Behaviour that lives in React

- Fetching (`useRecords`), reloading after writes (`useWrite`), filtering notes by selected source (`Notes`), sorting (`Declarative` table), passage handling (`PdfViewer`): all in components.
- Port wiring is `createBus`: emit/subscribe with replay of the latest value for value/query inputs.

### Bus limitations (`packages/runtime/src/bus.ts`)

- Payloads are never validated (`usePort` casts with a `shortcut:` comment).
- No port states: unset, loading, ready and failed can't be told apart; a query has no envelope.
- Emitting runs listeners synchronously and re-entrantly; the only loop guard is a depth counter that throws inside whatever component emitted.
- Replay is keyed by input, but the latest value is only stored when an emit happens to cross an edge, and nothing is cleared when a graph changes: a new bus is built per graph and old async work isn't cancelled.
- Nothing runs without a mounted component. A block that isn't placed in a panel does nothing.
- No action semantics, no correlation ids, no limits on queue size, concurrent work or action chains.

### Validation gaps

- `validateGraph` checks port kinds and `name@major` equality only. Values travelling through edges are never checked.
- No generic record contract: a block that works with any collection has nowhere to say what it emits, so a "Collection Query on assignments" can only be typed as nothing in particular.
- Collection family conflicts between blocks are checked only on the host, only against collections that already exist, and only for installed packages (below). Two blocks naming the same not-yet-created collection with different families pass.

### Contract resolution inconsistency

- TS: built-in manifests are literals in `builtins.ts`; installed ones arrive through `packages_list` and are merged into a module-level map.
- Rust: `packages::collection_requirements` reads only the `packages` table. Built-in blocks aren't in it, so **no family check ever applies to a built-in block** (Phase 9.1 noted this: "Built-in blocks aren't installed packages; they name their family on every write instead").
- An installed package may claim a key that a built-in already uses; the renderer silently ignores it, the host stores it.
- An installed manifest naming a `builtin` handler Matter doesn't ship renders as "isn't installed", which is false.

### Permission and lifecycle boundaries

- Host side is sound: every block call carries `appId` + `instanceId`; `authorize` checks the grant, the configured collection and the host-derived `@scope:` key. A block can't act as another block.
- The renderer's preview lists `instance:capability` grants only (Phase 9.1 limitation 2). Scope and binding changes appear only in the native dialog.
- Migration approval compares a preview of counts and change lines. An edit that keeps the counts (change a title on a compatible record) passes under the old approval.
- Blocks have no lifecycle: mount = start, unmount = forgotten. Async results can land after an app switch.

## 2. Architecture

```
protocol   manifest (+ port `from`), graph validation (+ effective contracts, family conflicts),
           payload contracts (dataset/record envelopes, built-in port contracts)
runtime    contract registry · implementation registry · session (scheduler, port state,
           async ops, limits, diagnostics) · generic block library (manifests + handlers)
desktop    host adapter (invoke + change events) · React views subscribing to the session ·
           research kit handlers · Compose inspector
host       unified built-in + installed contract lookup · change notices after commit ·
           migration fingerprint
```

### Contracts and implementations

- **Contract registry.** One `PackageIndex` built from built-in manifests (JSON files the host also embeds) plus installed manifests. Installed packages can't take a built-in key (host refuses; renderer reports). The host's `packages::manifest` looks up built-ins first, so family checks, scopes and requirements apply to both alike.
- **Implementation registry.** Handler name → trusted functional implementation (no React). A manifest's `entry.builtin.handler` selects one; `entry.declarative` maps to the fixed declarative implementations. Unknown handler → `ENTRY_UNSUPPORTED`, the block fails visibly, the rest runs.
- **Versions.** Published contracts stay byte-identical. The research blocks get `1.1.0` contracts that add `data.collections` families; `1.0.0` stays registered so existing graphs resolve. The template moves to `1.1.0`. Compose offers an explicit upgrade (a normal proposal: the scope grant changes, so the host asks).

### Port semantics (runtime)

| Kind | State | Delivery |
|---|---|---|
| value | `unset` or `ready` (value may be `null`) | latest replayed to new subscribers; downstream recomputes in topological order once per flush |
| query | `unset` · `loading` · `ready` (dataset envelope) · `failed` | as value; a newer request supersedes an older one (sequence numbers + AbortSignal) |
| event | none retained | FIFO queue, never replayed, carries `{ correlationId, chain }` |
| action | per-instance `idle` · `running` · last result | runs only on an event or an explicit user invoke, one at a time, no automatic retry |

Kinds never convert implicitly. Static compatibility: same kind; schema equal by `name@major`, or one of the documented widenings (`matter.number@1` into `matter.value@1`; a record family into the generic `matter.record@1`; generic into a family when the effective family is proven equal, unproven is a warning and runtime enforces).

### Payloads

- `matter.record@1` on a query port: `{ collection: { owner, id, schema }, records: [{ id, version, values }], total }`, schema exact. On a value or event port: one record plus its collection.
- A record family (`student.assignment@1`) means the same envelopes, restricted to that family.
- Built-in contracts for `matter.selection@1`, `matter.fileRef@1`, `matter.passage@1`, `matter.number@1`, `matter.value@1`, `matter.trigger@1`, `matter.result@1`.
- Validated at publish (every output) and, for family-specific inputs, at delivery. Records are checked against their exact schema document. Invalid payload → output unchanged, block diagnostic, nothing coerced.
- Effective contracts: a port may declare `from: "config:<field>"` (family of that collection) or `from: "input:<port>"` (same as an input). Resolved statically when collection pins are known and at runtime from the dataset.

### Session

`createSession({ graph, packages, implementations, host, mode })`: validates, instantiates every resolvable block in topological order (layout doesn't matter), routes edges, holds port state, schedules flushes on a microtask (coalescing), cancels async work on dispose, rejects work after dispose. Limits: event queue 256, event chain 16, action chain 4, steps per flush 10 000, concurrent async ops 16, payload 1 MB. Diagnostics per block: lifecycle, input/output availability, last run, errors, denials, action results, bounded to the last 20 entries, no record contents.

`mode: "preview"` gives blocks a host adapter whose writes throw and refuses action invocations.

### Host integration

- Every successful block or Data-tab write, migration, collection delete and backup restore emits a `matter://changed` event `{ owner, collection }` (or `{ all: true }`) after the transaction commits, never on failure, never with record values. Sessions re-run queries whose resolved target matches. No polling.
- `records_query` also returns the collection's exact pin, so datasets carry it.
- Migration previews carry a fingerprint (SHA-256 over owner, collection, from, to and every record's id and version). Apply refuses if the fingerprint the person previewed differs from the one at apply time.

### Permissions

- Context host adapters are scoped: an implementation can only reach its own configured collection with the capabilities its manifest declares, through its own instance id. The host re-checks grant + scope on every call.
- Actions refuse a record whose collection isn't the one the action is configured for. A connection carries data, never authority.
- Delete Record never deletes on an event alone: an event arms it, a user's confirm in its view runs it, after re-checking that the session's revision hasn't changed.
- Renderer previews derive the host's `@scope:` and `@bind:` keys (shared fixture with Rust) and describe them in the same words as the native dialog.

## 3. Steps (commit after each)

1. This plan.
2. Protocol: port `from`, payload contracts, compatibility rules, effective contracts, family conflicts, scope derivation + shared fixture.
3. Runtime: session engine, limits, diagnostics, generic block library; headless tests (C, D).
4. Host: built-in contracts in Rust, install collision, change notices, query pin, migration fingerprint; Rust tests (E).
5. Desktop: host adapter, session in Workspace, research kit on the runtime, views for the primitives, Compose inspector and config forms, permission preview, upgrade button, assistant.
6. Acceptance A and B (TS against a schema-checking fake host and Rust against the real store), docs, ADR 013, PHASES.
7. Full verification: both type checks, vitest, build, cargo test; native window where possible.

## 4. Deliberately not done

Declarative block language, user-defined code, AI-generated blocks, distributed execution, polling, any change to the revision engine or package pinning beyond what is listed above.
