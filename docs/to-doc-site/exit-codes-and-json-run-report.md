# Exit codes that tell a partly failed run from a failed one, and a JSON report of every run

> **Target pages:**
>
> - `reference/commands.md`: replace the table under **Exit codes** and the **What counts as a failure** list with the sections below.
> - `guide/advanced/ci-cd.md`: add the **Upgrading to 6.0.0** section under **Exit codes and job status**.
> - A new page, `guide/advanced/json-run-report.md`, for **A JSON report of the run**. Link it from `reference/commands.md`, from `guide/advanced/ci-cd.md` and from the sidebar next to **CI/CD**.
> - `guide/interactive-mode.md`: one sentence: the wizard cannot be combined with `--outputformat json` (see below).
> - The option tables of the four run commands (`qseow create-sheet-thumbnails`, `qseow remove-sheet-icons`, `qscloud create-sheet-thumbnails`, `qscloud remove-sheet-icons`) gain `--outputformat`. Regenerate them with `npm run docs:cli-tables`; do not type the row by hand.
>
> **Requires Butler Sheet Icons 6.0.0 or later.** This is a breaking change: a run that used to exit `1` can now exit `2`.

---

## Exit codes

::: warning Changed in BSI 6.0.0
Until 6.0.0, a run in which some apps failed and a run in which every app failed both exited with `1`. They now exit with different codes. See [Upgrading to 6.0.0](/guide/advanced/ci-cd#upgrading-to-6-0-0) if a script or scheduler checks for `1` specifically.
:::

Every command reports its outcome in the process exit code:

| Exit code | Meaning                                                                                                                                                                                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | Everything the command was asked to do succeeded. For a run over apps: every app was processed.                                                                                                                                                                                                                                        |
| `1`       | Nothing succeeded. The command line was refused, the run stopped before its first app, every app failed, or the run stopped itself to protect the apps that were left (see below).                                                                                                                                                     |
| `2`       | Partly done: some of the work was done and some could not be. At least one app was processed, in full or in part, and at least one failed or was only partly done.                                                                                                                                                                     |
| `130`     | The run was stopped with Ctrl-C (SIGINT). See [Stopping a run](/guide/concepts/interrupting-a-run#exit-codes).                                                                                                                                                                                                                         |
| `143`     | The run was stopped with SIGTERM (`docker stop`, `kubectl delete pod`), or with a `stop` on standard input (`--stop-on-stdin`). See [Stopping a run](/guide/concepts/interrupting-a-run#exit-codes).                                                                                                                                   |
| `129`     | The terminal was closed or the connection dropped (SIGHUP). See [Stopping a run](/guide/concepts/interrupting-a-run#exit-codes).                                                                                                                                                                                                       |
| `141`     | The command's output pipe closed before it finished writing. During a run, the run first stops the way Ctrl-C stops it. See [Exit code 141](#exit-code-141). With `--outputformat json`, only when the log's pipe (standard error) closed: see [When the reader goes away](/guide/advanced/json-run-report#when-the-reader-goes-away). |

A stopped run always exits with `130`, `143` or `129`, or `141` when the program reading its log closed it, however many apps were done before it was stopped.

`2` is only ever reported by the four commands that work through apps: `create-sheet-thumbnails` and `remove-sheet-icons`, for both Qlik Sense Enterprise on Windows and Qlik Sense Cloud, whether you start them directly or from the wizard (`-i`, or the `interactive` command). Every other command (`browser`, `doctor`, `qscloud list-collections`) exits with `0` or `1`, as before.

### What exits with 1

- **A command line Butler Sheet Icons refuses**: a missing or misspelt option, or a value it does not accept. The reason is printed, and nothing else happens.
- **A run that stops before its first app**: the server or tenant cannot be reached, the certificate files are missing, the content library does not exist, a `--blur-sheet-tag` or `--exclude-sheet-tag` names a tag that does not exist in the Qlik Sense repository (see [A blur tag must exist](/guide/concepts/sheet-blurring#a-blur-tag-must-exist)), `--qliksensetag` names a tag that does not exist there (see [The tag must exist](/reference/qseow#qliksensetag-must-exist)), or the selection (`--appid`, `--qliksensetag`, `--collectionid`) matched no apps at all.
- **A run in which every app failed.**
- **A run that stopped itself.** With `--change-app-owner`, if Butler Sheet Icons cannot give an app back to its original owner, it changes no further owners and stops. That exits `1` even when earlier apps were processed, because an app may have been left with the wrong owner and needs your attention.

### What exits with 2

A run in which some of the work was done and some was not:

- **Some apps were processed and some failed.** One bad app does not stop the others: every selected app is still attempted, and the log and the run card at the end say which apps failed and why.
- **An app was only partly done.** One sheet that cannot be updated does not stop the others in its app either. When at least one sheet got its new thumbnail (or, for `remove-sheet-icons`, had its icon removed) and at least one could not, the app is **partly done**. A run whose only app was partly done exits `2` too.

The run card's result reads `PARTIAL` for such a run, not `FAILED`, and counts the partly done apps on their own: `apps  3 ok, 1 partial, 0 failed`.

What makes an app partly done, and what does not:

- **Sheets you left out on purpose do not count.** A sheet skipped by `--exclude-sheet-number`, `--exclude-sheet-title`, `--exclude-sheet-tag` or `--exclude-sheet-status`, or one that had no icon to remove, was not a failure. An app whose other sheets all succeeded was processed.
- **An app in which nothing was done failed.** If every sheet that was attempted failed, the app counts as failed, not partly done.
- **Some failures stop the whole app, and it counts as failed** however many sheets were done before them: the connection to the Qlik Sense engine was lost, the thumbnails could not be uploaded, or no sheet could be matched to a thumbnail that was taken.

The sheets that were done stay done: their new thumbnails are in place, and the run card counts them. Running the app again redoes every sheet in it, the ones that worked included, which does no harm.

### A dry run

`--dry-run` is graded the same way, on its planning: `0` when every app could be planned, `2` when some could not, `1` when none could.

---

## Upgrading to 6.0.0 {#upgrading-to-6-0-0}

::: danger Action may be required: BSI 6.0.0
A run in which **some** apps failed used to exit with `1`. From 6.0.0 it exits with `2`. So does a run in which an app was only partly done, even when it is the only app: a run over one app in which 11 of 12 sheets got their thumbnail used to exit `1`, and now exits `2`.
:::

**If your job treats any non-zero exit code as a failure, there is nothing to do.** That is how most schedulers, CI systems and Windows Task Scheduler behave by default, and it keeps working: `2` is non-zero.

**If a script checks for `1` specifically, update it.** For example, a script that retries a run when the exit code is `1` will not retry a partly failed run any more. Decide what `2` should mean for you. Usually it is "some apps need attention, but the run was worth doing":

::: code-group

```powershell [PowerShell]
butler-sheet-icons qseow create-sheet-thumbnails --host $env:BSI_HOST --qliksensetag "Nightly thumbnails"
switch ($LASTEXITCODE) {
    0 { Write-Host "All apps updated" }
    2 { Write-Host "Some apps could not be updated - check the log" }
    default { Write-Host "Run failed (exit code $LASTEXITCODE)"; exit $LASTEXITCODE }
}
```

```bash [Bash]
butler-sheet-icons qseow create-sheet-thumbnails --host "$BSI_HOST" --qliksensetag "Nightly thumbnails"
code=$?
case $code in
    0) echo "All apps updated" ;;
    2) echo "Some apps could not be updated - check the log" ;;
    *) echo "Run failed (exit code $code)"; exit $code ;;
esac
```

:::

If a program needs to know _which_ apps failed, rather than reading the log, use the [JSON run report](/guide/advanced/json-run-report).

---

## A JSON report of the run {#json-run-report}

> Proposed as its own page, `guide/advanced/json-run-report.md`.

For a program that runs Butler Sheet Icons (a scheduler, a pipeline, a monitoring script) the log is written for people. Add `--outputformat json` to any of the four run commands, and the run writes what a program can read instead: progress while it goes, and at the end a report of what was selected, what happened to each app and sheet, and how the run ended.

```bash
butler-sheet-icons qseow create-sheet-thumbnails --host sense.example.com --qliksensetag "Nightly thumbnails" --outputformat json > run-report.json
```

The option can also be set with an environment variable, like every other option: `BSI_QSEOW_CST_OUTPUTFORMAT`, `BSI_QSEOW_RSI_OUTPUTFORMAT`, `BSI_QSCLOUD_CST_OUTPUTFORMAT` or `BSI_QSCLOUD_RSI_OUTPUTFORMAT`. The default, `text`, changes nothing.

### Where things go

With `--outputformat json`:

- **Standard output carries JSON and nothing else:** a line for each step of the run while it goes, and the report when it ends.
- **The whole log goes to standard error**, as plain text, exactly as it would otherwise appear. Redirect it to a file if you want to keep it: `2> run.log`.

The report is written however the run ends: when every app succeeded, when some or all failed, when the run stopped before its first app, when it was stopped with Ctrl-C or `docker stop`, when the program reading its log closed it, and when it crashed. The exit code is the same as without the option.

There are two exceptions. One is a **command line that is refused**: a missing option, a misspelt one, or a value that is not accepted. Butler Sheet Icons never starts the run, so there is no report. It exits with `1`, the reason is on standard error, and standard output is empty. A program can therefore read an empty standard output with exit code `1` as "the command line is wrong".

The other is a program that **closes standard output itself** before the run ends, for example `| head -n 1`. The run carries on, but the report has nowhere to go. See [When the reader goes away](/guide/advanced/json-run-report#when-the-reader-goes-away).

### One JSON object per line

Standard output is a series of lines, each one compact JSON object followed by a line break (the format known as JSON Lines). This is different from `doctor check --outputformat json`, which prints one document spread over many lines.

Every line has a `type`. The last line is always the report, with `type` `run.done`. The lines before it report progress (see [Progress while the run goes](#progress-while-the-run-goes)).

A program that wants only the report reads standard output line by line and keeps the line whose `type` is `run.done`. With `jq`:

```bash
butler-sheet-icons qseow create-sheet-thumbnails ... --outputformat json | jq -c 'select(.type == "run.done")'
```

### Docker: do not use `-t`

With `docker run -t`, Docker gives the container a terminal and merges standard error into standard output. The report is still the last line, but the whole log comes before it, on the same stream.

Leave `-t` out when you want the report:

```bash
docker run --rm -v "$PWD/cert:/nodeapp/cert:ro" ptarmiganlabs/butler-sheet-icons:latest qseow create-sheet-thumbnails --host sense.example.com --apiuserdir INTERNAL --apiuserid sa_api --login-method skip --appid 4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f --outputformat json > run-report.json
```

`docker logs` keeps the two streams apart as well, as long as the container was started without `-t`.

### Not with the wizard

`--outputformat json` cannot be combined with `-i` / `--interactive`. The wizard asks its questions on standard output, where the report goes, so Butler Sheet Icons refuses the combination (exit code `1`). Run the wizard without it, then add `--outputformat json` to the command line the wizard shows at the end.

### What the report contains

An example, for a run over two apps where one failed (shortened, and spread over several lines here only to make it readable):

```json
{
    "type": "run.done",
    "schemaVersion": 1,
    "time": "2026-12-15T02:04:12.000Z",
    "tool": "butler-sheet-icons",
    "toolVersion": "6.0.0",
    "command": "qseow create-sheet-thumbnails",
    "dryRun": false,
    "startedAt": "2026-12-15T02:00:00.000Z",
    "finishedAt": "2026-12-15T02:04:12.000Z",
    "outcome": "partial",
    "exitCode": 2,
    "appsAttempted": 2,
    "interrupted": null,
    "stopped": null,
    "error": null,
    "selection": {
        "named": 0,
        "fromSelector": 2,
        "total": 2,
        "selector": { "option": "qliksensetag", "value": "Nightly thumbnails" }
    },
    "counts": {
        "apps": {
            "selected": 2,
            "attempted": 2,
            "succeeded": 1,
            "partial": 0,
            "failed": 1,
            "interrupted": 0,
            "notStarted": 0
        },
        "sheets": {
            "seen": 6,
            "captured": 5,
            "blurred": 1,
            "excluded": 1,
            "cleared": 0,
            "noIcon": 0
        }
    },
    "apps": [
        {
            "id": "4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f",
            "name": "Sales",
            "outcome": "success",
            "sheetCount": 6,
            "sheetsUpdated": 5,
            "durationMs": 61234,
            "sheets": [
                {
                    "n": 1,
                    "id": "b8f6e2a4-6d3c-4f8e-9a1b-2c3d4e5f6a7b",
                    "title": "Overview",
                    "action": "update",
                    "reason": null
                },
                {
                    "n": 2,
                    "id": "JmNqPq",
                    "title": "Margins",
                    "action": "blur",
                    "reason": "--blur-sheet-tag"
                },
                {
                    "n": 3,
                    "id": "e1c4a7d0-1b2c-4d3e-8f90-a1b2c3d4e5f6",
                    "title": "Drafts",
                    "action": "skip",
                    "reason": "--exclude-sheet-tag"
                }
            ]
        },
        {
            "id": "a3e0f5d2-000a-464f-998d-33d333b175d7",
            "name": "Finance",
            "outcome": "failed",
            "sheetCount": 4,
            "sheetsUpdated": null,
            "durationMs": null,
            "sheets": []
        }
    ]
}
```

| Field                     | What it says                                                                                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                    | Always `run.done` for the report.                                                                                                                                                                                                                                                                                         |
| `schemaVersion`           | The version of this layout. See [Keeping a program working across versions](#keeping-a-program-working-across-versions).                                                                                                                                                                                                  |
| `time`                    | When the line was written, in UTC. Every line has one.                                                                                                                                                                                                                                                                    |
| `tool`, `toolVersion`     | `butler-sheet-icons`, and the version that wrote the report.                                                                                                                                                                                                                                                              |
| `command`                 | The command that ran, for example `qscloud remove-sheet-icons`.                                                                                                                                                                                                                                                           |
| `dryRun`                  | `true` for a run with `--dry-run`, which changes nothing.                                                                                                                                                                                                                                                                 |
| `startedAt`, `finishedAt` | When the run started and ended, in UTC.                                                                                                                                                                                                                                                                                   |
| `outcome`                 | How the run ended, in one word. See the table below.                                                                                                                                                                                                                                                                      |
| `exitCode`                | The exit code the process ends with.                                                                                                                                                                                                                                                                                      |
| `appsAttempted`           | How many apps the run started on. `0` means the run stopped before its first app.                                                                                                                                                                                                                                         |
| `interrupted`             | `null`, or what stopped the run. A signal: `{ "signal": "SIGINT", "source": "signal" }`. A `stop` on standard input ([`--stop-on-stdin`](/guide/concepts/interrupting-a-run#stop-on-stdin)): `{ "signal": null, "source": "stdin" }`. The log closed by the program reading it: `{ "signal": null, "source": "output" }`. |
| `stopped`                 | `null`, or the app at which the run stopped itself and why: `{ "appId": "...", "reason": "..." }`.                                                                                                                                                                                                                        |
| `error`                   | `null`, or `{ "message": "..." }`: the first error that stopped the run, for example `Content library does not exist`. Errors that only failed one app are in the log, not here.                                                                                                                                          |
| `selection`               | How the apps were chosen: how many were named with `--appid` (`named`), how many came from `--qliksensetag` or `--collectionid` (`fromSelector`), how many that made in all (`total`), and which tag or collection (`selector`). `null` when the run stopped before selecting apps.                                       |
| `counts.apps`             | Apps by outcome. `notStarted` counts apps a stopped run never reached.                                                                                                                                                                                                                                                    |
| `counts.sheets`           | Sheets by what happened to them: `seen`, `captured`, `blurred`, `excluded`, and for `remove-sheet-icons`, `cleared` and `noIcon` (had no icon to remove).                                                                                                                                                                 |
| `apps`                    | One entry per app the run started on, in the order they were processed.                                                                                                                                                                                                                                                   |
| `apps[].outcome`          | `success`, `partial`, `failed` or `interrupted`.                                                                                                                                                                                                                                                                          |
| `apps[].name`             | The app's name, or `null` if the app failed before it could be read.                                                                                                                                                                                                                                                      |
| `apps[].sheetCount`       | Sheets in the app, or `null` if the app failed before they were read.                                                                                                                                                                                                                                                     |
| `apps[].sheetsUpdated`    | Sheets given a new thumbnail, or `null` when not known.                                                                                                                                                                                                                                                                   |
| `apps[].durationMs`       | How long the app took, in milliseconds, or `null`.                                                                                                                                                                                                                                                                        |
| `apps[].sheets`           | What happened to each sheet: its position `n`, its `id` (the sheet's id, as in the sheet's URL), its `title`, the `action` (`update`, `blur`, `skip` or `clear`) and the `reason` for a skipped or blurred sheet, which names the option or rule responsible.                                                             |

The run's `outcome`:

| `outcome`     | Meaning                                                 | Exit code             |
| ------------- | ------------------------------------------------------- | --------------------- |
| `success`     | Every app was processed.                                | `0`                   |
| `partial`     | Some of the work was done and some was not.             | `2`                   |
| `failed`      | No app was processed, or the run stopped itself.        | `1`                   |
| `not-started` | The run stopped before its first app. `error` says why. | `1`                   |
| `interrupted` | The run was stopped, by a signal or by a `stop`.        | `130`, `143` or `129` |

An app's `outcome` is `partial` when at least one of its sheets was done and at least one could not be: see [What exits with 2](/reference/commands#what-exits-with-2) for exactly what counts. Its `sheetsUpdated` says how many sheets got their new thumbnail. To find the apps worth running again, take every app whose `outcome` is not `success`.

### Progress while the run goes {#progress-while-the-run-goes}

Before the report, a run writes a line each time it moves on, so a program can show progress or react to one app without waiting for the whole run. The lines come in this order:

| `type`       | Written when                                                                        | Fields                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `run.start`  | Once, when the apps are chosen and before the first one.                            | `tool`, `toolVersion`, `command`, `dryRun`, `selection` (as in the report), and `appIds`, the apps in run order. |
| `app.start`  | Work on an app begins.                                                              | `appId`, its position `n`, and `total`, the number of apps in the run.                                           |
| `app.open`   | The app is open and its sheets are listed. This can take a while after `app.start`. | `appId`, `name`, `sheetCount`.                                                                                   |
| `sheet.done` | A sheet is done (see below).                                                        | `appId`, `sheetId`, and the sheet as the report shows it: `n`, `title`, `action`, `reason`.                      |
| `app.done`   | Work on the app has ended, whatever the outcome.                                    | `appId`, and the app as the report shows it: `name`, `outcome`, `sheetCount`, `sheetsUpdated`, `durationMs`.     |
| `run.done`   | The run has ended. This is the report.                                              | See [What the report contains](#what-the-report-contains).                                                       |

Every line also has `schemaVersion` and `time`. The progress lines carry the same values as the report: a `sheet.done` line and the report's entry for that sheet always agree, and so do an `app.done` line and the report's entry for that app.

A run over one app with two sheets, where the second sheet is excluded, writes these lines, followed by its `run.done` report:

```json
{"type":"run.start","schemaVersion":1,"time":"2026-12-15T02:00:00.000Z","tool":"butler-sheet-icons","toolVersion":"6.0.0","command":"qseow create-sheet-thumbnails","dryRun":false,"selection":{"named":1,"fromSelector":0,"total":1,"selector":null},"appIds":["4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f"]}
{"type":"app.start","schemaVersion":1,"time":"2026-12-15T02:00:00.010Z","appId":"4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f","n":1,"total":1}
{"type":"app.open","schemaVersion":1,"time":"2026-12-15T02:00:21.400Z","appId":"4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f","name":"Sales","sheetCount":2}
{"type":"sheet.done","schemaVersion":1,"time":"2026-12-15T02:00:24.950Z","appId":"4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f","sheetId":"b8f6e2a4-6d3c-4f8e-9a1b-2c3d4e5f6a7b","n":1,"title":"Overview","action":"update","reason":null}
{"type":"sheet.done","schemaVersion":1,"time":"2026-12-15T02:00:25.010Z","appId":"4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f","sheetId":"e1c4a7d0-1b2c-4d3e-8f90-a1b2c3d4e5f6","n":2,"title":"Drafts","action":"skip","reason":"--exclude-sheet-tag"}
{"type":"app.done","schemaVersion":1,"time":"2026-12-15T02:00:31.200Z","appId":"4d1b26e6-8e0e-47c5-8b9e-4d2a8a2c0e3f","name":"Sales","outcome":"success","sheetCount":2,"sheetsUpdated":1,"durationMs":31190}
```

What a `sheet.done` line means depends on the run:

- **`create-sheet-thumbnails`:** the sheet's thumbnail image was made (`update` or `blur`), or the sheet was left out (`skip`). The images are uploaded to Qlik Sense after the app's last sheet, so the app's `app.done` says whether that worked.
- **A dry run (`--dry-run`):** what a real run would do to the sheet. A dry run writes the same kinds of line, in the same order, as a real run, with `dryRun: true` on `run.start`, and changes nothing.
- **`remove-sheet-icons`:** the sheet's icon was removed (`clear`), or it had none (`clear`, with the reason `no icon currently set`).

A sheet that could not be done gets no `sheet.done` line; its app's `app.done` then has the outcome `failed`, and the log says why. An app that could not be opened gets `app.start` and `app.done`, with no `app.open` between them.

A run that is stopped with Ctrl-C, `docker stop`, a `stop` on standard input, or by its log being closed finishes the app it is on with an `app.done` whose outcome is `interrupted`, then writes the report. That `app.done` can be missing, so a script should not wait for it once a run has been stopped. It is missing when:

- a second Ctrl-C or `stop` stops the run at once;
- the app is still winding down eight seconds after the stop, and the run exits without waiting longer. The log then says `Shutdown did not finish within 8s`;
- the run cannot finish winding down at all. The log then says `The run was stopped, but its shutdown could not finish`.

The report is written in every case, and it is always the last line. A run that stops before its apps are chosen, for example because it cannot reach the server, writes the report alone.

To follow a run from a script, filter on `type`. For example, to print each app's outcome as it finishes:

```bash
butler-sheet-icons qseow create-sheet-thumbnails ... --outputformat json | jq -r --unbuffered 'select(.type == "app.done") | "\(.appId) \(.outcome)"'
```

### When the reader goes away {#when-the-reader-goes-away}

With `--outputformat json`, standard output carries only these lines. So if the program reading it stops reading before the run ends (for example `| head -n 1`, or a monitoring script that disconnects), Butler Sheet Icons does not stop the run halfway through an app:

- the run carries on to the end and finishes as usual;
- it says once, on standard error, that standard output was closed;
- it writes nothing more to standard output, so there is no report;
- it exits with the exit code the run would have had anyway.

Standard error is different: it carries the log. If the program reading it closes it during a run, Butler Sheet Icons stops the run the way Ctrl-C does. It closes the browser and puts back any app owner it changed with `--change-app-owner`. A session it started with `--login-method session` is ended. Any other sign-in is not signed out, as after Ctrl-C: the browser closes, and Qlik Sense ends that session when it times out. Then the run writes the report and exits with `141`. The report's `interrupted` field is `{ "signal": null, "source": "output" }`. If the run was already stopping, because of Ctrl-C, `docker stop` or a `stop` on standard input, the closed log changes nothing: the run keeps that stop's exit code and source. Nothing changes either if the report had already been written when the log was closed: the run exits with the code the report states.

Without `--outputformat json`, the log goes to standard output. If it is closed during a run, the run stops the same clean way and exits with `141`. Outside a run, for example `butler-sheet-icons browser list-available | head -3`, the command exits with `141` at once, as before.

### What the report never contains

The report says what happened, not how the run was set up. It never contains the API key, passwords, or the contents or paths of certificate files, and the server or tenant address is not one of its fields. The same holds for the progress lines before it.

Two things in it come from your setup, so check them before you share a report outside your organisation:

- **`selection.selector`** repeats the tag or collection the apps were chosen by, as you gave it to `--qliksensetag` or `--collectionid`.
- **`error.message`** is the error as Butler Sheet Icons logged it, and it can name the server, for example `getaddrinfo ENOTFOUND sense.example.com`. Credentials inside a message, such as a password in a URL, are replaced by `[REDACTED]`.

### Keeping a program working across versions {#keeping-a-program-working-across-versions}

`schemaVersion` is `1`. It stays `1` while fields are only added. It goes up when a field is renamed or removed, or when what a field or value means changes, and the release notes say so.

So that a program keeps working across upgrades:

- **Ignore fields you do not know.** New ones may appear in any release.
- **Skip lines whose `type` you do not know.** New kinds of progress line may appear in any release. The report is always the line whose `type` is `run.done`.
- **Expect an `action` you do not know.** A sheet's `action` (in the report and on `sheet.done` lines) may gain new values, for example for a sheet that could not be done.
- **Treat an `outcome` you do not know as "not a success".** Today's values are all listed above.
- **Check `schemaVersion`** and stop with a clear message if it is higher than the version your program was written for.
- **Take the exit code from `exitCode`** in the report, or from the process: they are always the same.
