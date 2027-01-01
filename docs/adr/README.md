# Architecture decisions

Taken from the blueprint (section 36). These hold until a new ADR replaces one.

| ADR | Decision | Where it shows up in code |
|-----|----------|---------------------------|
| 001 | Desktop-first local runtime; optional cloud registry | Phase 2 (Tauri), Phase 5 (registry) |
| 002 | Typed, declarative graphs are the app's source of truth | `protocol/src/graph.ts` |
| 003 | User data lives apart from immutable definitions | Graph holds `collectionId` bindings, never records |
| 004 | No arbitrary third-party executable code in v1. Narrowed by 015: code may compute, inside an interpreter, and hold no access | `entry.type` in `matter/v1` is only `builtin` or `declarative` |
| 005 | User-approved patches bound to an exact revision and digest | `runtime/src/commit.ts` |
| 006 | Version-pinned packages and canonical schemas | `package: "id@x.y.z"`; schema refs are `name@major` |
| 007 | Optional observation, scoped to the workspace | Phase 4+ |
| 008 | One kit and block protocol across all app modes | `protocol/src/manifest.ts` |
| 009 | No sync until local integrity is proven | Not planned before beta |
| 010 | Offline app execution never needs the registry | Runtime resolves packages from a local map only |
| 011 | Matter is a platform; apps and templates are data on top of it | [011-platform-not-app.md](011-platform-not-app.md) |
| 012 | Data models are declared as schemas; the host enforces them | [012-data-is-declared.md](012-data-is-declared.md) |
| 013 | Blocks run in an execution session; one contract registry for built-in and installed blocks | [013-functional-runtime.md](013-functional-runtime.md) |
| 014 | Interaction state lives in the session; only a person's press writes; partial data never answers for the whole | [014-interactive-apps.md](014-interactive-apps.md) |
| 015 | Components are the unit of making; code computes and never holds access; collections are optional | [015-blocks-and-clay.md](015-blocks-and-clay.md) |
| 016 | An app changes by proposal: the engine drafts, the host re-derives, the person approves, one transaction applies | [016-evolution.md](016-evolution.md) |

## Choices made in Phase 0 that the blueprint left open

- **npm workspaces instead of pnpm.** pnpm isn't installed, and npm handles a few packages just as well. Switching later costs one lockfile.
- **Instance config is validated** against each manifest's `configSchema`, as section 09 suggests. (Phase 0 used Ajv; Phase 7 replaced it with `@cfworker/json-schema` because Ajv generates code, which the app's CSP forbids.)
- **The digest is SHA-256 over canonical JSON (sorted keys)**, computed with Web Crypto so the same code runs in Node and in the renderer.
