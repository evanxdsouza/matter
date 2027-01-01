# ADR 016: An app changes by proposal; the engine drafts, the host decides, the person approves

Status: accepted (Phase 13)

## Context

The assistant could suggest a change to an app, or a component to install, as two separate things. A person with a limitation ("I can't search these") needs both at once, tested together, and needs to know it can be undone. Asking a model for that and applying the answer would make the model the one in charge.

## Decision

**Invariant: nothing about a running app changes until a person approves one exact proposal, and the host has worked out for itself what that proposal does.**

- **Evolution is its own engine** (`packages/runtime/src/evolution`), not a chat. It is a state machine around a bounded loop. The model can only call six tools; the engine decides when a phase has happened, from work that finished.
- **The engine has no access.** It gets a description of the app, a list of packages and a place to run tests. It can't read records, files or kept values, and it can't install or save.
- **Reuse first.** What an app needs is looked up among installed and shelf packages before a component may be drafted. A draft that repeats an existing public interface is sent back once with the match.
- **A drafted component is a stranger's package.** Same validation, same sandbox, same tests. On top of its own tests, the engine reruns them against a hollowed copy (a test that still passes proves nothing) and probes it with awkward inputs.
- **One proposal** holds the packages, the graph change, the checks and the words. The candidate runs in a session whose host is a list of recorded answers.
- **The host re-derives everything** from the proposal: package shapes and digests, dependencies, the opened-up graph, declarations, access, scopes, schemas, the base revision. Its result has a *seal*, a digest over all of that. Applying needs the same seal, so anything that moved since review stops it.
- **One SQLite transaction** installs packages, registers schemas, writes the revision and its grants, and the history row. There is no step outside it, so there is no recovery protocol to get wrong.
- **Changing the shape of existing records is not part of an evolution.** It has its own screen, backup and approval. An evolution may add new lists. See "Left out".
- **Undo is a three-way merge** of before, after and now. It takes back one evolution and leaves later ones. Where they touched the same thing it stops and says so. It never touches records.

## Consequences

- The renderer can still show a wrong summary, but it can't get more access than the native dialog lists, because the host writes that list.
- A proposal goes stale easily. That's the cost of approving exactly one thing.
- The engine is the same for every provider, and testable without one.

## Left out

- Migrating existing records inside an evolution. A backup is a file copy, which isn't transactional, and a migration can't always be reversed. Mixing either with a structural change would break the promise above.
