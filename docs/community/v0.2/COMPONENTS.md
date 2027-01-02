# Components in v0.2

32 new components, each an ordinary package: the source is in [`components/`](../../../components), and a copy with its digest ships in `apps/desktop/src/registry.json`. The 8 that shipped before are unchanged, byte for byte.

None of them has a special case in the app. 28 are sandboxed JavaScript with no access to anything. 4 are composites around the existing `matter.ask-model`.

Every one has typed ports, settings with defaults, a "How to use it" note with an example, and its own tests: 152 in all, run in the real sandbox by [`tests/components.test.ts`](../../../tests/components.test.ts).

## Rows and data

| Name | Package | What it does | Takes → gives |
|---|---|---|---|
| Read CSV | `matter.parse-csv@1.1.0` | Turns text from a spreadsheet into rows, with the column names and a count. | text → rows, columns, count, problem |
| Write CSV | `matter.make-csv@1.1.0` | Turns rows into CSV text that a spreadsheet can open. | rows → text, count |
| Read JSON | `matter.parse-json@1.0.0` | Turns JSON text into data other blocks can use, or says what's wrong with it. | text → data, valid, problem |
| Write JSON | `matter.format-json@1.0.0` | Turns data into JSON text, laid out to read or packed small. | data → text |
| Look Inside | `matter.look-inside@1.0.0` | Walks into nested data one name at a time and gives you the part you stop at. | data → value, rows, text, found |
| Choose Columns | `matter.map-rows@1.0.0` | Keeps the columns you name, renames them and reaches inside nested data. | rows → rows, count |
| Filter Rows | `matter.filter-rows@1.0.0` | Keeps the rows that match: contains, is, more than, empty and so on. | rows, search → rows, count |
| Sort Rows | `matter.sort-rows@1.1.0` | Puts rows in order by one column. | rows → rows |
| Group Rows | `matter.group-rows@1.0.0` | Groups rows by a column and counts or adds up each group. | rows → groups, count |
| Remove Duplicates | `matter.remove-duplicates@1.0.0` | Keeps the first of any rows that say the same thing. | rows → rows, removed |
| Check Rows | `matter.check-rows@1.0.0` | Separates rows that are complete and correct from rows that need fixing, and says why. | rows → good, bad, valid, problems |

## Text

| Name | Package | What it does | Takes → gives |
|---|---|---|---|
| Count Words | `matter.text-stats@1.0.0` | Counts the words, letters, lines and sentences in text, and how long it takes to read. | text → words, characters, lines, sentences, minutes |
| Find and Replace | `matter.find-replace@1.0.0` | Swaps one piece of text for another, everywhere it appears. | text → text, changed, problem |
| Find in Text | `matter.extract-pattern@1.0.0` | Pulls every email address, link, number or date out of text, or anything you describe with a pattern. | text → items, text, count, problem |
| Split Text | `matter.split-text@1.0.0` | Cuts text into a list: by line, paragraph, sentence, word or a mark of your own. | text → items, count |
| Join Text | `matter.join-text@1.0.0` | Puts a list together as one piece of text. | items → text |
| First Text | `matter.first-text@1.0.0` | Passes on the first connected text that has something in it. | first, second → text, used |
| Compare Text | `matter.compare-text@1.0.0` | Shows which lines were added and which were taken away between two texts. | before, after → text, same, added, removed |

## Numbers and dates

| Name | Package | What it does | Takes → gives |
|---|---|---|---|
| Calculate | `matter.calculate@1.0.0` | Works out a formula from up to four connected numbers. | a, b, c, d → result, problem |
| Percentage | `matter.percentage@1.0.0` | Works out a share, a rise or fall, or a percent of something. | first, second → result, text, problem |
| Convert Units | `matter.convert-units@1.0.0` | Changes a number from one unit to another: length, weight, volume, temperature and more. | value → result, text |
| Format Number | `matter.format-number@1.0.0` | Rounds a number and writes it out with commas, a currency sign or a unit. | value → text, rounded |
| Summarise Numbers | `matter.statistics@1.0.0` | The total, average, middle, smallest, largest and spread of a list of numbers. | rows → count, total, average, middle, smallest, largest, spread, summary |
| Days Between | `matter.date-difference@1.0.0` | Counts the days, weeks and working days between two dates. | start, end → days, weekdays, text, problem |

