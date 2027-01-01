# Architecture decisions

These hold until a new one replaces them. The ones with a page of their own are linked.

| ADR | Decision | Where it shows up in code |
|-----|----------|---------------------------|
| 001 | Desktop-first local runtime; an online catalogue is optional | `apps/desktop` |
| 002 | Typed, declarative graphs are the app's source of truth | `packages/protocol/src/graph.ts` |
| 003 | User data lives apart from immutable definitions | A graph holds `collectionId` bindings, never records |
| 004 | No arbitrary third-party executable code. Narrowed by 015: code may compute, inside an interpreter, and hold no access | `packages/protocol/src/manifest.ts` |
| 005 | A change is approved by a person, and bound to an exact version and digest | `packages/runtime/src/commit.ts` |
| 006 | Version-pinned packages and canonical schemas | `package: "id@x.y.z"`; schema refs are `name@major` |
| 008 | One block protocol for every app | `packages/protocol/src/manifest.ts` |
| 010 | Running an app never needs to be online | Packages resolve from a local map only |
| 011 | Matter is a platform; apps and templates are data on top of it. The shell never imports one | `tests/boundary.test.ts` |
| 012 | Data models are declared as schemas; the host enforces them | [012-data-is-declared.md](012-data-is-declared.md) |
| 013 | Blocks run in an execution session; one contract registry for built-in and installed blocks | [013-functional-runtime.md](013-functional-runtime.md) |
| 014 | Interaction state lives in the session; only a person's press writes; partial data never answers for the whole | [STATE.md](../runtime/STATE.md), [QUERIES.md](../runtime/QUERIES.md) |
| 015 | Components are the unit of making; code computes and never holds access; collections are optional | [ARCHITECTURE.md](../phase12/ARCHITECTURE.md) |
| 017 | This repository is a whole app. Another build may add to it through two small interfaces, and it never depends on one | [EXTENDING.md](../EXTENDING.md) |
