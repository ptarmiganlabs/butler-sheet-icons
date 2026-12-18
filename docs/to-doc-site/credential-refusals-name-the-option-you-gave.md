# The logon credential refusals name the option you gave, and a `.env` file

**Target pages** (doc site, `next` branch):

- The Qlik Sense Enterprise on Windows configuration page (`/guide/configuration/qseow`):
    - "Logon credentials are refused alongside it", under `--skip-login`, which quotes the refusal;
    - "Rules for the options" (`#login-method-session-rules`), which quotes the `session` and the
      "must agree" messages.
- The troubleshooting page (`/guide/troubleshooting`), section "`--skip-login` stops the run
  (QSEoW)" (`#qseow-skip-login-errors`): "Logon credentials alongside `--skip-login`".
- The Qlik Sense Cloud refusal is quoted in the pending draft
  `qscloud-skip-login-refuses-logon-credentials.md`, which already has the new wording. Publish
  the two together.

Applies to Qlik Sense Enterprise on Windows and Qlik Sense Cloud, from the release after BSI
5.6.0.

## What changed

Butler Sheet Icons checks the logon options (`--logonuserdir`, `--logonuserid`, `--logonpwd`)
before a run connects to anything. When they don't fit the way the browser signs in, the run stops
with a message saying what to change. Two things in those messages are now clearer.

### The message names the option you gave

On Qlik Sense Enterprise on Windows, `--login-method skip` (BSI 5.6.0 or later) does the same as
`--skip-login`: nothing is typed into a login page. In 5.6.0, a run with `--login-method skip` and a
leftover password was refused with a message about `--skip-login`, an option you may never have
given, and its advice, "drop --skip-login", did not help:

```text
error: QSEOW CREATE THUMBNAILS 2: QSEOW: --skip-login is set, so nothing is typed into a login page, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the environment as well as the command line - or drop --skip-login.
```

The message now names the option the way you gave it:

```text
error: QSEOW CREATE THUMBNAILS 2: QSEOW: --login-method skip is set, so nothing is typed into a login page, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or drop --login-method skip.
```

With `--skip-login` it says `--skip-login`, as before:

```text
error: QSEOW CREATE THUMBNAILS 2: QSEOW: --skip-login is set, so nothing is typed into a login page, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or drop --skip-login.
```

With both, for example `BSI_QSEOW_CST_SKIP_LOGIN=true` left in a `.env` file and
`--login-method skip` on the command line, it names both, because dropping only one of them would
still skip the login page:

```text
error: QSEOW CREATE THUMBNAILS 2: QSEOW: --skip-login and --login-method skip are set, so nothing is typed into a login page, but --logonuserid (BSI_QSEOW_CST_LOGON_USER_ID) is set as well. Remove it - from the command line, the environment and any .env file - or drop --skip-login and --login-method skip.
```

When a logon option is missing on a run that types into the login page, the message now offers
either way of skipping it:

```text
error: QSEOW CREATE THUMBNAILS 2: QSEOW: missing --logonpwd (BSI_QSEOW_CST_LOGON_PWD). These are typed into the Qlik Sense login page. Supply them, or use --skip-login or --login-method skip if the browser is signed in without a login page.
```

If you gave `--login-method form` yourself, it offers only `--login-method skip`, because
`--skip-login` together with `--login-method form` is refused as a contradiction.

Qlik Sense Cloud has only `--skip-login`, so its messages keep naming `--skip-login` alone.

### The message names a `.env` file as a place to look

Butler Sheet Icons reads a `.env` file in the folder it runs from into its environment. A password
left there from an earlier setup is the one most easily forgotten, and the messages used to say
only "from the environment as well as the command line". They now name the file as well, on both
platforms:

- the refusal above, and its Qlik Sense Cloud twin:
  `Remove them - from the command line, the environment and any .env file - or drop --skip-login.`
- `--login-method session` with a password:

    ```text
    error: QSEOW CREATE THUMBNAILS 2: QSEOW: --login-method session signs the browser in without a password, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or use --login-method form.
    ```

- `--skip-login` together with `--login-method form` or `session`:

    ```text
    error: QSEOW CREATE THUMBNAILS 2: QSEOW: --skip-login (BSI_QSEOW_CST_SKIP_LOGIN) and --login-method session (BSI_QSEOW_CST_LOGIN_METHOD) are both set, and they ask for different ways to sign in. --skip-login is the same as --login-method skip. Keep one of them, and remove the other from the command line, the environment and any .env file.
    ```

The messages still name each option and its environment variable, and never the value that was
given.

Nothing else changes: the same combinations are refused, at the same point, with exit code `1`.
With `--outputformat json`, `error.message` carries the new sentence.

## Suggested edits

- **Configuration page, "Logon credentials are refused alongside it":** replace the quoted line
  with the `--login-method skip` example above, and add one sentence: the message names
  `--skip-login`, `--login-method skip` or both, whichever you gave.
- **Configuration page, "Rules for the options":** replace the two quoted messages (the
  `session` password one and the "must agree" one) with the new lines above.
- **Troubleshooting page, "Logon credentials alongside `--skip-login`":** replace the quoted line
  with the new `--skip-login` line above. Add: "In BSI 5.6.0 the message said `--skip-login` even
  when the run used `--login-method skip`. Remove the leftover credential, or drop
  `--login-method skip`."

No version gate is needed: the same runs are refused as before, at the same point, and only the
wording of the messages changes.
