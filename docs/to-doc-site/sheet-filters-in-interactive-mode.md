# Sheets to blur or exclude in interactive mode

> Applies to Butler Sheet Icons 6.4.0 and later.
>
> Suggested places:
>
> - The page about interactive mode: all of it. The section "Saving the answers to a .env file" adds to what the page says about saving.
> - The pages that describe how to blur or exclude sheets: a short note that an environment variable holds one title, tag, number or status, with a link to the page about interactive mode.
> - The upgrade notes: the section "Check what you saved with an earlier version".

This is about the questions that `qseow create-sheet-thumbnails` and `qscloud create-sheet-thumbnails` ask about which sheets to blur or exclude, and about saving the answers to a `.env` file.

## Check what you saved with an earlier version

> **Check this if you blur sheets to hide what is on them.** Up to version 6.3.0, interactive mode could lose or change what you answered about these sheets. The thumbnails were then readable, and nothing said so.

It happened in these cases:

- **A title or tag with a space in it**, such as `Sales overview`, was read as two: `Sales` and `overview`.
- **Several titles, tags, sheet numbers or statuses saved to a `.env` file** did not work in the next run. Titles and tags were read as one long name that no sheet has. Sheet numbers and statuses made the command stop with an error.
- **Sheets to blur in a `.env` file were not used** if you started with `butler-sheet-icons interactive` and answered no to the question about excluding or blurring sheets.

If you have used interactive mode for this, look at the thumbnails of the sheets that should be blurred, and at the sheet options in your `.env` file.

### Passwords and API keys

This is about everyone who has **saved without the credentials**, which is the default, to a `.env` file that had a password or an API key in it already. Up to version 6.3.0, that password or key was replaced with the text `<set this yourself>`. The next run that used the file could not sign in.

If your `.env` file has that text, put the password or key back. The file `.env.bak` has the contents from before the most recent save, so the old value may still be there.

## Typing titles and tags

Separate several titles or tags with commas. They may have spaces in them:

```text
? Sheets with this title will be blurred in the sheet icon update. Sales overview, Margins
```

These are the two titles `Sales overview` and `Margins`.

If a title has a comma in it, put double quotes around that title:

```text
? Sheets with this title will be blurred in the sheet icon update. "Margins, 2026", Sales overview
```

These are the two titles `Margins, 2026` and `Sales overview`. If such a title also has double quotes in it, write each of them twice: `"Say ""hi"", again"`. Quotes in other titles need nothing special, so `5" pipes` is written as it is.

Before, a space also separated two titles or tags. If you are used to typing `Sales Margins` for two titles, type `Sales, Margins` now. **Sheet numbers and app ids** can still be separated by spaces or commas.

## Values that you have given already

If a title, tag, number or status is given on the command line or in a `.env` file, the question shows it. Press Enter to use it as it is, or change it for this run.

You are asked about such a value even if you answer no to the question about excluding or blurring sheets. That way, a sheet that you have chosen to blur is not forgotten. To leave it out of this run, empty the answer: press Backspace until nothing is left, and then Enter.

This now works in the same way for both ways to start:

```bash
butler-sheet-icons interactive
butler-sheet-icons qseow create-sheet-thumbnails -i
```

With `butler-sheet-icons interactive`, the apps, tags and collections in your `.env` file are ticked already in the lists.

## Saving the answers to a .env file

An environment variable holds one text. For these options, it can therefore hold only **one** value:

| Option                                             | In a `.env` file                  |
| -------------------------------------------------- | --------------------------------- |
| `--exclude-sheet-title` and `--blur-sheet-title`   | One title                         |
| `--exclude-sheet-tag` and `--blur-sheet-tag`       | One tag                           |
| `--exclude-sheet-number` and `--blur-sheet-number` | One sheet number                  |
| `--exclude-sheet-status` and `--blur-sheet-status` | One status                        |
| `--appid`, `--qliksensetag` and `--collectionid`   | Several, with commas between them |

With several titles, tags, numbers or statuses, interactive mode now says so before it saves anything, and asks:

```text
  ✗ Not everything can be saved to .env:
    --blur-sheet-title: it has several values, and the variable can hold only one.

  A run that uses the file alone goes without what is listed here.
  The sheets to blur with --blur-sheet-title then get readable thumbnails.
  Use the command line shown above to run with all your answers.
? Save the rest anyway? (y/N)
```

- **No**, which is the default, leaves the `.env` file as it was. You come back to the review, where you can still run with all your answers.
- **Yes** saves the rest. In place of the value there is a comment, such as:

```text
# BSI_QSEOW_CST_BLUR_SHEET_TITLE could not be written: it has several values, and the variable can hold only one. Give it on the command line, with --blur-sheet-title.
```

If the file had an older value of that setting, it is removed, so that the next run does not use it.

> **For a scheduled task, give such options on the command line.** A run that uses the `.env` file alone does not know about the missing ones. It makes readable thumbnails of sheets that should be blurred, and does not warn about it.

You can copy the command line that interactive mode shows before the run. It has all your answers, apart from passwords and API keys:

```bash
butler-sheet-icons qseow create-sheet-thumbnails --blur-sheet-title 'Sales overview' 'Margins, 2026' ...
```

The settings in the `.env` file are still used for everything that is not on the command line.

Some single values can't be saved either, because of the characters in them, for example a text with both a single quote and certain backslashes. You get the same question and a comment in the file.

### Settings that you empty

If you empty an answer about apps, tags, collections or sheets and then save, the setting is now removed from the `.env` file. Before, the old value stayed there and was used in the next run. The text before the question "Update .env?" names the settings that will be removed.

A setting that you were not asked about stays in the file as it was.

### Passwords and API keys in the file

If you answer no to "Also write the credentials to the file?", a password or API key that is in the file already now stays as it is, also if you typed another one in interactive mode. You are told so after saving:

```text
Credentials that were in the file already have not been changed: BSI_QSEOW_CST_LOGON_PWD.
```

If the file has none, `<set this yourself>` is written in its place, as before. If you answer yes, the value in the file is replaced.

On Linux and macOS, saving now also keeps the permissions of the `.env` file. If you choose to write the credentials, only your user account can read the file, as before.

### When a file can't be updated

Interactive mode checks that nothing else in your `.env` file changes its meaning, and that no old value is left behind. If it can't be sure, it saves nothing and says which setting is the reason:

```text
Could not save: the old value of BSI_QSEOW_CST_BLUR_SHEET_TITLE could not be taken out of the file, and the next run would use it. Remove it from the file yourself, and save again.
```
