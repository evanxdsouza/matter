# Phase 11 plan: interactive applications and runtime hardening

Written before any Phase 11 code, from `cfa424f` (Phase 10 plus the "Loading…" fix). Baseline, run on 2026-12-31: both type checks clean, `npx vitest run` 158 passed, `cargo test` 82 passed.

## 1. Existing architecture

```
protocol   manifests, graphs (validateGraph, effectiveContracts), schemas (matter/schema/v1),
           payload contracts (validatePayload), digests
runtime    patches → proposals → revisions (compare-and-set), host grant keys (access.ts),
           execution session (session.ts), generic block library (library.json + library.ts)
desktop    host adapter over Tauri invoke, one live session per revision (runtime.ts, App.tsx),
           views that draw session state (blocks/), Compose (draft = head + patch ops), Data tab,
           assistant loop (agent.ts; the host owns the model call and the tool list)
host       SQLite, one writer; revisions, grants + @scope/@bind keys, schema registry, explicit
           collections, generic records with optimistic versions, bounded queries, migrations
           with fingerprints, `matter:changed` after every committed write
```

How the pieces meet today:

- **Graph revisions.** A draft is `applyPatch(head, ops)`. Saving builds a proposal, previews it (validation, grants the new graph needs, host-style access keys), and commits it with an approval bound to the proposal digest. The host re-derives `@scope:` and `@bind:` keys from the graph and asks natively for anything new.
- **Execution sessions.** One live session per revision (`createSession`). Topological recompute on a microtask, a FIFO event queue, `ctx.task` for async work keyed per block, limits from `RUNTIME_LIMITS`. Compose's inspector shows the saved revision's session; drafts never run.
- **Manifests and schemas.** Ports are `value | query | event | action` with a contract (`name@major`). `matter.record@1` is narrowed by `from: config:… | input:…`. Every delivery that changes contract is checked by `validatePayload`, records against their exact pinned schema.
- **Scoped grants and bindings.** Every block call names `appId + instanceId`; the host checks the instance is in the head graph, holds `instance:capability`, its `@scope:` key matches what was approved, and resolves bindings. `ctx.data` in the session only reaches the block's configured collection.
- **Migrations.** Preview → native approval → backup → all-or-nothing apply, refused if the fingerprint of records changed since the preview.

## 2. Confirmed shortcomings

Each was reproduced by reading the code or with a throwaway test against `cfa424f`.

| # | Where | What goes wrong |
|---|---|---|
| S1 | `library.ts` `collectionSource` | Reads at most 500 records (`limit`). Filter, Sort, Count and Number Summary then work on that slice. Filter sets `total` to what it kept, so a count of 500 out of 2 400 looks exact. |
| S2 | `db.rs` `query_records`, fake host | No search, no aggregation: totals over thousands of records can only be computed from a 500-record slice. |
| S3 | `db.rs` vs `library.ts` | Empty values sort first in the host (SQLite NULL order) and last in the Sort block. `empty` means NULL in the host and null/""/[] in the Filter block. Pushing a filter down would change results. |
| S4 | `session.ts` `ctx.task` | `node.tasks.get(key)?.abort()` runs before the capacity check. When 16 tasks are in flight the old task is aborted and the new one refused: the latest refresh is lost and the block keeps stale data. Aborted tasks still count against capacity until their promise settles. No queue, no fairness. |
| S5 | `session.ts` `flush` | Events are validated only against the producer's contract. A Table of generic records feeding an event input that expects `crm.contact@1` delivers assignments to the handler. |
| S6 | `contracts.ts` `validatePayload` | Size is `JSON.stringify(...).length` (UTF-16 code units), not bytes. 600 000 characters of non-ASCII text pass a 1 MB limit at 1.8 MB. |
| S7 | `library.ts` `follow` | When the records behind a selection fail (grant revoked, collection deleted), Selected Record and Record Selector keep publishing the last record, which Update Record will then try to write. |
| S8 | `contracts.ts` | A projected record whose `values` hold fields outside `fields` passes validation. |
| S9 | Collection that doesn't exist yet | `NOT_FOUND`, shown as a failure, same code as a typo. Can't be told apart from an inaccessible collection without reading the message. |
| S10 | `commit.ts` `build` | A proposal that adds a block whose package isn't installed passes preview with only a `PACKAGE_UNRESOLVED` warning. A hallucinated block id from the assistant would be approvable. |
| S11 | Kit views (`Notes`, `Tasks`, `Sources`), `Declarative.tsx` | Each reads through `useRecords` as well as the session: two reads per change. Notes' `notes` output is every note, not the selected source's. Declarative tables publish nothing. |
| S12 | Create / Update Record 1.0.0 | Write only values fixed in config. Nothing a person types at runtime can reach a record. |
| S13 | Compose | Drafts don't run. Palette is an unsorted list. Settings for lists are raw JSON. No redo. No field pickers. |
| S14 | Layout | Four fixed regions, stacked panels. No sizes, collapsing, visibility or narrow-window behaviour. |

