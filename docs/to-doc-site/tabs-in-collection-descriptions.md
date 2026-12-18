# Fixed: a tab in a collection's description no longer stops `list-collections`

**Status:** pending publication
**Suggested target pages:** `/guide/troubleshooting`
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

---

**Applies to:** `qscloud list-collections`, and the interactive mode of every command that has one.

If you search your logs for this message, this page is about it:

```
error: LIST COLLECTIONS 3: Table data must not contain control characters.
```

## What was wrong

`qscloud list-collections` shows the collections on a Qlik Cloud tenant as a table. If the name or description of **any** collection contained a tab character, the command stopped with the message above and listed nothing. Tabs are hard to see, and usually arrive when text is pasted from a spreadsheet or a document.

The interactive mode could stop with the same message. It happened when it was about to show the summary of your answers, if one of them contained a tab.

## What happens now

The table shows a space where the tab was. The same goes for other invisible control characters. Line breaks are still shown as line breaks.

Only what the table shows has changed:

- `--outputformat json` gives the name and description exactly as they are in Qlik Cloud, and was never affected.
- In the interactive mode, the run uses the answer as you gave it.

## If you use an earlier version

Run the command with `--outputformat json`, or remove the tab from the collection's name or description in Qlik Cloud.
