# The "Login skipped" log line names both options

**Target page:** the Qlik Sense Enterprise on Windows configuration page, section "Which account the thumbnails are rendered as" under `--skip-login` (`/guide/configuration/qseow#skip-login`), which quotes the log line below.

Applies to Qlik Sense Enterprise on Windows only.

## What changed

`--skip-login` and `--login-method skip` (BSI 5.6.0 or later) do the same thing: the virtual proxy signs the browser in by itself, and nothing is typed into a login page. The run card already said `skipped (--skip-login or --login-method skip)`, but the log line that names the account Qlik Sense signed in said `--skip-login` even when the run was started with `--login-method skip`.

It now names both, whichever was given:

```text
info: Login skipped (--skip-login or --login-method skip): the virtual proxy signed the browser in as ACME\svc-bsi
```

If Qlik Sense does not say who it signed in, the line still ends after `signed the browser in`.

At `--loglevel verbose`, the line about letting the browser offer the Windows account to the Sense host changes the same way:

```text
verbose: Allowing Windows authentication to sense.example.com (--skip-login or --login-method skip)
```

The live view's "signed in" step shows the account followed by `(login skipped)`, where it used to show `(--skip-login)`.

Nothing else changes: the options, what they do, and the run card are the same.

## Suggested edit

Replace the quoted line in "Which account the thumbnails are rendered as" with the new `info:` line above. Not worth a version gate: the meaning is unchanged, and the sentence around it says the log names the account, which stays true. Searching the page for `Login skipped` should still find it.
