# What leaves your Mac

Short answer: nothing, unless you connect the assistant. Then only what's listed below goes to Anthropic.

## Stored locally

Everything lives in `~/Library/Application Support/dev.matter.desktop/` unless the table says otherwise:

| What | Where |
|---|---|
| Records (sources, notes, tasks), layouts, history, grants, installed packages | `matter.sqlite` |
| Imported PDFs, named by their SHA-256 | `assets/` |
| Backups: one a day automatically (the last seven are kept), plus any you make | `backups/` |
| The name and email you signed up with. There's no online account; nothing sends them | the window's own storage (`~/Library/WebKit/dev.matter.desktop/`) |
| Your Anthropic API key, if you connect the assistant | the macOS Keychain (`dev.matter.desktop` / `anthropic-api-key`), never the database |

Export (rail → Export) writes a plain folder you can read without Matter: `workspace.json`, your PDFs, and `notes.md`.

## Sent to Anthropic, only while the assistant is connected and only when you send it a message

- What you type in the assistant panel.
- The workspace **layout**: which blocks you have, how they're wired, and their settings (for example `collectionId: "sources"`).
- The list of installed block packages.
- The results of the assistant's proposals, and whether you approved them.

**Not sent:** the contents of your sources, notes, tasks or PDFs. The assistant's `read_workspace` tool returns the layout only, and a test checks that no record values are in it (`apps/desktop/src/agent.test.ts`). If you paste a note into the chat, that text is sent, like anything else you type.

Anthropic's API keeps requests under its own retention policy; Claude Opus 5.6 requires 30-day retention. Click Forget key in the assistant panel to remove the key from the Keychain.

## Enforced, not just promised

- **The page can't reach the network.** The window's content security policy allows connections only to Matter's own host, so a bug in the interface or a crafted PDF can't send your data anywhere. Only the Rust host talks to the internet, and only to Anthropic. Test: `privacy::the_page_cannot_reach_the_network`.
- **The window gets no plugin powers** (no file system, shell or HTTP access). Every read and write goes through Matter's own commands, which check the block's grants. Test: `privacy::the_window_gets_no_plugin_powers`.
- **Packages can't contain code.** See `docs/packages/`.
- **No telemetry, analytics or crash reporting.** Failures are printed to the terminal only, and contain no record contents.
