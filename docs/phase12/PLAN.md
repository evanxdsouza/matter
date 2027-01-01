# Phase 12 plan

Baseline at `66dbc1f`, run on 2027-01-01: both type checks clean, `cargo test` 89 passed, `npx vitest run` passing. Design and reasons are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Milestones

Each is a commit or a few, and leaves the app working.

| # | Milestone | Done when |
|---|---|---|
| 1 | Audit and architecture | this folder |
| 2 | Manifest v2, text and JSON contracts | v1 manifests validate as before; v2 has its own validator |
| 3 | Nested graphs | a composite runs in a session with its own state; recursion and oversize are refused |
| 4 | Capability broker | one host command, checked from the host's own copy of the graph |
| 5 | Resource handles | a picked file can't be read by another app |
| 6 | Sandbox | a packaged script computes; hostile ones are stopped |
| 7 | Packages | bundles export, import, pin and refuse as listed |
| 8 | Extraction | a selection in Compose becomes a component and behaves the same |
| 9 | Component UI | the node tree draws in the workspace and the workbench |
| 10 | Shell | an app can be made without a list; Data appears when there is some |
| 11 | Inference interface, component proposals | the assistant can draft a component, never install one |
| 12 | Acceptance apps | A, B, C and E below, as templates and packages |
| 13 | Security, compatibility, native check | recorded in [NATIVE.md](NATIVE.md) |
| 14 | Docs | README, PRIVACY, package and block docs match the code |

## Acceptance

| | App | Proves | How it's checked |
|---|---|---|---|
| A | Document workspace | files, extraction, replaceable transform, export; no collection | runtime test, host test, native run |
| B | Feed reader | scoped network, packaged parser, failures shown; no collection | recorded feeds in tests; a real feed separately |
| C | Text workbench | computation from a package, replaced without changing its contract | runtime test with two versions |
| D | Planner and research | nothing broke | the existing suites |
| E | One component in two apps | interface, own state, permissions, export, upgrade and back | runtime and host tests |

An item isn't done if it only works against a mock. Anything proved only that way says so.

## Phase 11 issues

| Issue | Plan |
|---|---|
| A submission's result applied to a newly picked record | each submission remembers which form state it came from |
| Typing during a save is lost | only clear what was sent |
| Equality differs between TypeScript and SQLite | shared cases, then make both agree |
| Making an app takes several separate writes | one host command, one transaction |
| Schema errors crash Maker | caught and shown next to the field |
| Native smoke steps never run | run what can be run here, list the rest: [NATIVE.md](NATIVE.md) |

## Out of scope

Hosted marketplace, sync, accounts, payments, managed inference, autonomous evolution, privileged executable packages, a general UI framework, more planner features.

## What changed while building

- **The store is version 5.** It adds `component_state` and `component_drafts` and changes nothing that was there.
- **Ready-made apps install their parts from the shelf.** Templates name packages; the ones that don't ship as built-ins come from `registry.json` and go through the same install as anyone's.
- **A template can ask for one setting first** (`ask`), so the feed reader knows its site before access is asked for.
- **There is no `document` view node.** The existing PDF viewer, used as a block, does that job.
- **Equality was wrong in the host, not only different.** `json_extract` reads `true` as `1`, so a yes/no could equal a number. The host now checks the JSON type.
- **The header and help text needed the real window.** The workshop's back button sat under the window controls, which no test could see.
