# ADR 014: People type into apps; only a person's press writes, and partial data never answers for the whole

Status: accepted (Phase 11)

## Context

Phase 10 made graphs run, but apps could only show records and press fixed buttons. Typing a value, filling a form, editing a row or asking "how many are left" either wasn't possible or quietly answered from the first 500 records. Compose showed the saved app, never the draft.

## Decision

**Invariant: interaction state lives in the session and is never authority. A connection carries values; a write happens only when a person presses, submits or edits, against the block's own collection and the version they saw. A block that would answer about a collection from part of it refuses.**

- **Inputs, forms and logic are trusted built-in blocks configured by data.** No expression language, no scripts, nothing from a package or a model runs. Logic blocks are fixed operations (compare, all/any/not, condition, first filled, text transform, lookup, field).
- **Forms check before they ask.** A Form validates against the collection's pinned schema in the session and refuses invalid input itself; the write block validates again; the host validates last. A failure keeps the person's entries.
- **Writes carry values, never orders.** `matter.submission@1` is `{ values, base? }`. The collection comes from the write block's settings; the record from its `record` input; a `base` naming another record is refused (`STALE_RECORD`). The version written against is the one the person saw, so a newer change wins a refusal (`VERSION_CONFLICT`) instead of being overwritten.
- **enabled is checked in the session,** not only greyed out in the view (`DISABLED`).
- **Whole or part is part of the data.** A dataset says whether it's complete (`isComplete`). Totals and summaries come from the host over every match (`total`, `summary`); a block handed a slice (`incomplete`) refuses with `PARTIAL_RESULT` and says to narrow the query instead.
- **One query semantics,** written once per side and held together by a shared fixture.
- **Previews run for real and can do nothing.** A preview session reads under the saved revision's grants, refuses every action and write, never asks for access, and is replaced and disposed when the draft changes.
- **Layout stays a few regions.** Panels gain title, size, folding and a yes/no condition; regions get widths. Nothing is positioned freely.
- **Contracts stay immutable.** Everything new is a new version beside the old one (Collection Query 1.1.0, Table 1.1.0, Create/Update Record 1.1.0, Button 1.1.0, Notes 1.2.0).

## Consequences

- Interaction state is lost on reopen or a new revision. That's deliberate for now; saving it would make it data, with all the rules data has.
- Every interactive app is built from the same generic blocks; the acceptance apps (`tests/fixtures/interactive.json`) contain no domain code.
- The assistant can propose these blocks and layout ops, but writes still need a person in the running app.
