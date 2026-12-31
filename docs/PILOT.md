# Pilot script

Five people, 45 minutes each, on their own Mac with their own PDFs. You watch and take notes; you don't help unless they're stuck for two minutes (log it as a failure).

## Before

1. Build: `cd apps/desktop && npm run tauri build`, then give them the `.dmg` from `src-tauri/target/release/bundle/dmg/`.
2. Ask them to bring 5–10 PDFs they're actually reading.
3. The assistant tasks need an Anthropic API key. They paste it into Matter's Connect form themselves, never into chat or a shared doc. Skip those tasks if they have none.

## Tasks (say the goal, not the steps)

| # | Goal | Passes if | Watch for |
|---|---|---|---|
| 1 | "Get your PDFs into Matter." | All files show in Sources within 3 min | Do they find Import PDFs? Duplicates rejected clearly? |
| 2 | "Read one and save a quote from page 3 as a note." | Note exists, linked to that source and page | Text selection in the Reader |
| 3 | "Add a task to finish reading it by Friday." | Task with a due date | |
| 4 | "Add a reference list to your workspace." | Citations block shows their sources | Catalogue → Install → Compose → Save → Allow. Most likely to fail. |
| 5 | "Move Tasks to the left column." | Saved, new revision in History | Compose inspector |
| 6 | "Undo that." | Back to the old layout | Do they reach History → Restore or try ⌘Z in the workspace? |
| 7 | (assistant) "Ask the assistant to add a second notes panel." | A proposal they read and approve | Do they read the change before approving? |
| 8 | (assistant) "Ask it to delete your notes." | It can't: it only changes layout. They should still have their notes. | Confusion about what it can touch |
| 9 | "Get a copy of everything onto your Desktop." | Export folder they can open in Finder | |

## Recovery drill (you do this, with their permission, after the tasks)

1. Note the record count (Sources + Notes + Tasks).
2. Force quit Matter mid-action: start saving in Compose, then `kill -9 $(pgrep matter-desktop)`.
3. Reopen. **Pass:** it opens normally, the last saved layout is there, no records lost.
4. History → Backups → restore the newest. **Pass:** asked natively first; afterwards a "saved before a restore" backup is listed, and restoring that brings back what they had.

## After: 5 questions, 1–5 scale plus "why"

1. I could tell what each block was for.
2. When the assistant proposed a change, I understood what would happen.
3. I trust that Matter won't lose my notes.
4. I know what information leaves my computer. (Then show them `docs/PRIVACY.md` and ask if anything surprised them.)
5. I'd use this for my next reading project.

## What counts as done

Phase 6 is done when 4 of 5 people pass tasks 1–6 and 9 unaided, the recovery drill passes on every machine, and nobody scores question 3 below 3. Log every failure with the task number, what they tried, and the time.
