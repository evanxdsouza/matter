# ADR 015: Matter is for making functionality; code computes, blocks reach out, people allow

Status: accepted (Phase 12)

## Context

By Phase 11 every path into Matter led to a list: collection, query, table, form. That makes a good tracker and a poor construction kit. A person couldn't package what they had wired, and couldn't make anything the built-in blocks didn't already do.

## Decision

**Invariant: an app needs no collection. Packaged code may compute and never holds access; only Matter's own blocks reach files, the web, kept state or a model, each after a person allows that exact block.**

- **A component is the unit of making.** It has a public interface, settings, exact dependencies, tests and optionally a view, and is used like any block. It is either a *composite* (an arrangement of blocks) or *sandboxed* (JavaScript that turns inputs into outputs).
- **Composites are expanded, not nested.** One session runs one flat graph. Inner blocks are named `outer/inner`, and that name is what a grant is for.
- **Code runs in QuickJS in WebAssembly in a worker that can be killed.** A worker alone would not be a boundary. A sandboxed component that declares a capability is refused, so code that needs the web has to sit beside a block that has it, where a person can see it.
- **One door outside.** `capability_request` is checked by the host against its own saved graph: the block, its package, its declaration and every wrapper's, the grant, the scope, then the arguments.
- **Files are handles.** Blocks never see or supply a path.
- **Installing grants nothing.** Saving an app that uses a component asks, in a native dialog.
- **The assistant drafts.** `propose_component` gets the same checks and tests as anyone's component, and a person installs it.
- **Upgrades are ordinary graph changes,** so they're previewed, approved and put back from History.

This narrows ADR 004, which allowed no third-party code at all. `matter/v1` packages still can't contain any.

## Consequences

- The sandbox is as strong as QuickJS, its WebAssembly build and the web view. That's good enough for code that holds no access; it wouldn't be for code that did.
- A new kind of access needs a new block in Matter. Neither a package nor the assistant can add one.
- Upgrading a component with access inside asks again, because the grant names the exact inner package.
- Details, limits and the options rejected: [phase12/ARCHITECTURE.md](../phase12/ARCHITECTURE.md).
