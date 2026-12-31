# Queries, pages and totals

One set of rules, implemented twice: `packages/runtime/src/query.ts` (the in-memory host the tests use) and the `query_records` section of `apps/desktop/src-tauri/src/db.rs` (SQLite). `packages/protocol/fixtures/query-cases.json` runs through both and they must give the same answers. Change one, change the fixture, change the other.

## A query

```ts
{ filter?: [{ field, op, value }], sort?: [{ field, desc? }], search?: { fields, term },
  summarize?: [field], limit?: number, offset?: number }
```

Limits (`QUERY_LIMITS`, the same constants in Rust): 8 filters, 3 sorts, 8 search fields, a 200-character term, 8 summarized fields, pages of at most 500 (100 by default).

- **Empty** means null, missing, `""` or `[]`. `empty` / `notEmpty` test exactly that.
- `eq` / `ne` compare one value. `lt`, `lte`, `gt`, `gte` compare a number with a number or text with text; anything else is refused, not guessed.
- `contains` looks in a list, or for text inside text. Text matching ignores ASCII case only (what SQLite's `lower()` does).
- `search` looks for the term in text fields only.
- **Order:** empty values sort last in both directions; yes/no sorts no before yes; ties break by creation time, then id. `createdAt` and `updatedAt` are sortable. Lists and objects aren't.
- `summarize` returns `{ count, sum, min, max }` per field over **every match**, not the page. A field with no numbers gives `count: 0` and nulls.
- A field the collection's schema doesn't have, or a refused combination, fails the whole query with `INVALID` and says why.

## A dataset

What a query port carries:

```ts
{ collection: { owner, id, schema }, records, total, offset?, fields?, incomplete?, summary? }
```

- `total` is every match; `records` is the page starting at `offset`.
- `isComplete(ds)` is true only when nothing was skipped: no offset, no `incomplete`, and `records.length === total`.
- `incomplete: true` means a transform worked on a slice. Filter sets it when its input wasn't complete. Its `records` and `total` then describe only what it saw.

## Whole or part

Blocks that answer about a collection refuse to answer from part of it:

| Block | Complete dataset | A page from Collection Query 1.1.0 | Anything `incomplete` |
|---|---|---|---|
| Count | `total` | `total` (the host counted) | fails `PARTIAL_RESULT` |
| Number Summary | from the host's `summary`, else local | from `summary` (configure `summarize`) | fails `PARTIAL_RESULT` |
| Collection Lookup | searches the records | fails if it isn't on the page | fails |
| Collection Table | sorts locally | sorting off, says so; pages | shows "only part was looked at" |

The fix in every case is the same: say it in Collection Query 1.1.0 (filter, search, `where`, `summarize`), where the host sees every match.

## Collection Query 1.1.0

`collectionId`, fixed `filter`, `sort`, `searchFields`, `pageSize`, `summarize`, and inputs:

- `search` (text): the term for `searchFields`. Empty means no search.
- `where` (a value): adds `whereField whereOp value` to the filter. Empty means no extra filter.
- `page` (an event, a number): which page. A new search or `where` goes back to page 0. If deletions leave the page past the end, it moves to the last page that exists.

1.0.0 is unchanged: its first 500 records in creation order, and its `total` counts them all.

## Empty, not created yet, not allowed

- A collection with no records: an empty dataset, `total: 0`; Count says 0, Number Summary says nothing (null).
- A collection that doesn't exist yet: the host answers `COLLECTION_UNINITIALIZED`, **after** the grant check, so only a block allowed to read it learns that. The block's output is unset ("no data yet"), not failed, and the session logs it as info.
- Not allowed: `GRANT_MISSING`, logged as denied; the output fails.

## Scheduling

Reads and other async work go through `ctx.task(key, work, done)`:

- At most `RUNTIME_LIMITS.concurrentTasks` run at once; up to `queuedTasks` (256) wait. Past that a task is refused with `TOO_MUCH_WORK`, in the diagnostics.
- A newer task with the same key replaces the older one, whether it's running (aborted, its reply dropped) or waiting (removed). The latest refresh is never the one dropped.
- Waiting work starts oldest first, except that blocks feeding what's on screen go first (`session.focus(instances)`); every fourth start takes the oldest anyway, so nothing waits forever.
- A disposed session starts nothing it queued, and replies for a replaced revision are ignored.
- `session.stats()` gives `{ running, waiting }`.
