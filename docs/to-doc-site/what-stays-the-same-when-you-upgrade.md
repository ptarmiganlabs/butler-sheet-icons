# What stays the same when you upgrade

> **Target page:** `guide/advanced/ci-cd.md`. Add the section below after **Exit codes and job status**, and after the **Upgrading to 6.0.0** section that the exit-codes draft (`exit-codes-and-json-run-report.md`) adds there, before **Troubleshooting in CI**. Add a line to the page's **Related** list:
>
> `- [What stays the same when you upgrade](#what-stays-the-same-when-you-upgrade): what a script can rely on across releases`
>
> **Applies from Butler Sheet Icons 6.0.0.** Publish it with the 6.0.0 release, together with the exit-codes draft: it links to the JSON report page that draft creates.
>
> Nothing in the program changes. This states a promise that every release from 6.0.0 on keeps (issue #1101).

---

## What stays the same when you upgrade {#what-stays-the-same-when-you-upgrade}

A scheduled task, a pipeline or a container definition that runs Butler Sheet Icons depends on how it is called. The version number tells you when that can change.

- **A new major version** (the first number changes, for example from 6.4.0 to 7.0.0) can change something you have scripted. The release notes list every such change under **BREAKING CHANGES**, and say what to change. Read them before you upgrade.
- **Any other release** (from 6.0.0 to 6.1.0, or from 6.1.0 to 6.1.1) keeps the commands, options and environment variables you use, and what each of them does, and every exit code meaning what it meant. The one exception is a bug fix: a value that was accepted by mistake, and never did what the documentation says, can be refused. The release notes say when that happens.

### What you can rely on

These change only in a major version:

- **Command names, and their other names.** For example `qseow create-sheet-icons`, which is another name for `qseow create-sheet-thumbnails`.
- **Option names**, in their long and short forms.
- **Environment variable names.** That covers the variable that goes with each option, such as `BSI_QSEOW_CST_HOST` for `--host`, and the `BSI_` variables on the [Environment variables](/guide/concepts/environment-variables) and [Crash dumps](/guide/advanced/crash-dumps) pages, such as `BSI_OUTPUT` and `BSI_CRASH_DUMP_DIR`. It also covers four variables that other tools define and Butler Sheet Icons honours: `NO_COLOR` and `FORCE_COLOR` for colour in the log, `PUPPETEER_EXECUTABLE_PATH` for the browser to use (see [Browser detection and environment variables](/guide/concepts/browser-detection-and-environment-variables)), and `PUPPETEER_CACHE_DIR` for where downloaded browsers are kept (see [Browser cache directory](/guide/advanced/browser-cache-directory)).
- **The values an option accepts.** A value is removed only in a major version. A new value, such as a newly supported Qlik Sense release for `--sense-version`, can arrive in any release.
- **Which options you must give.** An option that you can leave out today does not become required outside a major version.
- **What an option does when you leave it out.** Its default stays the same, with one exception: `--sense-version` defaults to the newest Qlik Sense release that Butler Sheet Icons supports, so its default moves when support for a newer release is added. To keep it fixed, set `--sense-version`, or `BSI_QSEOW_CST_SENSE_VERSION`, to your server's version. See [Supported versions](/reference/supported-versions). A default that is a keyword keeps its name, but what it picks can change with the release: `--browser-version` defaults to `recommended`, the browser build that release was tested with, so a new release can bring a newer Chrome.
- **Exit codes and what they mean.** A situation that exits with a code today keeps that code. See [Exit codes](/reference/commands#exit-codes).
- **Where the output goes.** The log, and with `--outputformat json` the report, stay on the stream they use today.

The JSON report that `--outputformat json` writes has a version number of its own, `schemaVersion`, and its own rules for staying compatible. See [Keeping a program working across versions](/guide/advanced/json-run-report#keeping-a-program-working-across-versions).

### What can change in any release

Do not build a script on these. Any release can change them, a bug-fix release included:

- **The wording of log lines and messages**, their order and their colours. To tell how a run went, check its exit code, or use `--outputformat json`, rather than searching the log for a phrase.
- **The plan shown before a run and the summary shown after it.** They are written for people to read, and their layout changes.
- **The files and folders written under `--imagedir`**: their names and how they are laid out.
- **The contents of crash dumps.**

### What a release can add

Any release can add commands, options, environment variables, values an option accepts, and exit codes for situations that did not exist before. Nothing you already use changes when that happens, so a script keeps working as long as it does not depend on there being nothing new: for example, a script that reads the JSON report should ignore fields it does not know.
