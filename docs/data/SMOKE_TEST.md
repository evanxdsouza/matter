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
3. **Schema.** Data → Advanced → Kinds of data → New kind of data. Id `student.assignment`, title "Assignment", fields `title` (text, required), `completed` (yes/no, required, default No), `deadline` (date). Save. It's listed as `student.assignment@1.0.0`, owner you.
4. **Collection.** Data → Advanced → List from a kind, name "Assignments", holding `student.assignment@1.0.0`.
5. **Records.** Add "Essay" with completed left alone; it saves as No. Add "Lab" with a deadline. Edit "Essay" to completed. Only where Completed is No: only Lab. Sort by deadline.
6. **Restart.** Quit (⌘Q) and reopen. Planner, the collection, both records and their edits are there.
7. **Share.** New app → Blank, "Calendar". In Calendar's Data page → From other apps, pick Planner's Assignments and, under Advanced, call it `homework`. Use this list. A **native** "Allow access?" dialog names "Assignments" from Planner. Allow. Calendar's Data tab lists `homework` with both records.
8. **Change, then revoke.** In Calendar, add a Notes block pointed at `homework`. The native dialog names the block, `matter.notes@1.0.0`, and "Assignments" from Planner, and says whether it's read-only. Allow. Then set that block's collection to another name and save: the dialog asks again. Choose **Don't allow**: nothing saves. Finally unshare. Because the Notes block still points at `homework`, the dialog now asks about Calendar's own (empty) `homework` instead; allow it. Calendar's Data tab no longer lists Planner's records, and the Notes block shows none of them.
9. **Incompatible binding.** Install `docs/packages/habit-tracker.json` (Catalogue → Install from file). In Calendar, add a Habit Table block, share Planner's Assignments in again, and point the Habit Table at it. Saving is refused with a message naming `example.habits.habit@1` and the collection.
10. **Migration.** In Planner, add field `priority` (whole number, default 2) as a new version: `1.1.0`. Assignments → Advanced → Versions → preview 1.1.0: 2 records fit, "fills priority with its default in 2 records". Migrate. A **native** "Change this list?" dialog says both entries are kept. Confirm. Both records have priority 2; History → Backups lists a `-before-migrate` backup.
11. **Dialogs can't be faked.** For each native dialog above, check it's a system window (it moves on its own and can't be inspected from the web inspector) and that **Cancel / Don't allow** leaves everything as it was. Delete the Assignments collection from Data: native dialog, Cancel keeps it; Delete is refused while Calendar binds to it.

## Phase 11: interactive apps

Start from a fresh profile, or carry on after step 6 with Planner and `assignments` (the JSON for `student.assignment@1.0.0` is under `assignments.schema` in `tests/fixtures/interactive.json`; paste it into Kinds of data → New → Edit as JSON).

12. **Build in Compose.** Add Collection Query (collection `assignments`, search field `title`), Collection Table (tick editable), Search Input, Form (collection `assignments`) and Create Record (collection `assignments`). Connect query → table, search value → query search, form submit → Create Record submit, form valid → Create Record enabled. The palette's "Fits after" adds a block already connected.
13. **Preview.** Switch to Preview before saving. The Form shows Title, Subject, Deadline and Done from the schema. The query is listed under "Not shown until you save and allow it". Nothing asks for access.
14. **Save.** The native "Allow access?" dialog says the app wants to see, and to add, change and delete, what you keep in `assignments`. Allow.
15. **Form.** Press Create with Title empty: the field says it's required and nothing is added. Fill Title "Essay", pick a Subject, press Create: the table shows it, the form clears. Add "Lab report" the same way.
16. **Search.** Type `lab` in Search: only Lab report. Clear it: both.
17. **Edit in the table.** Pick Essay, tick Done, save the row: it stays ticked after a restart.
18. **Conflict.** Open Planner's Data tab in a second app window, or edit Essay there between picking and saving in the table: the table's save is refused with a version conflict and the row reloads.
19. **Panels.** In Compose, give the Form a title and make it foldable and start folded; save. It opens folded and unfolds on click. Narrow the window below 860 px: regions stack.

## Phase 12: blocks, clay and apps without lists

What has been seen so far is in [NATIVE.md](../phase12/NATIVE.md).

20. **No list needed.** Make a Text bench. The native dialog says only that it wants to save text to a file. Allow. There's no Data tab. Paste CSV: the result and the rows follow.
21. **Save.** Press Save the result… and choose a place. The file holds exactly the result. Press it again and cancel: it says "not saved".
22. **Document workspace.** Make one and allow. Open a PDF: pages show, and its text appears beside it. Change the text and save a copy. Open a text file the same way. Go to All apps and back: the file has to be picked again.
23. **Feed reader.** Give a feed address. The dialog names that site and nothing else. Allow: articles load. Pick one. Turn the network off and refresh: it says why it couldn't load. Make another and choose **Don't allow**: no app is made.
24. **Make a block.** All apps → Make a block → Write code. Try it, keep the result as a test, save the version, press New app with it.
25. **Extract.** In Compose, Shift-select two connected blocks → Make a component from these. Name it, save, and check the app does what it did. Restore the earlier version from History.
26. **Carry it over.** Workshop → Export. Under a second throwaway profile, Catalogue → Open a package file: what's inside, its access and its test results show before Install. Use it in an app there.
27. **Versions.** Start the next version, change it, save. In the app, pick the new version in Compose, save, then go back.
28. **Assistant** (needs your own key). Ask for a block that counts vowels. It shows code, tests and access before Install. Decline: nothing is installed.

## Phase 13: evolution

What has been seen so far is in [NATIVE.md](../phase13/NATIVE.md). Needs a model: your own key, or a server on this Mac that can call tools.

29. **Connect.** In a Text bench, Evolve → connect. With an OpenAI-style server, a **native** dialog names the address. Say no: nothing is kept. Say yes: it's connected. Anthropic has no address to ask about.
30. **Ask.** "Convert this CSV into JSON and let me choose columns". Steps appear as they finish. Go to Workspace and back: it carried on.
31. **Review.** It says what changes, what stays, what's new, the access in plain words, the test results, and how to undo it. The sample shows the new app. Your app hasn't changed.
32. **Access.** Approve. If it needs new access, a **native** dialog names it. Don't allow: same version, no new component in the Catalogue, and the proposal is still there. Approve again and Allow: the new version opens.
33. **Use it.** Paste real CSV and save the JSON. Quit and reopen: it still works.
34. **Say no, and stop.** Ask for something else and turn it down. Ask again and press Stop while it works. Both times the version number stays.
35. **Can't be done.** Ask it to send an email. It says it can't, and offers another way.
36. **Undo.** Make a second change, then History → Undo just this on the first. Only the first goes. Entries stay.
37. **Out of date.** With a proposal open, change the app in Compose and save. The proposal says it no longer fits.

## Record the result

Add to PHASES.md: the date, the build commit, macOS version, which steps passed, and anything that didn't.
