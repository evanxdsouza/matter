# Phase 13: what was seen, and where

2027-01-01, macOS (Darwin 27.3.0), debug app built from this branch under its own identifier, so nobody's data was touched.

"Window" means seen in the real app. "Browser" means the real page ran in a browser, with the real engine and sandbox, an in-memory stand-in for the host, and a scripted model server answering over HTTP. "Host" means the real Rust code ran in its tests. "Runtime" means the TypeScript tests.

**No real model has been used.** There was no key to use. Every model answer, everywhere below, was written in advance. That shows what Matter does with an answer, not how often a model gives a good one.

**Evolution has not been seen in the real window.** The window got as far as the home screen. After that the Mac was showing another app full screen, so the window couldn't be brought forward, and a page launched on a hidden desktop never drew. An earlier build that had drawn before did the same, so this isn't a fault in the later one. The native dialogs need a person in any case.

| Check | Result | Where |
|---|---|---|
| First run, sign-up, home screen, on the new store version | passed | window |
| Asking for a change | passed | browser |
| Progress as it happens, and the count of requests and tokens | passed | browser |
| A component that fails its own test, sent back and repaired | passed: 3 of 4 tests, then 4 of 4 | browser, runtime |
| Review: what changes, what stays, what's new, access, tests, undo | passed | browser |
| Trying it on sample data | passed: it drew and showed the sample's results | browser |
| Approve, then the app runs the new version | passed | browser; saving for real in host |
| Turn down, and stop halfway | passed | browser, runtime |
| Something Matter can't do | passed: it says so, with another way | browser, runtime |
| Undo just this change, from History | passed | browser; for real in host |
| Going to another tab while it works | passed: it carries on, and the tab says "Your turn" | browser |
| Choosing a provider, the form | passed | browser |
| Approving a new model address, the system dialog | **not seen** | host only |
| Approving new access, the system dialog | **not seen** | host only |
| Keeping a key in the Keychain | **not seen** | nowhere this time |
| An evolved app after a restart | **not seen** | host only, by opening an older store |
| A real model, Anthropic or compatible | **not done** | scripted answers only |
| Phase 12: feed reader approval and loading | **still not seen** | host and runtime only |
| Phase 12: document workspace picking, PDF text, export | **still not seen** | host and runtime only |

In the browser run the access line showed Matter's internal name for the permission, because the stand-in host doesn't have the real one's wording. The real wording is covered by the host's tests and should be looked at in the window.

## What looking at it caught

- Long code in the details pushed the whole review wider than the window. Fixed.
- "Change it is connected differently" read as nonsense when a block is called "Change it". Names are in quotes now.
- The note about being asked for access sat outside its row. Fixed.
- The review was too narrow to show a three-column app. Fixed.

The steps to finish this are 29–37 in [SMOKE_TEST.md](../data/SMOKE_TEST.md).
