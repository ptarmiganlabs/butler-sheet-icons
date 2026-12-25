<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- guide/advanced/json-run-report.md - #app-owners and #finding-an-app-to-give-back.
- guide/concepts/app-owner-change.md and interrupting-a-run.md - links to it.

The code has one more state than the draft and the page list, `kept`. It is left out on purpose: it
cannot occur on client-managed Qlik Sense, the only platform with `--change-app-owner`.
-->

# The JSON report names apps that have to be given back to their owner

**Status:** pending publication
**Suggested target pages:** a new section in `/guide/advanced/json-run-report`, with links to it from `/guide/concepts/app-owner-change` and `/guide/concepts/interrupting-a-run`. The publisher notes below have the details.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

Covers issue #1277.

1. /guide/advanced/json-run-report:
   - The field table gets a row for `appOwners`, right before `apps`: "`null`, or what happened to
     the owner of each app", with a link to the new section.
   - The example report is from a run without `--change-app-owner`, so it gets `"appOwners": null`
     right before `"apps"`.
   - The new section goes after "What stopped the run", for example as
     "### Apps that were given a temporary owner {#app-owners}". "What the report says" and
     "Finding an app that has to be given back" below have the text for it.
   - "What the report never contains" says that two things in the report come from your setup.
     This is a third one: see "Before you share a report" below.
   - "Keeping a program working across versions": a bullet about a `state` you do not know.
2. /guide/concepts/app-owner-change:
   - "If Butler Sheet Icons is killed", step 2, says that the summary lists the app. Add that the
     JSON report does too, with a link to the new section.
   - "The original owner could not be restored" and "The login user's objects could not be given
     back": one sentence each with the same link.
3. /guide/concepts/interrupting-a-run, the tip "With --change-app-owner (QSEoW)": the same link
   after the last sentence.
-->

---

**Applies to:** `qseow create-sheet-thumbnails`, when both `--change-app-owner` and `--outputformat json` are used.

## Summary

With `--change-app-owner`, Butler Sheet Icons makes the login user the owner of each app while it works on the app, and then gives the app back to its owner. If a run is cut off in the middle of an app, that last step may not happen, and somebody has to do it by hand.

The JSON report now tells you. A new field, `appOwners`, says what happened to the owner of each app, and who an app has to be given back to.

Before, only the log and the summary at the end of it said so. A program that runs Butler Sheet Icons and reads the report could not see that an app had been left with the wrong owner.

## What the report says

`appOwners` has one entry for each app whose owner Butler Sheet Icons looked up. This one is from a run that was cut off while it worked on the app `Sales`:

```json
"appOwners": [
  {
    "appId": "4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f",
    "appName": "Sales",
    "state": "changed",
    "from": "ACME\\anna",
    "to": "ACME\\joe",
    "notGivenBack": [
      {
        "id": "5f2a7c31-0d4e-4b6a-9c8f-1e2d3c4b5a69",
        "name": "Joe's notes",
        "objectType": "sheet"
      }
    ]
  }
]
```

JSON writes a backslash as two, so `"ACME\\anna"` is the user `ACME\anna`.

| Field              | What it says                                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `appId`, `appName` | The app                                                                                                                                                                                                       |
| `state`            | What happened to the app's owner. See the next table                                                                                                                                                          |
| `from`             | Who owned the app before the run                                                                                                                                                                              |
| `to`               | The login user, who owns the app while it is processed. `null` in a dry run with `--skip-login`, which cannot know who that is                                                                                |
| `notGivenBack`     | Objects in the app that belonged to the login user before the run, and that still have to be given back to the login user. An empty list when there are none. `name` is `null` for an object that has no name |

| `state`                                 | What it means                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `restored`                              | The app was given back to its owner                                                                                                  |
| `unchanged`                             | The login user already owned the app, so nothing was changed                                                                         |
| `change-failed`                         | The owner could not be changed. The app still has its owner, and was not processed                                                   |
| `changed-elsewhere`                     | Somebody else changed the owner while the app was processed, and Butler Sheet Icons left it that way. `from` is who owned it before  |
| `planned`                               | A dry run. A real run would change the owner, and then give the app back                                                             |
| `changing`, `changed`, `restore-failed` | **The login user may still own the app.** Give it back, see below                                                                    |
| `giving-back`, `give-back-failed`       | The app is back with its owner, but **the objects in `notGivenBack` may not be back** with the login user. Give them back, see below |

A run that comes to its end never leaves `changing`, `changed` or `giving-back` behind. You only see them when the run was cut off: by a second Ctrl-C or `stop`, by a shutdown that could not finish, or by a crash.

`appOwners` is `null` when the run did not use `--change-app-owner`, or stopped before it was ready to start on the first app. An app without an entry still has its owner: the run stopped, or the app failed, before anything was changed in it. So the list can also be empty.

## Finding an app that has to be given back

These commands show the entries that need somebody's attention. They show nothing when all is well:

::: code-group

```powershell [PowerShell]
$report = Get-Content run-output.jsonl | ConvertFrom-Json | Where-Object type -eq 'run.done'

$report.appOwners | Where-Object state -in 'changing', 'changed', 'restore-failed', 'giving-back', 'give-back-failed'
```

```bash [Bash]
jq 'select(.type == "run.done") | .appOwners[]?
  | select(.state | IN("changing", "changed", "restore-failed", "giving-back", "give-back-failed"))' run-output.jsonl
```

:::

For each entry, in this order:

1. **Give the app back to `from`.** In the QMC, under **Apps**, edit the app and set **Owner**. When the state is `giving-back` or `give-back-failed`, this has already been done.
2. **Then give each object in `notGivenBack` to `to`.** In the QMC, under **App objects**, edit the object and set **Owner**.

The order matters. When an app gets a new owner, Qlik Sense moves the previous owner's objects in the app along with it. So giving the app back also moves the login user's own objects, and they have to be given back after that.

Later versions may add new states. Let your program treat a state it does not know as something to look into.

If Butler Sheet Icons is killed outright, for example with `kill -9`, there is no report. The log is then the only record of who owned the app, as before.

## Before you share a report

`appOwners` has the names of users in your organisation, for example `ACME\anna`, and the names of apps and objects. Check it before you share a report outside your organisation.

The `schemaVersion` is still `1`, because a field was only added.
