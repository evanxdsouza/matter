# Writing a trusted built-in block

If it can be made from existing blocks or a pure function, make a [component](../packages/README.md) instead; it needs no change to Matter. Write a built-in only for a new kind of access or a view the component nodes can't draw.

Blocks that ship inside Matter are a manifest (the contract) plus an implementation (the behaviour), and optionally a React view. The session runs the implementation; the view only draws. Architecture: [ADR 013](../adr/013-functional-runtime.md).

## 1. The manifest

Add it to `packages/runtime/src/library.json` (generic blocks) or `apps/desktop/src/blocks/kit.json` (a kit's blocks). Both files are read by the renderer and, through `include_str!`, by the host, so the host checks your block like any installed package.

```json
{
  "apiVersion": "matter/v1", "id": "matter.distinct", "version": "1.0.0", "kind": "transform",
  "title": "Distinct Values", "description": "The different values of one field.",
  "ports": {
    "inputs": { "records": { "type": "query", "schema": "matter.record@1" } },
    "outputs": { "count": { "type": "value", "schema": "matter.number@1" } }
  },
  "configSchema": { "type": "object", "additionalProperties": false, "required": ["field"],
    "properties": { "field": { "type": "string", "pattern": "^[a-zA-Z][a-zA-Z0-9_]{0,63}$" } } },
  "entry": { "type": "builtin", "handler": "distinct" }
}
```

- Pick the port kind by meaning: `value` for current state, `query` for a set of records, `event` for "this happened", `action` for "please do this and tell me how it went".
- Records use `matter.record@1`. Narrow an output with `"from": "input:records"` (it carries what came in) or `"from": "config:collectionId"` (it carries that collection's family).
- A block that reads or writes a collection declares `collection.read` / `collection.write` and a `collectionId` setting. Add `"data": { "collections": { "collectionId": "family@1" } }` if it only works with one family.
- Inputs a person sets (typed values, picks, pages) are `viewOutputs`; anything that writes should take an `enabled` input and leave the decision to a person's press. See [STATE.md](STATE.md) and [QUERIES.md](QUERIES.md).
- Once shipped, a version never changes. Change behaviour or ports? Ship `1.1.0` next to `1.0.0` and let Compose offer the upgrade.

## 2. The implementation

Register it under `builtin:<handler>`: generic blocks in `libraryImplementations` (`packages/runtime/src/library.ts`, or `general.ts` for those that have nothing to do with lists), kit blocks in `apps/desktop/src/runtime.ts`.

```ts
["builtin:distinct", {
  compute: ({ records }, ctx) => {
    const ds = records as Dataset;
    const field = String(ctx.config.field);
    return { count: new Set(ds.records.map((r) => JSON.stringify(r.values[field] ?? null))).size };
  },
}],
```

- Prefer `compute`: it gets only ready inputs, and the session handles `unset`, `loading` and `failed` for you. List inputs that may stay unset in `optional`.
- Reading your collection: `collectionSource("records")` loads it on start and after each committed change. For anything else, use `ctx.data` (your configured collection only) inside `ctx.task(key, work, done)` so stale replies and disposal are handled.
- Files, the web, kept state and the model: `ctx.host(operation, args, signal)`, inside `ctx.task`. Declare the capability; the host checks it against its own copy of the graph. Examples: `packages/runtime/src/general.ts`. A new operation also needs a handler and a scope in `src-tauri/src/broker.rs` and a line in `describe`.
- Actions: implement `perform(ctx, port, payload, meta, signal)` and return an `ActionResult`. Write only through `ctx.data`. Don't retry. Anything destructive should check `meta.source === "user"` and have its view ask first.
- Views that let a person set an output list those ports in `viewOutputs` and call `session.dispatch`. Anything else a view wants to change is not its job.
- Throwing fails your block with that message; the rest of the app keeps running. `ctx.log` codes and messages, never record contents.

## 3. The view (optional)

A React component taking `BlockProps` (`instanceId`, `title`, `config`, `session`, `host`). Read with `useInput(session, instanceId, port)`, re-render with `useBlock`, report input with `session.dispatch` or `session.invoke`. Map it from the handler name in `AppView.tsx` (kit views) or `genericViews` (`apps/desktop/src/blocks/Generic.tsx`). A block with no view gets the inspector card.

## 4. Tests

Run it headless: `packages/runtime/test/kit.ts` gives you a graph builder and `start(world, graph)` over the in-memory host in `fake-host.ts`. Test the failure cases (missing field, wrong family, denied write), and switch your guard off once to see a test fail.

# How v1 declarative blocks run on the same engine

A declarative entry (`{ "type": "declarative", "view": "table:title,date" }`) resolves to the implementation `declarative:<view kind>`, the same lookup as `builtin:<handler>`. Since Phase 11 `declarative:table` loads its collection in the session and publishes `records` when the manifest declares that output; its view draws what the session holds.

`table` is the only v1 declarative view and no more are planned: a v2 component's `ui` does that job ([ADR 015](../adr/015-blocks-and-clay.md)).
