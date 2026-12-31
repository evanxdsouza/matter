# Interaction state, forms and writes

What a person types, ticks and picks, and how it becomes a record. Code: `packages/runtime/src/library.ts`; views: `apps/desktop/src/blocks/Generic.tsx`; tests: `packages/runtime/test/interactive.test.ts`, `logic.test.ts`, `tests/interactive.test.ts`.

## Interaction state

Interaction state is what a person has entered but nobody has saved: an input's text, a form's draft, a table's picked row, the page a list is on, whether a panel is folded.

- It lives in the session, per block. It's never written to the store, never sent to the assistant, never part of a revision. Quit, switch apps or save a new revision and it starts again from the block's settings.
- A block publishes it on its ports like anything else, so it's validated and visible in diagnostics ("a number", "ready"), never as contents.
- Sensitive entries stay that way: nothing auto-saves. A value reaches a collection only through a write block a person set off.

## Inputs

Text Input, Text Area, Number Input, Checkbox, Select, Multi-select, Date Input and Search Input share one handler (`builtin:input`).

| Port | Contract | Meaning |
|---|---|---|
| out `value` | `matter.value@1`, `matter.number@1`, `matter.boolean@1` or `matter.list@1` | the typed value, or the empty value (null, `false`, `[]`) when nothing is entered or the entry doesn't fit |
| out `valid` | `matter.boolean@1` | false when required and empty, or the entry is out of bounds |
| in `reset` | event | back to `initial` |

Settings: `label`, `required`, `initial`, and per kind `minLength`/`maxLength`, `min`/`max`/`step`/`integer`, `options`, `maxItems`. `checkEntry` does the checking; the view shows the message under the field. Numbers typed as text become numbers. Search trims and treats blank as no search. Dates must be real calendar dates.

## Forms

Form (`matter.form@1.0.0`) draws fields from its collection's schema: the pinned schema of `collectionId`, or the schema of the record on its `record` input.

- **create** mode starts empty (the schema's defaults fill in when it's checked). **edit** mode loads the record on `record` and remembers its id and version.
- Every change is checked against the whole record (`validateRecord`); `values` and `valid` follow, and each field gets its own message.
- **Submit** happens in the session, not the view: with problems it's refused (`INVALID`, naming the field) and nothing downstream is asked. Otherwise it sends `matter.submission@1` `{ values, base? }` to the connected Create Record `submit` or Update Record `save`, then emits `submitted` with the result.
- On failure the person's entries stay. On success a create form clears; an edit form takes the new version.
- **Conflicts:** if the record changes while the person is editing it, the form keeps their entries and says the save will be refused; saving sends the old version and the host answers `VERSION_CONFLICT`. Discarding loads the latest version. Nothing merges silently.
- Discard (`values: null`) and `reset` start over. A preview runs the form and refuses the write (`PREVIEW`).

## Writes from connected values

Create Record 1.1.0 and Update Record 1.1.0 take values from config (`values` / `set`), a `values` input (`matter.values@1`, e.g. from Record Values), and a submission, in that order, last wins.

- **A connection provides information, not authority.** The collection is the block's own `collectionId`; a submission can't name another. Update Record writes only the record on its `record` input, and refuses a submission whose `base.id` is a different record (`STALE_RECORD`), a record from another collection (`WRONG_COLLECTION`), or a projected one (`PROJECTED`).
- Values are checked against the schema before the host is asked, and again by the host.
- Optimistic: the version written against is the submission's `base.version`, else the selected record's. A newer record wins a refusal.
- A `values` input that is still loading or failed refuses the write (`VALUES_NOT_READY`) instead of writing half a record.
- Every outcome emits `done`; success also emits `succeeded`, failure `failed`. Nothing is retried.
- Delete Record (1.0.0) still runs only on a person's confirm in its own view.
- **enabled:** a connected `enabled` input (`matter.boolean@1`) switches Button 1.1.0, Create Record 1.1.0 or Update Record 1.1.0 off unless it says yes. Unset or null counts as off. The session refuses (`DISABLED`); the button greying out is only a cue.

Record Values gathers up to six connected values into named fields (`fields: { a: "title", b: "subject" }`).

## Logic

Compare, All Of, Any Of, Not, Condition, First Filled, Text Transform, Collection Lookup and Record Field. Each is a fixed operation configured by settings; there is no expression language, no scripting and nothing that runs code from a package or a model.

- Comparisons use the query rules above (`matches`): no silent type coercion.
- All Of / Any Of with nothing connected yet answer null ("no answer"), which `enabled` reads as off.
- Collection Lookup fails on a partial page rather than report no match. Record Field fails on a list or object field, or a field a projection left out.

## Conditional content

- **Message** shows its text only while its `when` input matches `showWhen`; with `when` unconnected or unset it always shows.
- A **panel** can carry `when: { instance, port }`, naming a yes/no output. It's shown only while that output is `true`. The graph validator refuses a `when` that isn't a yes/no value output (`LAYOUT_BAD_CONDITION`); removing the block drops the condition.

## Preview isolation

Compose's Preview runs the draft in a session with `mode: "preview"` (`apps/desktop/src/AppView.tsx` `useSession`), through the same host adapter as the live app.

- The host checks every read against the **saved** revision's grants, so a block that's new, or pointed somewhere new, gets `GRANT_MISSING`, shown in the preview as "not shown until you save and allow it". A preview never asks for access.
- Actions and writes are refused in the session (`PREVIEW`) before the host is involved.
- It's real: blocks read real records and compute real counts.
- A newer draft replaces the preview session after 350 ms; the old one is disposed and its late replies are dropped. Discarding the draft disposes it; no data changed.
