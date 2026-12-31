# Compose

Compose edits a draft: the saved revision plus a list of patch ops. Nothing runs or saves until Save, which previews the proposal, lists the new access in the native prompt's words, and commits only on the person's approval. Code: `apps/desktop/src/Compose.tsx`, `draft.ts`.

- **Graph / Preview.** Graph shows blocks and links. Preview runs the draft for real (see [STATE.md](STATE.md#preview-isolation)) and says which blocks can't read until saved.
- **Palette.** Search by name or description; grouped by kind (data, logic and transforms, views and inputs, actions); only the newest version of each block. With a block selected, "Fits after" lists blocks with an input that takes one of its outputs, and adds them already connected.
- **Contracts.** Port kinds on every block, what each port carries in this draft on hover and under "What it takes and gives". A connection the contracts rule out is refused while dragging, with the reason.
- **Settings** come from each block's config schema. Collection settings are a list of the app's collections; field settings and field lists are pickers filled from the block's collection schema or from what its input carries. Rule lists (filters, sorts, options) are JSON under Advanced. The draft checks every setting against the schema and lists problems before Save is allowed.
- **Panels.** Region, title, size in its region, whether it folds (and starts folded), and "show only while" a yes/no output says yes. Column sizes when no block is selected.
- **Live state** for the selected block: from the preview while it runs, labelled as your draft; otherwise from the saved app.
- **Undo / Redo** (⌘Z / ⇧⌘Z) walk the op list; Discard drops the draft.
- **Upgrades** of a block to a newer version keep its id, settings, panel and links.

## Layout

`graph.layout`:

```ts
{ panels: [{ instance, region: "left" | "main" | "right" | "bottom", title?, size?: "small" | "medium" | "large", collapsed?, when?: { instance, port } }],
  sizes?: { left?: px, right?: px, bottom?: percent } }
```

Panels in one region stack in order and share its height by size (1 : 2 : 3). `collapsed` present means the panel can fold; its value is how it starts, and folding while using the app isn't saved. Below 860 px wide, regions stack. Patch ops: `addPanel`, `removePanel`, `setPanel` (null removes a setting), `setLayout`. It's deliberately not a page builder: regions, stacking and sizes, nothing positioned freely.
