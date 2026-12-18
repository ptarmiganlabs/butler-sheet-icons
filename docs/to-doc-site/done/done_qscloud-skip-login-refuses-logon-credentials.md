<!--
DRAFT — not yet published.

Covers issue #1198: on Qlik Sense Cloud, `--logonuserid` or `--logonpwd` given alongside
`--skip-login` now stops the run before it connects, instead of being ignored with a warning.
Qlik Sense Enterprise on Windows already refused the combination, so the two platforms now behave
the same.

PUBLISHER NOTES:

1. TARGET PAGES:
   - `guide/configuration/qlik-sense-cloud.md`, **SSO Environments**: the first bullet of the
     "Changed in BSI 5.3.0" tip says the credentials "are ignored with a warning; a future major
     release will refuse the combination". That release is 6.0.0. Shorten the bullet to what
     5.3.0 changed (the credentials stopped being required with `--skip-login`), and add
     **Logon credentials are refused alongside --skip-login** (below) after the tip, under a
     `::: warning Changed in BSI 6.0.0` callout.
   - `guide/troubleshooting.md`, **If you use `--skip-login` on Qlik Sense Cloud**: the paragraph
     starting "From 5.3.0, `--logonuserid` and `--logonpwd` are not needed alongside
     `--skip-login`" gets one more sentence: from 6.0.0 they must not be given, linking to the
     section above. Add the error message quoted below as a symptom, so a search for it lands on
     the fix.
   - `guide/advanced/ci-cd.md`: add **Upgrading to 6.0.0** (below) to the section of that name,
     which `exit-codes-and-json-run-report.md` creates.
   - `reference/qscloud.md`: regenerate the `qscloud create-sheet-thumbnails` option table. The
     `--skip-login` description now says the logon options must not be given:

         npm run docs:cli-tables -- ../butler-sheet-icons-docs/docs/reference/qscloud.md --write

     Do not edit the table by hand.

2. PUBLISH AFTER `exit-codes-and-json-run-report.md`, which creates the **Upgrading to 6.0.0**
   section this draft adds to. Both describe 6.0.0.

3. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publishing time rather than trusting this note.
-->

# Qlik Sense Cloud: logon credentials are refused alongside --skip-login

> **Requires Butler Sheet Icons 6.0.0 or later.** This is a breaking change: a Qlik Sense Cloud
> run that used to succeed with a warning now stops with exit code `1`.

## Logon credentials are refused alongside --skip-login {#skip-login-refuses-logon-credentials}

`--skip-login` tells Butler Sheet Icons that the browser is already signed in to Qlik Sense Cloud,
so it types nothing into a login page. A user id or password given as well is never used.

Until 5.3.0, Qlik Sense Cloud required `--logonuserid` and `--logonpwd` even with `--skip-login`,
so many jobs that use `--skip-login` pass them. From 5.3.0 to 5.x, such a job ran with this
warning, and the credentials were ignored:

```text
warn: CLOUD: --skip-login is set, so nothing is typed into a login page, but --logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are set as well. They are ignored. A future major release will refuse this combination.
```

From 6.0.0, the run does not start. Butler Sheet Icons stops before it connects to the tenant:
nothing is captured, nothing is uploaded, and the run exits with code `1`. The log names the
options and the environment variables that are set, never their values:

```text
error: CLOUD CREATE THUMBNAILS 2: CLOUD: --skip-login is set, so nothing is typed into a login page, but --logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are set as well. Remove them - from the command line, the environment and any .env file - or drop --skip-login.
```

When only one of the two is set, the message names that one.

### Why refuse them

A credential that is never used is, at best, clutter in the job. At worst it is a sign that you
expect the run to sign in as that user, when it actually works as whoever the browser profile is
signed in as. Qlik Sense Enterprise on Windows has always refused logon credentials alongside its
`--skip-login`, for the same reason. The two platforms now behave the same.

### Where the credentials can come from

The check looks at the values the run actually gets, wherever they come from:

- the command line: `--logonuserid` and `--logonpwd`;
- environment variables: `BSI_QSCLOUD_CST_LOGON_USER_ID` and `BSI_QSCLOUD_CST_LOGON_PWD`, set
  in the scheduler, the shell, or the Docker container;
- a `.env` file in the folder the job runs from. A `.env` written for an earlier job that signed
  in with a password is an easy one to overlook.

A variable set to nothing, such as a `BSI_QSCLOUD_CST_LOGON_PWD=` line in a `.env` file, counts
as not set, and does not stop the run.

### Dry runs check too

`--dry-run` makes the same check, before it connects. A dry run with credentials alongside
`--skip-login` stops with the same message and exit code `1`.

### The interactive wizard

When `--logonuserid` or `--logonpwd` is already set before the wizard starts, for example in a
`.env` file, the wizard refuses a yes to its `--skip-login` question and asks it again, instead of
letting the run fail after every other question has been answered:

```text
--logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are already set, and the run refuses logon credentials alongside --skip-login. Answer no, or remove them - from the command line, the environment and any .env file - and start again.
```

### Qlik Sense Enterprise on Windows

Nothing changes there. `qseow create-sheet-thumbnails --skip-login` has refused
`--logonuserdir`, `--logonuserid` and `--logonpwd` since the option was added.

## Upgrading to 6.0.0

If a Qlik Sense Cloud job uses `--skip-login` (or `BSI_QSCLOUD_CST_SKIP_LOGIN=true`) and also
passes `--logonuserid` or `--logonpwd`, on the command line or through
`BSI_QSCLOUD_CST_LOGON_USER_ID` or `BSI_QSCLOUD_CST_LOGON_PWD`, it used to succeed with a warning
and now fails with exit code `1`.

Remove the two credentials from the job: from its command line, from the scheduler's or the
container's environment, and from any `.env` file in the folder it runs from. Removing them
changes nothing else about the run, since they were never used.

If the job's log from a 5.3.0 or later run has the warning quoted above, the job needs this
change. To find out before the next scheduled run, run the job's command once after upgrading,
from the same folder and with the same environment, and add `--dry-run`. If a credential is still
set anywhere, the dry run stops at this check, before it connects to the tenant.

With `--outputformat json`, a run stopped by this check reports `"outcome": "not-started"`, and
`error.message` is the sentence quoted above:

```json
"error": { "message": "CLOUD: --skip-login is set, so nothing is typed into a login page, but --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or drop --skip-login." }
```
