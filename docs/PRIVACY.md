# What leaves your Mac

Short answer: nothing, unless you connect a model, or allow an app to load a web address or use that model. Each is listed below.

## Stored locally

Everything lives in `~/Library/Application Support/dev.matter.desktop/` unless the table says otherwise:

| What | Where |
|---|---|
| Records (sources, notes, tasks), layouts, history, what you asked Evolve for and what came of it, grants, installed packages, components you're working on, and what a block was allowed to remember | `matter.sqlite` |
| Imported PDFs, named by their SHA-256 | `assets/` |
| Backups: one a day automatically (the last seven are kept), plus any you make | `backups/` |
| The name and email you signed up with. There's no online account; nothing sends them | the window's own storage (`~/Library/WebKit/dev.matter.desktop/`) |
| Your model key, its address and the model's name, if you connect one | the macOS Keychain (`dev.matter.desktop` / `anthropic-api-key` and `model-choice`), never the database |

Export (rail → Export) writes a plain folder you can read without Matter: `workspace.json`, your PDFs, and `notes.md`.

## Sent to your model provider

That's Anthropic, or the server whose address you typed and approved. If that server is on this Mac, nothing leaves it. Nothing is sent until you press a button.

### When you send the assistant a message

- What you type in the assistant panel.
- The workspace **layout**: which blocks you have, how they're wired, and their settings (for example `collectionId: "sources"`).
- The installed block packages. If it asks to look at one, that means the whole package, including the code of a component you wrote.
- Components it proposes, and the results of their tests.
- The results of the assistant's proposals, and whether you approved them.

**Not sent:** the contents of your sources, notes, tasks or PDFs. The assistant's `read_workspace` tool returns the layout only, and a test checks that no record values are in it (`apps/desktop/src/agent.test.ts`). If you paste a note into the chat, that text is sent, like anything else you type.

### When you ask Evolve for a change

- What you typed, and your answers to its questions.
- How the app is put together: its name, blocks, connections, layout, and the blocks' settings. Settings whose name suggests a key or password, private parts of web addresses, and text over 300 characters are swapped for a marker. Other text in a setting is sent as it is, so a key pasted into an ordinary text setting would be sent.
- Components it looks up or reads, including the code of ones you wrote, and the results of the tests it runs on made-up data.
- **Only if you tick the box:** the names, kinds and field names of the app's lists.
- **Only if you tick the box:** which blocks are failing, as error codes. Error messages are never sent, because they can quote what's in your data.

**Not sent:** entries, files, what blocks remember, and the results of running the app on your own data. Tests: `packages/runtime/test/evolution.test.ts`, "what the model is told".

The note that a block isn't working is worked out on this Mac, without a model.

## Sent by an app you made, only after you allow it

- **Web addresses.** A block that loads from the web asks first, naming the site. It can then make plain `https` GET requests to that site only: no cookies, no sign-in, nothing from your records added. Like any visit, the site sees your network address and the page asked for. Matter identifies itself as "Matter" and nothing more.
- **Your model provider.** A block that uses the model asks first, and sends the text wired into it when you press its button. That text goes to the provider you connected, with your key. It can be anything you connected, so look at what's wired in.

Files you pick stay on your Mac. A block gets a stand-in for the file, never its path, and the stand-in stops working when you close the app.

Anthropic's API keeps requests under its own retention policy; Claude Opus 5.6 requires 30-day retention. Another provider has its own rules. Forget every key, where you choose the provider, removes them from the Keychain.

## Enforced, not just promised

- **The page can't reach the network.** The window's content security policy allows connections only to Matter's own host, so a bug in the interface or a crafted PDF can't send your data anywhere. Only the Rust host talks to the internet: to the model provider you connected, and to addresses you allowed a block to load. For a block, it refuses addresses on your own machine or network, and redirects to a site you didn't allow. Test: `privacy::the_page_cannot_reach_the_network`.
- **The window gets no plugin powers** (no file system, shell or HTTP access). Every read and write goes through Matter's own commands, which check the block's grants. Test: `privacy::the_window_gets_no_plugin_powers`.
- **Code in a package is sealed off.** A component can contain JavaScript. It runs in an interpreter with no network, files, storage, page or Matter commands, and a component with code can't ask for any of those. See `docs/phase12/ARCHITECTURE.md` section 5, which also says what this doesn't promise.
- **No telemetry, analytics or crash reporting.** Failures are printed to the terminal only, and contain no record contents.
