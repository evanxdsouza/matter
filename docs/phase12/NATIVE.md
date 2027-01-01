# Phase 12 in the real window

2027-01-01, macOS (Darwin 27.3.0), debug `Matter.app` built from this branch, on a throwaway home folder. Driven from outside through the window; native dialogs were answered by a person, because nothing else can.

"Window" means seen in the real app. "Host" means the real Rust code ran, without the window. "Runtime" means the TypeScript session and the real sandbox ran against a stand-in host.

| Check | Result | How |
|---|---|---|
| First run, sign-up, new home screen | passed | window |
| App without a list: Text bench | passed; no collection was created, no Data tab | window |
| Native approval when making an app | passed. While the dialog was open: components installed, no app, no grant. After Allow: one grant, `save:file.export`, with its scope key | window, read back from SQLite |
| Quitting with that dialog unanswered | passed: no app and no grant left behind | window, read back from SQLite |
| Packaged code running in WebKit | passed: text tidied, words counted, CSV parsed into rows | window |
| Save to a chosen place | passed: a person picked the place, and the file is exactly the result | window |
| App and grants after a restart | passed | window |
| Workshop: write code, try it, keep a test, save a version | passed | window |
| New app from that component | passed; it asks for no access, so no dialog | window |
| Extract one block into a component in Compose, save | passed; revision 2, no new access, same behaviour | window |
| A real feed, `https://www.nasa.gov/feed/` | passed: 280 KB loaded through the host's own fetch, then parsed into articles by the packaged parser | host, then runtime |
| Feed reader asks for its address first | passed | window |
| Feed reader: approval and loading | **not seen**: the dialog opened and wasn't answered during the run | host and runtime only |
| Document workspace: picking, PDF text, export | **not seen** | host and runtime only |
| Extracting several blocks at once | **not seen**: the driver can't hold Shift | runtime only |
| Exporting a component and installing the file | **not seen** | host and runtime only |
| Switching versions and going back | **not seen** | runtime only |
| Don't allow | **not seen** this time | host only |
| Assistant proposing a component | **not seen**: needs a key | runtime, with canned replies |
| Phase 11 steps 17–19, Phase 10 steps 7–11 | **not seen** | host and runtime only |

## What the window caught

- The workshop's back button was under the window's close and minimize buttons. Fixed, and the new position measured in a browser running the same page; the Mac's screen had locked by then, so not seen in the window.
- The code editor's help text said code can't see the clock. It can. Fixed.
- The ready-made apps touched the heading below them. Fixed.

The steps to finish this are 20–28 in [SMOKE_TEST.md](../data/SMOKE_TEST.md).
