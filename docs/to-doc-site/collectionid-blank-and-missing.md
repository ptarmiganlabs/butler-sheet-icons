# `--collectionid`: a blank value means no collection, and the refusal names the option

**Target pages** (doc site, `next` branch):

- The Qlik Sense Cloud command reference (`/reference/qscloud`), section "Selecting apps"
  (`#selecting-apps`). Both commands link to it.
- The troubleshooting page (`/guide/troubleshooting`), next to "`No apps to process`".

Applies to Qlik Sense Cloud only, from BSI 6.0.0: `qscloud create-sheet-thumbnails` and
`qscloud remove-sheet-icons`.

## What changed

### A value of only spaces means "no collection"

An empty `--collectionid` has always meant that no collection is used. A value made only of spaces
now means the same. Before, Butler Sheet Icons looked for a collection with that id, did not find
it, and stopped the run, even when `--appid` named the apps to work on:

```text
error: CLOUD CREATE THUMBNAILS 2: Collection '   ' does not exist
```

Such a value is easy to get from a scheduler or a script that fills in
`BSI_QSCLOUD_CST_COLLECTION_ID` (create-sheet-thumbnails) or `BSI_QSCLOUD_RSI_COLLECTIONID`
(remove-sheet-icons) from a variable that turns out to be empty.

Now:

- **with `--appid`**, the run goes on with the apps named there;
- **without `--appid`**, there is nothing to work on, and the run stops with exit code `1` as it
  does when neither option is given:

    ```text
    error: No apps to process. Check the --appid and --collectionid options.
    ```

### The message names the option

When `--collectionid` names a collection that is not on the tenant, the run still stops before it
touches any app, with exit code `1`. The message now says which option to look at:

```text
error: CLOUD CREATE THUMBNAILS 2: Collection '6547e7e0d0b3b0c1e4e0f1a2' does not exist on the Qlik Sense Cloud tenant. Check the --collectionid option.
```

`qscloud remove-sheet-icons` gives the same message, starting with `CLOUD REMOVE THUMBNAILS 3`.
With `--outputformat json`, `error.message` has the text from `Collection` on.

What to check:

- **Is it the collection's id?** `--collectionid` takes the id, not the name. `Finance` is refused
  even when there is a collection with that name.
  `butler-sheet-icons qscloud list-collections` shows the id of each collection.
- **Where is the value set?** It can come from the command line, from the environment variable
  named above, or from a `.env` file in the folder the run starts from.

A tenant that cannot be reached, or does not answer properly, is reported with its own message, as
before.

## Suggested edits

- **Reference page, "Selecting apps":** after the paragraph about `list-collections`, add: "A
  `--collectionid` that is empty or only spaces means no collection. One that names a collection
  that is not on the tenant stops the run before any app is touched, with exit code `1`, even when
  `--appid` is given as well."
- **Troubleshooting page:** add a section "`Collection '…' does not exist`" with the new message
  and the two checks above.

The message text and the meaning of a value of only spaces need BSI 6.0.0 or later. That a missing
collection stops the run is not new.
