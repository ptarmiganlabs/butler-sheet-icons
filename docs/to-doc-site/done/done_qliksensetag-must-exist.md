<!--
DRAFT — not yet published.

Covers issue #1286: a --qliksensetag that names a tag the Qlik Sense repository does not have now
stops the run before its first app, in `qseow create-sheet-thumbnails` and in
`qseow remove-sheet-icons`, instead of selecting no apps.

PUBLISHER NOTES:

1. TARGET PAGES:
   - `reference/qseow.md`:
     - Under **Selecting apps** (create-sheet-thumbnails), add **The tag must exist** (below) as
       a new subsection after the paragraph ending "If neither matches anything, the run reports
       `No apps to process` and exits 1".
     - In the **remove-sheet-icons** section, after "If neither `--appid` nor `--qliksensetag`
       matches anything, ...", add one sentence: the tag must exist here too, and the run stops
       before it changes any app if it does not, linking to the subsection above.
     - Regenerate both option tables with `npm run docs:cli-tables`: the `--qliksensetag`
       descriptions now say that the run stops if the tag does not exist. Do not edit the tables
       by hand.
   - `guide/configuration/qseow.md`, **Tag-Based Updates**: after step 3, add that the tag must
     exist in **QMC > Tags** before the run, and that a misspelled tag stops the run with exit
     code `1`, linking to the subsection in the reference.
   - `guide/troubleshooting.md`, **`No apps to process`**: "a tag that no app carries" stays a
     cause. Add that from 6.0.0 a tag that does not exist at all no longer ends here: it stops the
     run earlier, with the message in **What you see** below.
   - `guide/concepts/dry-run.md`, **Exit code**: add "a `--qliksensetag` naming a tag that does
     not exist" to what makes a dry run exit 1.
   - `guide/advanced/ci-cd.md`: add **Upgrading to 6.0.0** (below) to the section of that name,
     which `exit-codes-and-json-run-report.md` creates.

2. PUBLISH WITH `sheet-tags-must-exist.md` (the same check for `--blur-sheet-tag` and
   `--exclude-sheet-tag`, with the same kind of messages) and `exit-codes-and-json-run-report.md`,
   which this change also updated (one more clause under **What exits with 1**, linking to
   `/reference/qseow#qliksensetag-must-exist`). All three describe 6.0.0. The two tag pages stay separate pages because they land on
   different pages of the site: sheet tags on the blurring and exclusion pages, this one where
   apps are selected.

3. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publishing time rather than trusting this note.
-->

# A `--qliksensetag` that does not exist stops the run before it starts

> **Requires Butler Sheet Icons 6.0.0 or later.** This is a breaking change: a run that used to
> succeed can now stop with exit code `1`.

## The tag must exist {#qliksensetag-must-exist}

`--qliksensetag` picks the apps a run works on: every app carrying the tag. So it matters what
happens when the tag it names is wrong, because it was misspelled or renamed in the QMC.

Until 6.0.0, a tag that did not exist simply matched no apps:

- **Without `--appid`**, the run stopped with `No apps to process`. That is the same message as for
  a tag that exists but has not been put on any app yet, so nothing told you the tag itself was
  wrong.
- **With `--appid`**, the apps named by `--appid` were processed and the tag silently added
  nothing. A misspelled tag in a scheduled job could go unnoticed for a long time.

From 6.0.0, Butler Sheet Icons checks the tag before it reads the list of apps. If the tag does
not exist in the Qlik Sense repository, the run does not start, and it exits with code `1`. This
applies to both commands that take `--qliksensetag`:

- `qseow create-sheet-thumbnails`: no thumbnail is captured or uploaded.
- `qseow remove-sheet-icons`: no app is opened, and no sheet icon is removed.

### What you see

The log says which tag was not found, and lists the tags that do exist so that a misspelling is
easy to spot:

```text
--qliksensetag names a tag that does not exist in the Qlik Sense repository: "Montly". Without it the apps it should select would be left out of the run, so the run was not started.
Tags that exist in the Qlik Sense repository (3): "Finance", "Monthly", "updateSheetThumbnails".
Check the spelling of the tag, or create it in the QMC (Tags) and put it on the apps (Apps). If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.
```

