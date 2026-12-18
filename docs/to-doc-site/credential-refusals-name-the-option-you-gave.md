# The sign-in messages name the option you gave, and a `.env` file

**Target pages** (doc site, `next` branch):

- The Qlik Sense Enterprise on Windows configuration page (`/guide/configuration/qseow`):
    - "Logon credentials are refused alongside it", under `--skip-login`, which quotes the refusal;
    - "Rules for the options" (`#login-method-session-rules`), which quotes the `session` and the
      "must agree" messages.
- The troubleshooting page (`/guide/troubleshooting`), section "`--skip-login` stops the run
  (QSEoW)" (`#qseow-skip-login-errors`): "Logon credentials alongside `--skip-login`" and "No login
  form, and no `--skip-login`"; and section "The run fails on Windows but works from macOS"
  (`#windows-invalid-auth-credentials`), which quotes the message ending in "use --skip-login".
- The Qlik Sense Cloud refusal is quoted in the pending draft
  `qscloud-skip-login-refuses-logon-credentials.md`, which already has the new wording. Publish
  the two together.

Applies to Qlik Sense Enterprise on Windows and Qlik Sense Cloud, from the release after BSI
5.6.0.

## What changed

### The check before the run starts

Butler Sheet Icons checks the logon options (`--logonuserdir`, `--logonuserid`, `--logonpwd`)
before a run connects to anything. When they don't fit the way the browser signs in, the run stops
with a message saying what to change. Two things in those messages are now clearer.

#### The message names the option you gave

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

#### The message names a `.env` file as a place to look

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

### Sign-in errors at the first app

On Qlik Sense Enterprise on Windows, the messages that explain a failed sign-in, when the browser
opens the first app, now name the option you gave as well. Before, they always said `--skip-login`,
so a run with `--login-method skip` was told to drop an option it did not have. The same goes for
the sign-in that `--change-app-owner` makes to the hub before the first app.

A run with `--login-method skip` where the virtual proxy serves its login page now says:

```text
QSEOW APP: not authenticated after opening the app with --login-method skip. The login form's username field (#username-input) is still on the page, so the browser is on the login screen. Continuing would capture that screen as though it were a sheet. The virtual proxy served its login form instead of signing the browser in. Its Windows authentication pattern does not match this browser's User-Agent, or it is not set up for Windows authentication. Use --prefix with a virtual proxy that signs Windows users in, or drop --login-method skip and supply credentials.
```

With `--skip-login` these messages read as before. With both options given, they name both.

A run that types into the login page, but finds that the virtual proxy uses Windows authentication,
is now offered either option. The first message below is the one for a browser that could not sign
in, and the second the one for a browser that was signed in already:

```text
QSEOW APP: the browser could not sign in at https://sense.example.com/sense/app/ded8d27d-... (ERR_INVALID_AUTH_CREDENTIALS). The virtual proxy asked for Windows authentication instead of serving its login form. Qlik Sense decides this from the browser's User-Agent, and a browser on Windows matches the default pattern. Use --prefix with a virtual proxy whose Windows authentication pattern does not match (the convention is 'Form'), or, if the Windows account running Butler Sheet Icons can open the app in Qlik Sense, use --skip-login or --login-method skip.
```

```text
QSEOW APP: no login form on the page - the username field (#username-input) is not on https://sense.example.com/sense/app/ded8d27d-... (title "Sales dashboard"), so there is nothing to type the credentials into. If that page is the app itself, the browser is already signed in - a virtual proxy using Windows authentication does that - and --skip-login or --login-method skip, without --logonuserdir, --logonuserid and --logonpwd, is how to run against it.
```

If you gave `--login-method form` yourself, they offer only `--login-method skip`, which replaces
it.

### Interactive mode

The [interactive mode](/guide/interactive-mode) checks the same options as you answer, on both
platforms. When one that is already set does not fit your answer, its messages now also name a
`.env` file as a place to look. For example:

```text
--logonpwd (BSI_QSEOW_CST_LOGON_PWD) is already set, and the run refuses a password alongside --login-method session. Answer form, or remove it - from the command line, the environment and any .env file - and start again.
```

### What stays the same

Only the wording changes. The same combinations are refused, the same sign-ins fail, at the same
point and with the same exit code. With `--outputformat json`, `error.message` carries the new
sentence for the check before the run starts.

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
- **Troubleshooting page, "No login form, and no `--skip-login`":** replace the quoted line with the
  `no login form on the page` line above. Keep the HTTP 400 example after it: that message has not
  changed.
- **Troubleshooting page, "The run fails on Windows but works from macOS":** replace the quoted
  `ERR_INVALID_AUTH_CREDENTIALS` line with the one above.
- **Troubleshooting page, the other messages under "`--skip-login` stops the run":** the quotes
  are still right for `--skip-login`. Add one sentence at the top: "With `--login-method skip`, the
  messages name that option instead."

The interactive mode's messages are not quoted on the doc site, apart from the one in the pending
Qlik Sense Cloud draft named above.

No version gate is needed: the same runs are refused as before, at the same point, and only the
wording of the messages changes.
