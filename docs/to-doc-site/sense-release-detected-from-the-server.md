# Butler Sheet Icons finds out the Qlik Sense release itself

**Applies to:** `qseow create-sheet-thumbnails`, against client-managed Qlik Sense (QSEoW). Qlik Sense Cloud has no releases to choose between, and nothing changes there.

**Suggested target pages:** the section on `--sense-version` in the QSEoW configuration guide, the same section in troubleshooting, and the introduction to the QSEoW table on the supported versions page, which also needs a row for November 2026 (`2026-Nov`, checked with November 2026 Patch 1). The generated option table in the QSEoW reference has to be refreshed. The advice to always give `--sense-version` (configuration guide, CI/CD page) no longer holds, and the examples can do without the option.

::: warning Requires Butler Sheet Icons X.Y.Z or later
Earlier versions don't ask the server. They assume the newest release they know, unless `--sense-version` names another one.
:::

## What changed

When Butler Sheet Icons signs out of Qlik Sense, one of the ways it does so depends on which Qlik Sense release the server runs. You used to tell it the release with `--sense-version`, and had to remember to change that after upgrading Qlik Sense.

Now Butler Sheet Icons asks the server at the start of each run. `--sense-version` has a new value, `auto`, which is also the default. In almost every case you can leave the option out.

Qlik Sense November 2026 is now a release Butler Sheet Icons knows. Its value for `--sense-version` is `2026-Nov`.

The question goes to the Qlik Sense Repository Service, on the same port and with the same certificate the rest of the run uses. There is no new port to open and no new permission to give.

## If you already use `--sense-version`

Nothing changes for you. A release you name, with the option or with the `BSI_QSEOW_CST_SENSE_VERSION` environment variable, is used as it is, and the server is not asked.

To let Butler Sheet Icons find out instead, remove the option from your scripts, and the variable from your environment or `.env` file. You can also set either of them to `auto`. An option on the command line wins over the variable.

## Seeing which release a run uses

The plan that is shown at the start of a run has a line for it. It is there on a dry run too, so `--dry-run` is a safe way to check:

```text
info:   release       2026-May   detected from repository build 31.62.3.0
```

The _repository build_ is the version number of the repository service on your server. It is not the same number as the Qlik Sense version in the hub or the QMC.

The text after the release says where it came from:

| Text                                                        | Meaning                                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| `detected from repository build ...`                        | The server was asked, and its answer is a release Butler Sheet Icons knows. |
| `given with --sense-version or BSI_QSEOW_CST_SENSE_VERSION` | You named the release.                                                      |
| `the newest of 3 that fit repository build ...`             | The server's answer fits several releases. See below.                       |
| `the newest known, for the newer repository build ...`      | The server is newer than the releases Butler Sheet Icons knows. See below.  |
| `assumed, as the server did not say`                        | The server could not be asked, or its answer could not be used. See below.  |

## Warnings you may see

None of these stop the run. Thumbnails are created as usual. The release only matters if signing out the normal way does not work, and then at most the sign-out fails.

### The release could not be found out

```text
warn: QSEOW: Could not find out which Qlik Sense release the server runs: no answer within 5 seconds. The run goes on as if it were 2026-Nov. To name the release yourself, use --sense-version.
```

The server did not answer in time, refused the question, or gave an answer without a usable version number. The reason is in the message. Butler Sheet Icons then assumes the newest release it knows. If your server runs another one, name it with `--sense-version`.

### The server is newer than Butler Sheet Icons knows

```text
warn: QSEOW: The server's repository build 31.99.0.0 is newer than the Qlik Sense releases this version of Butler Sheet Icons knows. The run goes on as if it were 2026-Nov, the newest one it knows.
```

You have probably upgraded Qlik Sense to a release that came out after your version of Butler Sheet Icons. Check whether there is a newer version of Butler Sheet Icons.

### Several releases fit

```text
warn: QSEOW: The server's repository build 31.20.1.0 can be one of several Qlik Sense releases: 2022-Nov, 2023-Feb, 2023-May. The run goes on as if it were 2023-May. To name the release yourself, use --sense-version.
```

This can happen on servers from November 2022 to May 2023, which Butler Sheet Icons can't tell apart. Name the release with `--sense-version` and the warning goes away.

## When to name a release yourself

- One of the warnings above appears and you know which release the server runs.
- The log says that Butler Sheet Icons could not sign out, and that it is not sure of the release.
- The release on the plan is wrong. Please also [report it](https://github.com/ptarmiganlabs/butler-sheet-icons/issues/new), with the repository build from the plan and the Qlik Sense release you run.

```bash
butler-sheet-icons qseow create-sheet-thumbnails --sense-version 2025-Nov ...
```

The accepted values are in the option table of the QSEoW reference, and in `butler-sheet-icons qseow create-sheet-thumbnails --help`. If you name a release, remember to change it when you upgrade Qlik Sense.
