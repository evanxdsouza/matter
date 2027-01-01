# Phase 13 plan: evolution

Baseline at `1231edf`, run on 2027-01-01: both type checks clean, 379 TypeScript tests, 112 Rust tests, 1 network test ignored, production build fine. Reasons are in [ADR 016](../adr/016-evolution.md).

## What the audit found

Reproduced with failing tests before fixing, in `packages/runtime/test/hardening.test.ts`.

| Finding | Where | Fix |
|---|---|---|
| Work that finishes later forgets what caused it, so two sandboxed components can set each other off forever | `session.ts` `task`, `deliver`; `sandboxed.ts` `perform` | the cause travels with tasks, values, actions and saves |
| An old run can overwrite a newer loading, failed or unset input | `sandboxed.ts` `run`, `event` | a run is cancelled when its inputs go; an event's outputs are dropped if inputs moved on |
| A person's change to a component's state is lost if code was running | `sandboxed.ts` `call` | what the person changed wins |
| "Bytes" were UTF-16 units, so text outside ASCII got up to three times the limit | `sandbox.ts`, `graph.ts`, `component.ts` | UTF-8 length everywhere, and before the worker is given anything |
| Cancelled calls still counted towards the sandbox queue; closing it left callers waiting | `sandbox.ts` | removed at once; closing answers everyone |
| A component's narrower public port was forgotten once it was opened up | `component.ts` `expandGraph`, `session.ts` | each flat connection remembers the public ports it passes, and the session checks them |

## Checkpoints

| # | Checkpoint | Done when |
|---|---|---|
| 1 | Runtime hardening | the table above has passing tests |
| 2 | Architecture and proposal format | this folder; `evolution/` in the runtime |
| 3 | Inference | Anthropic and OpenAI-compatible behind one interface; approved endpoints |
| 4 | Capability resolution | reuse is found before anything is made |
| 5 | Component creation | drafts are validated, tested, probed and repaired within a budget |
| 6 | Staging | a candidate runs from recorded answers, touching nothing |
| 7 | Host | the store checks a proposal itself and commits all of it or none |
| 8 | Review | one page a person can decide from |
| 9 | History and undo | one evolution can be taken back without losing later ones |
| 10 | Acceptance A to G | `tests/phase13.test.ts` and `src-tauri/src/phase13.rs` |
| 11 | Real model, native run | [NATIVE.md](NATIVE.md) says what was seen |
| 12 | Docs | README, PRIVACY, package docs match the code |

## Out of scope

Marketplace (Phase 14), sync, accounts, payments, managed inference, autonomous agents, background watching, privileged code, silent access.
