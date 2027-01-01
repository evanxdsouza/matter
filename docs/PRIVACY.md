# What leaves your Mac

Short answer: nothing, unless you allow an app to load a web address.

## Stored locally

Everything lives in `~/Library/Application Support/dev.matter.community/` unless the table says otherwise:

| What | Where |
|---|---|
| Records, layouts, history, grants, installed packages, components you're working on, and what a block was allowed to remember | `matter.sqlite` |
| Imported PDFs, named by their SHA-256 | `assets/` |
| Backups: one a day automatically (the last seven are kept), plus any you make | `backups/` |
| The name and email you signed up with. There's no online account; nothing sends them | the window's own storage (`~/Library/WebKit/dev.matter.community/`) |

Export (rail → Export) writes a plain folder you can read without Matter: `workspace.json`, your PDFs, and `notes.md`.

## Sent by an app you made, only after you allow it

A block that loads from the web asks first, naming the site. It can then make plain `https` GET requests to that site only: no cookies, no sign-in, nothing from your records added. Like any visit, the site sees your network address and the page asked for. Matter identifies itself as "Matter" and nothing more.

Files you pick stay on your Mac. A block gets a stand-in for the file, never its path, and the stand-in stops working when you close the app.

This build has no model provider. A block made to ask one is refused, and nothing is sent.

## Enforced, not just promised

- **The page can't reach the network.** The window's content security policy allows connections only to Matter's own host, so a bug in the interface or a crafted PDF can't send your data anywhere. Only the Rust host talks to the internet, and only to addresses you allowed a block to load. It refuses addresses on your own machine or network, and redirects to a site you didn't allow. Test: `privacy::the_page_cannot_reach_the_network`.
- **The window gets no plugin powers** (no file system, shell or HTTP access). Every read and write goes through Matter's own commands, which check the block's grants. Test: `privacy::the_window_gets_no_plugin_powers`.
- **Code in a package is sealed off.** A component can contain JavaScript. It runs in an interpreter with no network, files, storage, page or Matter commands, and a component with code can't ask for any of those. See [ARCHITECTURE.md](phase12/ARCHITECTURE.md), section 5, which also says what this doesn't promise.
- **No telemetry, analytics or crash reporting.** Failures are printed to the terminal only, and contain no record contents.