At most 25 tags are listed. On a site with more, the line ends with how many were left out.

When the tag exists, the log says so once, before the list of apps is read:

```text
--qliksensetag: tag "Monthly" exists in the Qlik Sense repository
```

### What is checked, and what is not

The check asks one question: does a tag with this name exist in the repository (**QMC > Tags**)?
It does not ask whether any app carries the tag.

- **A tag that exists but is on no app** behaves as before. Without `--appid`, the run stops with
  `No apps to process` and exit code `1`. With `--appid`, the apps named by `--appid` are
  processed.
- **The repository is asked as the account named by `--apiuserdir` and `--apiuserid`.** If Qlik
  Sense security rules keep that account from reading a tag, the tag counts as missing even
  though you can see it in the QMC, because Butler Sheet Icons could not find the apps carrying
  it either. Let the account read the tag, or use an account that can.
- **Upper and lower case do not matter.** Tag names are compared the way Qlik Sense compares them:
  `monthly` finds a tag named `Monthly`. That is also how Butler Sheet Icons finds the apps
  carrying the tag, so a tag the check accepts is one that can match apps.
- **Names with special characters work as before.** A tag such as `Q1'25` or `R&D` is checked and
  found like any other.
- **If the repository cannot be asked**, for example because the repository service does not
  answer, the run does not start either. A tag that cannot be checked is treated like one that
  does not exist.

### Dry runs check too

`--dry-run` makes the same check, for both commands. A dry run with a tag that does not exist
stops with the same messages and exit code `1`, so you find the mistake before the real run does.

### An empty value is still no tag

An empty `--qliksensetag`, or one made only of spaces, means no tag, as it did before: apps are
selected by `--appid` alone, and nothing is checked. Such a value can come from a scheduler's or a
shell's environment, for example a stray space in `set BSI_QSEOW_CST_QLIKSENSE_TAG= ` in a Windows
batch file, or from [interactive mode](/guide/interactive-mode) if you answer its tag question with
spaces.

This is different from `--blur-sheet-tag` and `--exclude-sheet-tag`, where a value made only of
spaces counts as a tag name and stops the run. For `--qliksensetag`, the run selected no apps
from such a value before 6.0.0 either, so reading it as no tag changes nothing for your jobs.

Spaces around a tag name are another matter: they are part of the name. A trailing space in
`set BSI_QSEOW_CST_QLIKSENSE_TAG=Monthly ` asks for the tag `"Monthly "`, and when the repository
has no tag by that name, the message shows the space inside the quotes.

### The interactive mode

[Interactive mode](/guide/interactive-mode) for `qseow create-sheet-thumbnails` already asked
again when a tag you typed, or one already set in your environment or `.env` file, was carried by
no app. A command it builds therefore never names a tag that does not exist, and nothing changes
there.

### Qlik Sense Cloud

This change is about Qlik Sense Enterprise on Windows. On Qlik Sense Cloud, apps are picked with
`--collectionid` instead, and this change does not affect it.

## Upgrading to 6.0.0

Check every scheduled job that passes `--qliksensetag`, on the command line or in the
`BSI_QSEOW_CST_QLIKSENSE_TAG` (create-sheet-thumbnails) or `BSI_QSEOW_RSI_QLIKSENSE_TAG`
(remove-sheet-icons) environment variable:

- **A job that also passes `--appid`** used to succeed while its tag did not exist: it processed
  the named apps and nothing else. It now fails with exit code `1` and processes no app at all.
- **A job without `--appid`** already failed with exit code `1` (`No apps to process`). It still
  fails, now earlier and with a message that names the tag.

To find out before the next scheduled run, run the job's command once with `--dry-run` after
upgrading. If it stops at the tag check, correct the tag name, create the tag in the QMC and put
it on the apps, or remove the option.

With `--outputformat json`, a run stopped by this check reports `"outcome": "not-started"`, and
`error.message` names the option and the tag:

```json
"error": { "message": "App tag not found in the Qlik Sense repository: --qliksensetag \"Montly\"" }
```
