<!--
DRAFT — not yet published.

Covers issue #1099: a --blur-sheet-tag or --exclude-sheet-tag that names a tag the Qlik Sense
repository does not have now stops the run before its first app, instead of matching nothing.

PUBLISHER NOTES:

1. TARGET PAGES:
   - `guide/concepts/sheet-blurring.md`: add **A blur tag must exist** (below) as a new section
     at the end of **Blurring by tag**, before **Related**.
   - `guide/concepts/sheet-exclusion.md`: under **Exclusion options**, after the
     `--exclude-sheet-tag` entry and its boxes, add the short paragraph from **The same check
     for --exclude-sheet-tag**, linking to the section on the blurring page.
   - `guide/concepts/dry-run.md`:
     - In **Things to check before running for real**, change the first bullet's last sentence
       from tags and titles to titles only: a tag that does not exist now stops the dry run
       itself (link to the blurring page's section).
     - In **Exit code**, add "a `--blur-sheet-tag` or `--exclude-sheet-tag` naming a tag that
       does not exist" to the list of what makes a dry run exit 1.
   - `guide/advanced/ci-cd.md`: add **Upgrading to 6.0.0** (below) to the section of that name,
     which `exit-codes-and-json-run-report.md` creates.

   - `reference/qseow.md`: regenerate the `qseow create-sheet-thumbnails` option table with
     `npm run docs:cli-tables`. The `--blur-sheet-tag` and `--exclude-sheet-tag` descriptions now
     say that the run stops if a tag does not exist. Do not edit the table by hand.

2. PUBLISH WITH `exit-codes-and-json-run-report.md`, which this change also updated (one more
   bullet under **What exits with 1**). Both describe 6.0.0.

3. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publishing time rather than trusting this note.
-->

# A sheet tag that does not exist stops the run before it starts

> **Requires Butler Sheet Icons 6.0.0 or later.** This is a breaking change: a run that used to
> succeed can now stop with exit code `1`.

## A blur tag must exist {#a-blur-tag-must-exist}

`--blur-sheet-tag` is how you keep sensitive sheets from being readable in the hub, so it matters
what happens when the tag it names is wrong.

Until 6.0.0, a tag that did not exist, because it was misspelled or had been renamed in the QMC,
simply matched no sheet. No sheet was blurred, Butler Sheet Icons uploaded readable thumbnails of
the sheets you meant to hide, and the run reported success.

From 6.0.0, Butler Sheet Icons checks every tag named by `--blur-sheet-tag` before it opens the
first app. If one does not exist in the Qlik Sense repository, the run does not start. Nothing is
captured and nothing is uploaded, and the run exits with code `1`.

The log says which tag was not found, and lists the tags that do exist so that a misspelling is
easy to spot:

```text
--blur-sheet-tag names a tag that does not exist in the Qlik Sense repository: "Confidental". Without it the sheets it should blur would get readable thumbnails, so the run was not started.
Tags that exist in the Qlik Sense repository (3): "Confidential", "Finance", "❌excludeSheetThumbnailUpdate".
Check the spelling of the tag, or create it in the QMC (Tags) and put it on the sheets (App objects). If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.
```

At most 25 tags are listed. On a site with more, the line ends with how many were left out.

### What is checked, and what is not

The check asks one question: does a tag with this name exist in the repository (**QMC > Tags**)?
It does not ask whether a sheet in a particular app carries the tag.

The repository is asked as the account named by `--apiuserdir` and `--apiuserid`. If Qlik Sense
security rules keep that account from reading a tag, the tag counts as missing even though you
can see it in the QMC, because Butler Sheet Icons could not find the sheets carrying it either.
Let the account read the tag, or use an account that can.

Tag names are compared the way Qlik Sense compares them, without regard to upper and lower case:
`finance` finds a tag named `Finance`. That is also how Butler Sheet Icons finds the sheets
carrying the tag, so a tag the check accepts is one that can match sheets.

A tag that is on sheets in some of your apps and not others is fine. Apps without a tagged sheet
are processed normally, and for each app the log says how many sheets carried the tag:

```text
Sheets carrying a tag named by --blur-sheet-tag: 0 (tags: Confidential)
```

When every tag exists, the log says so once per tag, before the first app:

```text
--blur-sheet-tag: tag "Confidential" exists in the Qlik Sense repository
```

If Butler Sheet Icons cannot ask the repository, for example because the repository service does
not answer, the run does not start either. A tag that cannot be checked is treated like one that
does not exist.

### The same check for `--exclude-sheet-tag` {#exclude-sheet-tag-must-exist}

`--exclude-sheet-tag` is checked the same way and at the same time. A misspelled exclude tag
would give thumbnails to the sheets you meant to leave alone, so it also stops the run before it
starts. The two options are checked separately, and the log names the option whose tag was not
found.

### Dry runs check too

`--dry-run` makes the same check. A dry run with a tag that does not exist stops with the same
messages and exit code `1`, so you find the mistake before the real run does.

### Sheet numbers and titles are not checked this way

`--blur-sheet-number` and `--blur-sheet-title` are not checked before the run. Blurring sheet 5
across a set of apps where some have fewer sheets is a normal thing to do. Check them in a dry
run: if a blur option matched nothing, no row in the `Would do` column says `blurred`.

### Qlik Sense Cloud

Nothing changes on Qlik Sense Cloud. Sheets cannot be tagged there, and Butler Sheet Icons
ignores both tag options with a warning, as before.

## Upgrading to 6.0.0

If a scheduled job passes `--blur-sheet-tag` or `--exclude-sheet-tag`
(`BSI_QSEOW_CST_BLUR_SHEET_TAG`, `BSI_QSEOW_CST_EXCLUDE_SHEET_TAG`) with a tag that does not
exist, for example one renamed in the QMC since the job was set up, the job used to succeed and
now fails with exit code `1`.

To find out before the next scheduled run, run the job's command once with `--dry-run` after
upgrading. If it stops at the tag check, correct the tag name, create the tag, or remove the
option.

A value made only of spaces counts as a tag name too, and no tag can have it. Such a value can
come from a scheduler's or a shell's environment, for example `set BSI_QSEOW_CST_BLUR_SHEET_TAG= `
with a stray space in a Windows batch file, or from a quoted value such as
`BSI_QSEOW_CST_BLUR_SHEET_TAG=" "` in a `.env` file. It now stops the run with
`--blur-sheet-tag " "` in the message. Remove the variable, or the space. An unquoted line in a
`.env` file is not affected: Butler Sheet Icons drops the spaces around it and reads it as no
tag at all.

With `--outputformat json`, a run stopped by this check reports `"outcome": "not-started"`, and
`error.message` names the option and the tag:

```json
"error": { "message": "Sheet tag not found in the Qlik Sense repository: --blur-sheet-tag \"Confidental\"" }
```
