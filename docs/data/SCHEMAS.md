# Schemas, collections and queries

Reference for `matter/schema/v1`. The source of truth is `packages/protocol/src/data.ts` (renderer) and `apps/desktop/src-tauri/src/schemas.rs` (host); the shared cases in `packages/protocol/fixtures/data-cases.json` keep them in step.

## A schema document

```json
{
  "apiVersion": "matter/schema/v1",
  "id": "student.assignment",
  "version": "1.0.0",
  "title": "Assignment",
  "description": "Optional.",
  "definition": {
    "type": "object",
    "required": ["title", "completed"],
    "additionalProperties": false,
    "properties": {
      "title":     { "type": "string", "minLength": 1, "maxLength": 200 },
      "deadline":  { "type": ["string", "null"], "format": "date" },
      "completed": { "type": "boolean", "default": false },
      "weight":    { "type": ["number", "null"], "minimum": 0, "maximum": 1 },
      "kind":      { "type": ["string", "null"], "enum": ["exam", "essay"] },
      "tags":      { "type": "array", "items": { "type": "string" }, "maxItems": 20 }
    }
  }
}
```

- `id` is dotted lowercase (`a.b`, at least two parts). `version` is exactly `x.y.z`.
- `definition` must be an object at the root. No other top-level keys are allowed.

## Allowed keywords

| On | Keywords |
|---|---|
| any field | `type`, `title`, `description`, `default` |
| `string` | `enum`, `minLength`, `maxLength`, `format` |
| `integer`, `number` | `enum`, `minimum`, `maximum` |
| `array` | `items` (required), `minItems`, `maxItems` |
| `object` | `properties`, `required`, `additionalProperties` (true/false only) |

- `type` is one of `string`, `integer`, `number`, `boolean`, `array`, `object`, or a pair `[T, "null"]` for a nullable field.
- `format` is one of:
  - `date`: `YYYY-MM-DD`, checked against the real calendar (leap years included).
  - `date-time`: `YYYY-MM-DDTHH:MM[:SS[.fraction]]`, optionally followed by `Z` or `±HH:MM`. A date-time without a zone is allowed and means local time; Matter doesn't convert it.
  - `record-ref`, `asset-ref`: an id of 1–128 characters from `A-Z a-z 0-9 . _ : -`.
- Field names start with a letter and use letters, digits and `_`.
- A `default` must itself be valid for its field. The host fills missing fields with their defaults when a record is created (by any caller: form, block, package or import) and when a collection migrates, then validates the result. A value that was sent is kept even when it's `false`, `0`, `""` or `null`. Defaults fill inside objects that are present; a missing object without its own default stays missing. Updates are not re-filled: an update replaces the record as sent.
- Anything else (`$ref`, `pattern`, `oneOf`, `allOf`, `if`, unknown formats, `min > max`) is refused with the path that caused it.

`additionalProperties` left out means extra fields are kept. The built-in `matter.*` schemas do that so old records stay valid.

## Limits

| What | Limit |
|---|---|
| Schema document | 64 KB, nesting depth 8, 256 fields and sub-fields, 100 enum values |
| Record | 256 KB as JSON, 10,000 items per list |
| Query | 8 filters, 3 sorts, 1–500 rows per page (default 100) |
| Package | 16 provided schemas, 32 required families, 256 KB manifest |

## References and ownership

- **Exact:** `student.assignment@1.0.0`. Collections pin one of these.
- **Family:** `student.assignment@1`. Ports and package requirements name families; any `1.y.z` satisfies them.
- **Owners:** `matter.*` is Matter's. A package `acme.crm` may register `acme.crm` and `acme.crm.*`. The person ("user") owns everything else. All versions of one id have the same owner.
- A version is immutable. Re-registering identical content is accepted and changes nothing. Different content under an existing version is `VERSION_CONFLICT`.
- A version can't be deleted while a collection pins it, and `matter.*` can't be deleted at all.

## Collections

`{ id, name, schema, records, flagged, createdAt, updatedAt, boundTo }`. The id is fixed; the name can change. `flagged` counts records that no longer fit (see [MIGRATION.md](MIGRATION.md)). `boundTo` is set when the collection is another app's, shared in through a binding.

Deleting a collection asks natively, makes a backup first, and is refused while a block in the app shows it or another app binds to it.

## Queries

```json
{ "filter": [{ "field": "completed", "op": "eq", "value": false }],
  "sort": [{ "field": "deadline" }, { "field": "createdAt", "desc": true }],
  "limit": 25, "offset": 0 }
```

| op | Meaning |
|---|---|
| `eq`, `ne` | equal, not equal |
| `lt`, `lte`, `gt`, `gte` | compares numbers numerically, text and dates as text (ISO dates sort correctly) |
| `contains` | on a list: has this item. On text: contains it, ignoring case |
| `empty` | `value: true` matches missing or null; `false` the opposite. An empty text or list is a value, not empty |

Fields must exist in the collection's schema; `createdAt` and `updatedAt` can be sorted on too. Unknown keys in a query are refused. The answer is `{ records, total }`, where `total` ignores paging.

## References

A reference field holds an **identifier**, not a validated relationship.

| Format | What the host checks | Dangling (target gone or never existed) |
|---|---|---|
| `asset-ref` | Well-formed id, and on every create, update and migration the writing app must already be able to open that file: a record it can reach (its own, or through an approved binding) holds it in an `asset-ref` field. Defaults and migration-filled values get the same check. Host imports are the one exception, since the host just stored that file. | Stays in the record. Opening it fails with `NOT_FOUND`. |
| `record-ref` | Well-formed id only. It says nothing about which collection or app it points to, and grants no access to anything. | Allowed. Readers must treat it as possibly stale. |

Knowing an id is never permission: `asset_read` checks reachability, and nothing reads through a `record-ref`.

**Not built yet**, and the planned shape:
- *Target-aware references*: `{ "format": "record-ref", "target": "acme.task@1" }` naming a schema family, checked at write time against a collection the app can reach.
- *Referential integrity*: on write, the target record must exist in a reachable collection; on read, missing targets reported, not hidden.
- *Deletion policy* per field: `restrict` (refuse deleting a referenced record), `nullify`, or `keep` (today's behaviour). Cascading deletes are out of scope.
- These would be new schema keywords, so both validators and the shared fixture file change together.

## Migrations

`preview` compares a collection's records with a target version of the same id: `{ from, to, compatible, incompatible: [{id, problems}], changes, canProceed }`. A record counts as incompatible if it doesn't validate after defaults, or if a filled-in file reference isn't one the app can open. Applying needs `canProceed`, the `from` you previewed, a native confirmation, and makes a backup. It re-plans inside its transaction and goes ahead only if the plan equals the preview the dialog showed; otherwise `VERSION_CONFLICT`, nothing changed. It fills the target's defaults and re-pins the collection in one transaction. Moving to a different schema id isn't a migration and is refused, and so is a move to another major version while an installed package's block expects the current family.
