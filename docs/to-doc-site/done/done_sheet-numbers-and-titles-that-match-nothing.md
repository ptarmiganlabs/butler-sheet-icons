<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- guide/concepts/sheet-blurring.md - a new section, #no-matching-sheet.
- guide/concepts/sheet-exclusion.md, dry-run.md, run-card.md and contact-sheet.md - what each of
  them shows, with a link to that section.
- guide/advanced/json-run-report.md - the field `unmatchedSheetSelectors`.
-->

# Sheet numbers and titles that match no sheet are reported

**Status:** pending publication
**Suggested target pages:** a new section in `/guide/concepts/sheet-blurring`, with a link to it from `/guide/concepts/sheet-exclusion`. Small changes in `/guide/concepts/dry-run`, `/guide/concepts/run-card`, `/guide/concepts/contact-sheet` and `/guide/advanced/json-run-report`. The publisher notes below have the details.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

Covers issue #1280.

1. /guide/concepts/sheet-blurring. Under "A blur tag must exist" there is a paragraph that starts
   with "Sheet numbers and titles are not checked this way". Its last sentence sends the reader to a
   dry run to look for rows without `blurred`. Replace that sentence with a link to a new section,
   for example "## A number or title that matches no sheet {#no-matching-sheet}". "What you see" and
   "What to do" below have the text for it.
2. /guide/concepts/sheet-exclusion, "Tips and troubleshooting": one bullet with a link to that section.
3. /guide/concepts/dry-run has two texts that need a sentence more:
   - "Why you would use it" says that a misspelled title "behaves exactly as if the option was never
     given". The thumbnails still come out that way, but the run now says so.
   - "Reading the report", the bullet on the `Would do` column, says to check the spelling when no
     row says `blurred`. For a title or a number, the NO MATCH line now names the value. For a sheet
     tag the advice is unchanged.
   The example report on that page is still right: every value in it matches.
4. /guide/concepts/run-card:
   - "Log levels" says that a real run at `--log-level warn` stays quiet. The NO MATCH lines are the
     one exception.
   - The bullet on match counts says that number and title rules are listed without counts. Add that
     a value that matched nothing is named in the RESULT block.
5. /guide/concepts/contact-sheet, "Overriding the choice: BSI_OUTPUT": `off` leaves out the blocks,
   but the NO MATCH lines are still printed.
6. /guide/advanced/json-run-report: a row for `unmatchedSheetSelectors` after `counts.sheets` in the
   field table, and the field in the example. "In the JSON report" below has both.
-->

---

**Applies to:** `create-sheet-thumbnails`, for Qlik Sense Enterprise on Windows and for Qlik Sense Cloud, in real runs and in dry runs. It is always on, and there is nothing to set.

## Summary

`--blur-sheet-number`, `--blur-sheet-title`, `--exclude-sheet-number` and `--exclude-sheet-title` pick sheets by their number or title. Butler Sheet Icons now tells you when a number or a title matches no sheet.

Before, nothing told you. A spelling mistake in `--blur-sheet-title` looked just like a run where everything went well, but the sheet you wanted to blur got a readable thumbnail.

## What you see

For each app, the log names the numbers and titles that match none of its sheets. At the end of the run, the `RESULT` block names the ones that matched no sheet in any app:

```text
app 1/2  11111111-1111-4111-8111-111111111111
  "Sales" -- 3 sheet(s), published
  no sheet matches --blur-sheet-title "Salse"
  ...
app 2/2  22222222-2222-4222-8222-222222222222
  "Finance" -- 2 sheet(s), published
  no sheet matches --blur-sheet-title "Margins", "Salse"
  ...
RESULT  ok
  apps          2 ok, 0 failed
  sheets        5 seen, 5 captured (1 blurred), 0 excluded
  NO MATCH      --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked
  ...
```

In this example, the sheet `Margins` is in the Sales app only. That is normal when the same options are used for several apps, so the end of the run does not mention it. `Salse` is in neither app, so it is most likely a mistake.

- **The lines at the end are warnings.** They are printed at `--log-level warn` too, where the rest of the `RESULT` block is not, and also with `BSI_OUTPUT=off`. The lines for each app are ordinary information.
- **A dry run** has the same lines at the end of its report, below `Summary:`.
- **On a colour terminal**, the contact sheet and the live view show them in yellow, below the counts. The live view leaves out the lines for each app.
- **Only apps that could be opened are counted.** If one app could not be opened, the line says how many were checked. The sheet may be in the app that is missing.

The run is not stopped, and its exit code does not change.

## What to do

Look at the value in the line:

- **A title** must be written exactly as in Qlik Sense, with the same capital letters and spaces. The sheet may also have been renamed.
- **A title from an environment variable** is always one title. `BSI_QSEOW_CST_BLUR_SHEET_TITLE=Margins,Budget` looks for a sheet called `Margins,Budget`. To name several sheets, use the option on the command line: `--blur-sheet-title "Margins" "Budget"`.
- **A number** is the sheet's place in the app, where 1 is the first sheet. The apps may have fewer sheets than you think.

If the value was meant for blurring, the sheet now has a readable thumbnail. Correct the value and run again, and the sheet gets a blurred one.

To find such a mistake before anything is changed, do a [dry run](/guide/concepts/dry-run) first.

Sheet tags and sheet status are not part of this. On Qlik Sense Enterprise on Windows, a tag that does not exist [stops the run](/guide/concepts/sheet-blurring#a-blur-tag-must-exist), and the plan at the start of the run shows how many sheets have the tag. A status that does not exist is refused.

## In the JSON report

With `--outputformat json`, the report has a new field with the same values as the lines at the end of the log. The name of the option comes without its dashes:

```json
"unmatchedSheetSelectors": [
  { "option": "blur-sheet-title", "value": "Salse" }
]
```

| `unmatchedSheetSelectors` | What it says                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A list with values        | These numbers and titles matched no sheet in any app that was checked                                             |
| `[]`                      | Every number and title matched a sheet, or none was given                                                         |
| `null`                    | Not known, because no app could be checked. Always `null` for `remove-sheet-icons`, which has none of the options |

The `schemaVersion` is still `1`.
