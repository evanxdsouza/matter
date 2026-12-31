# Native smoke test

The Rust and TypeScript tests cover the host and the page separately. This checklist covers what only the real window shows: the Tauri bridge with the data commands, and the native dialogs. Run it on a build from this commit; it uses a throwaway profile, never your own data.

## Setup

```bash
cd apps/desktop && npm run tauri build -- --debug
```

Before opening the app, move your profile aside: `~/Library/Application Support/dev.matter.desktop` → `dev.matter.desktop.mine`. Put it back when you're done.

## Steps

Write down anything that doesn't match.

1. **Start.** Open the debug app. It boots to the library with no apps.
2. **Blank app.** New app → Blank. Rename it "Planner". It opens with no blocks.
3. **Schema.** Data → Kinds of data → New. Id `student.assignment`, title "Assignment", fields `title` (text, required), `completed` (yes/no, required, default No), `deadline` (date). Save. It's listed as `student.assignment@1.0.0`, owner you.
4. **Collection.** New collection `assignments`, name "Assignments", kind `student.assignment@1.0.0`.
5. **Records.** Add "Essay" with completed left alone; it saves as No. Add "Lab" with a deadline. Edit "Essay" to completed. Filter completed = No: only Lab. Sort by deadline.
6. **Restart.** Quit (⌘Q) and reopen. Planner, the collection, both records and their edits are there.
7. **Share.** New app → Blank, "Calendar". In Planner's Data tab → Sharing, share Assignments with Calendar as `homework`. A **native** "Allow access?" dialog names "Assignments" from Planner. Allow. Calendar's Data tab lists `homework` with both records.
8. **Change, then revoke.** In Calendar, add a Notes block pointed at `homework`. The native dialog names the block, `matter.notes@1.0.0`, and "Assignments" from Planner, and says whether it's read-only. Allow. Then set that block's collection to another name and save: the dialog asks again. Choose **Don't allow**: nothing saves. Finally unshare. Because the Notes block still points at `homework`, the dialog now asks about Calendar's own (empty) `homework` instead; allow it. Calendar's Data tab no longer lists Planner's records, and the Notes block shows none of them.
9. **Incompatible binding.** Install `docs/packages/habit-tracker.json` (Catalogue → Install from file). In Calendar, add a Habit Table block, share Planner's Assignments in again, and point the Habit Table at it. Saving is refused with a message naming `example.habits.habit@1` and the collection.
10. **Migration.** In Planner, add field `priority` (whole number, default 2) as a new version: `1.1.0`. Assignments → Versions → preview 1.1.0: 2 records fit, "fills priority with its default in 2 records". Migrate. A **native** "Migrate collection?" dialog shows the same numbers. Confirm. Both records have priority 2; History → Backups lists a `-before-migrate` backup.
11. **Dialogs can't be faked.** For each native dialog above, check it's a system window (it moves on its own and can't be inspected from the web inspector) and that **Cancel / Don't allow** leaves everything as it was. Delete the Assignments collection from Data: native dialog, Cancel keeps it; Delete is refused while Calendar binds to it.

## Record the result

Add to PHASES.md: the date, the build commit, macOS version, which steps passed, and anything that didn't.