## Show

| Name | Package | What it does | Takes → gives |
|---|---|---|---|
| Data Table | `matter.data-table@1.0.0` | Shows rows as a table, with how many there are. | rows → count, columns |
| Chart | `matter.chart@1.0.0` | Draws rows as bars, a line or a pie. | rows → points |
| Markdown | `matter.markdown@1.0.0` | Shows Markdown as a formatted page: headings, lists, tables, quotes and code. | text → headings |
| Card | `matter.card@1.0.0` | A heading, a few words and one connected value, in the tone you choose. | value, note → text |

## AI

| Name | Package | What it does | Takes → gives |
|---|---|---|---|
| Summarise | `matter.summarise@1.0.0` | Asks your AI provider for a short summary of the connected text. | text, ask → text, done |
| Rewrite Text | `matter.rewrite-text@1.0.0` | Asks your AI provider to change text the way you describe: simpler, shorter, another tone or language. | text, ask → text, done |
| Pull Out Data | `matter.extract-data@1.0.0` | Asks your AI provider to turn untidy text into rows with the columns you choose. | text, ask → rows, data, done |
| Sort into Kinds | `matter.classify-text@1.0.0` | Asks your AI provider which of your kinds the connected text belongs to, and why. | text, ask → label, reason, done |

These need a model of your own. They ask for the `ai.generate` access before they can be used, send only what's connected, and only when someone presses the button. Without a key they say so and stop.

## What they do when things go wrong

- **Nothing connected:** an empty result and a line saying what to connect. Never an error.
- **Text that can't be read** (broken JSON, a bad formula or pattern): the `problem` output says what and where. The rest of the app carries on.
- **The wrong sort of thing** (a number where rows belong): the block shows an error, and nothing is passed on.
- **Too much:** a component may be given 1 MB, and a port carries at most 1 MB. Read CSV passes on the rows that fit and says how many it left out. Ten thousand rows sort, group and filter within the time limit. Compare Text gives up on lining up two long unrelated texts, and says so.

Limits and cancellation are the sandbox's, not the component's, and nothing about them changed. See [ARCHITECTURE.md](../../phase12/ARCHITECTURE.md), section 5.

## Drawing a component

New in the small language a component's `ui` is written in. All of it is optional, so older components draw as they did. An older Matter refuses a component that uses these, and names the part it doesn't know.

| Node | Takes | Draws |
|---|---|---|
| `table` | `from`, `columns`, `empty` | Rows, a hundred at a time |
| `chart` | `as` (`bar`, `line`, `pie`), `from`, `label`, `value`, `title`, `empty` | The one shared chart, with its numbers underneath |
| `markdown` | `from`, `empty` | A page. No HTML, no remote images, only safe links |
| `section` | `title`, `child`, `open` | Something that folds |
| `status` | `from` or `text`, `tone` | A message, and nothing while there's nothing to say |
| `metric` | `from`, `label` | One large figure |

And on nodes that were there: `text` takes `empty`; `when` takes `is`, to compare with a value; `input` takes `as: "date"`, `hint`, and `choices`, a list worked out while it runs, such as the columns that just arrived.

## Ready-made apps

| App | What it's for | Blocks |
|---|---|---|
| CSV workbench | Open a spreadsheet file, find the rows you want, put them in order and save them. | 11 |
| Data visualiser | Turn a spreadsheet file into a chart: group the rows, add them up and draw them. | 9 |
| Writing desk | Write in Markdown beside the finished page, with an outline and a word count. | 5 |
| Text toolkit | Clean up text, swap words, pull out addresses and dates, and see exactly what changed. | 11 |
| Document workbench | Open a PDF or text file, read it, clean up its text, find what's in it and save a copy. | 8 |
| JSON studio | Check JSON, tidy it, walk inside it and see any part as a table. | 10 |
| Handy sums | Percentages, units, dates and a calculator, side by side. | 4 |
| AI extraction workbench | Paste untidy text and your AI pulls out rows to check and save. Needs your own AI key. | 9 |

All but the last work offline with no key. They are graphs and nothing else; no code in the app knows their names. [`tests/starters.test.ts`](../../../tests/starters.test.ts) runs each one, and checks that two copies never share anything.