## 3. Proposed changes

Nothing that works is rewritten. Every behaviour change to a block is a new manifest version beside the old one; 1.0.0 contracts stay byte-for-byte.

### 3.1 Queries (Part A §2)

- **Dataset envelope** gains optional, documented fields: `offset` (first record's position), `incomplete: true` (a transform worked on fewer records than exist, so its records and `total` describe only what it saw), and `summary` (per numeric field: `count`, `sum`, `min`, `max`, computed by the host over the whole filtered set). A dataset is **complete** when `offset` is 0, `records.length === total` and it isn't `incomplete`.
- **One query semantics, written once in TS** (`packages/runtime/src/query.ts`: filter ops, search, null-last ordering, summaries) and **mirrored in Rust** (`query_records`), both run against one fixture, `packages/protocol/fixtures/query-cases.json`. Empty means null, missing, `""` or `[]` everywhere; empty values sort last in both directions; ties break on creation order then id, so pages are stable.
- **`matter.collection-query@1.1.0`**: filters, sorts and a search over chosen fields pushed down to the host; dynamic `search` and `where` value inputs; `pageSize` 1–500; a `page` event input; a host summary of chosen number fields. Its dataset says which page it is.
- **Transforms on partial input say so.** Filter and Sort on an incomplete dataset mark the result `incomplete`. Count publishes `total` when nothing was dropped client-side (exact even for a page) and fails with `PARTIAL_RESULT` otherwise. Number Summary uses the host summary when present, computes locally on a complete dataset, and fails with `PARTIAL_RESULT` on anything else. This is an implementation fix for 1.0.0 too: their contracts didn't promise to count a slice, and a wrong number is worse than a stated refusal.
- **Uninitialized collections**: the host answers `COLLECTION_UNINITIALIZED` (after the grant check, so an unauthorised caller still gets `GRANT_MISSING`). The source shows "no records yet" and leaves its output unset instead of failed.
- **Stale replies** stay dropped by task key; the new scheduler (3.2) guarantees the latest request runs.

### 3.2 Scheduling (Part A §3)

`ctx.task` goes through a session scheduler:

- capacity `RUNTIME_LIMITS.concurrentTasks` counts work in flight, including superseded work whose host call hasn't returned yet, so the bound is real;
- over capacity, the task waits in a queue; a newer task with the same `(block, key)` replaces the queued one (coalescing), so the queue never holds more than one entry per key and the latest request always runs;
- a running task with the same key is aborted (its reply dropped) and the new one queued behind capacity: superseding never loses the refresh;
- the queue is ordered by priority then age. Blocks that are placed in the layout, or feed one, are "relevant" (`session.focus`), and every fourth start takes the oldest entry regardless, so nothing starves;
- dispose clears the queue; a disposed session starts nothing; late completions are dropped by revision and abort as before;
- `session.stats()` reports running and queued work; a block whose task waited logs `TASK_QUEUED` once.

### 3.3 Boundaries (Part A §4)

- Events are validated against the **receiving** port's effective contract at delivery (S5), like values already are.
- Payload size is the UTF-8 byte length (S6).
- Projected records may only hold the fields they name (S8); Update Record refuses projected records on every path.
- Selections fail when their records fail (S7); on a partial (paged) dataset a pick that isn't on this page is kept, not nulled, because absence from a page isn't absence from the collection. Writes still carry the version, so a stale pick can't overwrite.
- A proposal can't add a block whose package isn't installed (S10).

### 3.4 Lifecycle (Part A §5)

- Kit views read what the session loaded (`session.shown`) instead of reading again; writes still go through the host and the change notice reloads the session. One read per change.
- `matter.notes@1.2.0` (handler `notesBySource`): the `notes` output follows the selected source, as its view does. 1.1.0 keeps its behaviour; the research template moves to 1.2.0, existing apps keep theirs until upgraded in Compose.
- `declarative:table` becomes a collection source: it loads in the session, refreshes on change, and publishes `records` if the package's manifest declares that output. Published registry manifests are untouched.

### 3.5 Interactive blocks (Part B)

New built-in contracts: `matter.boolean@1` (fits `matter.value@1`, like numbers), `matter.list@1` (a list of scalars), `matter.values@1` (field → value, for a record that doesn't exist yet).

| Block | Ports | Notes |
|---|---|---|
| Text Input, Text Area, Number Input, Checkbox, Select, Multi-select, Date Input, Search Input | out `value`, `valid` | one implementation (`builtin:input`), configured by kind; `initial`, `default`, `required`, length/range bounds, options; reset; state lives in the session only |
| Form | in `record` (edit mode), `enabled`; out `values`, `valid`, `create` (action → Create Record `submit`), `save` (action → Update Record `save`), `submitted` (event) | fields from a registered schema; types coerced and checked field by field; invalid input never submits; failed submissions keep what was typed; version conflicts are shown, never overwritten; reset and cancel |
| Create Record 1.1.0 | in `submit` (values), `run` (trigger), `values`, `enabled`; out `done`, `ok`, `failed` | values = config defaults ← `values` input ← submitted values |
| Update Record 1.1.0 | in `record`, `values`, `run`, `save` (a full record), `enabled`; out `done`, `ok`, `failed` | `save` writes the record it's given at the version it carries; collection, projection and version checks on every path |
| Record Values | in `v1`…`v6`; out `values` | maps input values to field names, so inputs, constants and transforms can feed a mutation |
| Compare, All Of, Any Of, Not, Condition, Coalesce, Text Transform, Collection Lookup, Record Field | typed value ports | fixed operators, no expressions, bounded work |
| Collection Table 1.1.0, Record List, Metric Card, Progress, Message | | sortable headers and paging (events back to the query), inline edits through Update Record's `save`, empty/loading/error/partial states |
| Button 1.1.0 | adds `enabled` | the runtime refuses a disabled press, not just the view |

### 3.6 Composition (Part C)

- **Draft previews.** Compose starts a `mode: "preview"` session on the draft graph, debounced, through the same host adapter. The host still authorises every read against the *saved* graph's grants, so a new or re-pointed block gets `GRANT_MISSING`, shown as "needs permission — allowed when you save". Previews never write or run actions. A newer draft disposes the older preview; late replies die with it. Discard drops the ops; nothing was written.
- **Editor.** Searchable, categorised palette; per-block compatible connections with one-click connect; contract and capability lines; field pickers from the schema behind a block; schema and collection pickers; list editors instead of JSON (JSON stays under "Advanced"); redo; Graph / Preview toggle.
- **Layout.** Panels gain optional `size`, `collapsed`, `title` and `when` (show only while a boolean output is true). Regions can be resized (sizes saved in `layout.sizes`), stack on narrow windows. New patch op `setPanel`. Old graphs validate unchanged.
- **Interaction state** is written down (`docs/runtime/STATE.md`): what persists, what resets, and why.

### 3.7 Assistant (Part D)

`read_workspace` already sends the whole catalogue, so new blocks appear automatically. The system prompt learns the interactive patterns (in generic words; the "no app words" test still holds), the proposal schema gains `setPanel`, and S10 keeps it from proposing blocks that don't exist. Still two tools, BYOK, no record contents, no actions.

## 4. Implementation order (one commit each)

1. This plan.
2. Queries: shared semantics + fixture, host pushdown, Collection Query 1.1.0, partial handling, uninitialized collections, >2 000-record tests (TS and Rust).
3. Scheduler and boundary fixes (S4–S8, S10) with regression tests.
4. Input blocks, new contracts, interaction-state doc.
5. Form.
6. Create/Update Record 1.1.0, Record Values.
7. Logic and presentation blocks, kit/declarative lifecycle (S11).
8. Draft preview sessions.
9. Compose editor and layout.
10. Assistant.
11. Acceptance applications A–D (TS against the fake host; Rust against the real store).
12. Native smoke test, documentation, PHASES.md, fixes.

## 5. Acceptance criteria

- Every check in §22 of the spec passes and is reported with the real output.
- Queries over 2 500+ records: pages, totals, filters, sorts, search and summaries equal a brute-force computation, in TS and in Rust, from the same fixture.
- Each fix in §2 has a test that fails with the fix switched off (switched off once each and recorded).
- A, B and C are built from a blank graph with patch ops and run on generic blocks only; a test fails if a fixture names a package outside the generic library.
- D: the schema change goes through preview and fingerprinted migration with records intact; the graph change goes through a proposal and a preview session that can't write; declining changes nothing; old revisions stay reachable.
- The native app is built and driven on a throwaway HOME for whatever the environment allows; anything not driven is listed.

## 6. Risks and compatibility

- **Sort order change in the host** (empty last) changes the Data tab's order for empty values. Deliberate: it was inconsistent with the Sort block (Phase 10 limitation). Records are unchanged.
- **Count / Number Summary on a partial dataset now fail** where they used to report a wrong number. Apps in the wild only had ≤500 records per query unless they set `limit`; complete datasets behave as before.
- **Layout schema widening** is additive; the host stores graphs as JSON and doesn't validate layout.
- **New block versions** sit beside old ones; templates move, existing apps don't until upgraded.
- **Previews read real data** under the saved graph's grants, so a preview can show records only to blocks that could already read them.
- **Native dialogs** need a person: the smoke test asks the user to answer them; nothing presses them programmatically.
- **Size.** The spec is large; where a sub-feature is cut, the final report says so instead of shipping a stub.
