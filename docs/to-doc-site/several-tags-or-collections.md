# Several tags or collections in one run

> Applies to Butler Sheet Icons 6.4.0 and later.
>
> Suggested places:
>
> - The configuration pages for client-managed Qlik Sense and Qlik Cloud, where they describe `--qliksensetag` and `--collectionid`.
> - The page about interactive mode: the section on the questions, below.
> - The description of the JSON run report: the section on `values`, below.
> - The option tables: generate them again. The value of the two options, and their descriptions, have changed.
> - The upgrade notes: the section "If a command names the option twice".

## What is new

You can now give several tags or collections in one run. Up to version 6.3.0 you had to start Butler Sheet Icons once for each of them.

| Qlik Sense                             | Option           | Commands                                           |
| -------------------------------------- | ---------------- | -------------------------------------------------- |
| Client-managed (Qlik Sense on Windows) | `--qliksensetag` | `create-sheet-thumbnails` and `remove-sheet-icons` |
| Qlik Cloud                             | `--collectionid` | `create-sheet-thumbnails` and `remove-sheet-icons` |

The run covers every app that has **at least one** of the tags, or is in at least one of the collections. An app that has two of the tags, or is also named by `--appid`, is updated once.

Commands and environment variables with one value work as before.

## On the command line

Write the values after each other, with spaces between them. Put quotes around a tag that has spaces in its name:

```bash
butler-sheet-icons qseow create-sheet-thumbnails --qliksensetag Sales Finance "Nightly thumbnails" ...
butler-sheet-icons qscloud create-sheet-thumbnails --collectionid 64a1f0c2 64a1f0d7 ...
```

You can also write them as one value with commas between them. Put quotes around the whole list:

```bash
butler-sheet-icons qseow create-sheet-thumbnails --qliksensetag "Sales,Finance" ...
```

## In an environment variable or a .env file

An environment variable holds one text, so use commas there:

```bash
BSI_QSEOW_CST_QLIKSENSE_TAG=Sales,Finance
```

The variables have not changed:

| Command                           | Variable                        |
| --------------------------------- | ------------------------------- |
| `qseow create-sheet-thumbnails`   | `BSI_QSEOW_CST_QLIKSENSE_TAG`   |
| `qseow remove-sheet-icons`        | `BSI_QSEOW_RSI_QLIKSENSE_TAG`   |
| `qscloud create-sheet-thumbnails` | `BSI_QSCLOUD_CST_COLLECTION_ID` |
| `qscloud remove-sheet-icons`      | `BSI_QSCLOUD_RSI_COLLECTIONID`  |

If a value is given on the command line, the environment variable is not used. A variable that is empty means no tag or collection, as before.

## Tags that have a comma in their name

In Qlik Sense, a tag may have a comma in its name, such as `North, south`. Butler Sheet Icons therefore asks the server first:

1. If there is a tag with the whole name, that one tag is used.
2. If there is no such tag, the value is read as a list with commas.

So a tag with a comma in its name works without anything special, also next to other tags on the command line:

```bash
butler-sheet-icons qseow create-sheet-thumbnails --qliksensetag "North, south" Sales ...
```

There is one limit: **in an environment variable, a tag with a comma in its name can only be alone.** `North, south,Sales` is read as the three tags `North`, `south` and `Sales`. Use the command line for that.

Interactive mode can't save such a choice of tags to a `.env` file either. It writes a comment about it in the file instead, and the command line that it prints has all the tags.

This is only about tags. The id of a collection never has a comma in it.

## If a command names the option twice

> **Check your scripts before you upgrade.** This is a change in what an existing command does.

If a command has the option twice, both values are now used. Up to version 6.3.0, only the last one counted, and nothing said so:

```bash
butler-sheet-icons qseow remove-sheet-icons --qliksensetag Sales --qliksensetag Finance ...
```

| Version         | Apps in the run                 |
| --------------- | ------------------------------- |
| Up to 6.3.0     | Those with the tag `Finance`    |
| 6.4.0 and later | Those with `Sales` or `Finance` |

With `remove-sheet-icons`, such a command now **removes the sheet icons from more apps than before**. With `create-sheet-thumbnails` it makes new thumbnails for more apps. `--collectionid` works in the same way.

Add `--dry-run` to see which apps a command covers without changing anything.

## When a value is wrong

**A tag or collection that does not exist** stops the run before the first app, as before. With several values, the message now names all that are missing:

```text
error: QSEOW CREATE THUMBNAILS 2: App tags not found in the Qlik Sense repository: --qliksensetag "Fnance", --qliksensetag "Slaes"
error: CLOUD CREATE THUMBNAILS 2: Collections 'col-x', 'col-y' do not exist on the Qlik Sense Cloud tenant. Check the --collectionid option.
```

If a missing tag was part of a list with commas, one more line says how the value was read:

```text
error: --qliksensetag "Sales,Fnance" was read as a list of 2 tag(s), because no tag has that whole name.
```

**A tag that exists but is on no app, or a collection without apps,** does not stop the run as long as there are other apps to update. The summary at the end warns about it:

```text
warn:   NO MATCH      --qliksensetag "Unused" matched no app
```

The warning is also shown with `--loglevel warn` and with `BSI_OUTPUT=off`. It is new for a single tag or collection too, when the run has apps from `--appid`. It does not change the exit code. A dry run says the same at the end of its report.

If there are no apps at all, the run stops with `No apps to process`, as before.

## What the run says

With several values, the line about the apps shows how many apps each one stands for:

```text
info:   apps          3   0 named by --appid, 3 matched by --qliksensetag "Sales" (2), "Finance" (2)
```

Here, one app has both tags, so there are three apps and not four.

## In interactive mode

`qseow create-sheet-thumbnails -i` now shows a list of the tags that are on at least one app, with the number of apps for each. Tick one or more. Before, the tag had to be typed.

`qscloud create-sheet-thumbnails -i` shows the list of collections as before, but you can now tick more than one. To use none, leave them all unticked. The choice "None" is gone.

Tags and collections that you gave on the command line or in a `.env` file are ticked already and are first in the list.

If the list of tags can't be read from the server, you type the tags instead, with commas between them.

## In the JSON run report

`selection.selector` has a new field, `values`, with the number of apps for each value:

```json
"selector": {
    "option": "qliksensetag",
    "value": "Sales,Unused",
    "values": [
        { "value": "Sales", "apps": 2 },
        { "value": "Unused", "apps": 0 }
    ]
}
```

`value` is still a text. With one tag or collection it is the same as before. With several, it has all of them with commas between them. Use `values` to read them one by one, as a tag may have a comma in its name.

An app that has two of the tags is counted at both, so the numbers can add up to more than `fromSelector`. The rest of the report, and its `schemaVersion`, are unchanged.
