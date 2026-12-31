# When an app or a sheet fails in the browser, the log says what was there

> Applies to Butler Sheet Icons 6.4.0 and later, and to `create-sheet-thumbnails` on both client-managed Qlik Sense and Qlik Sense Cloud.
>
> Suggested places, all existing pages:
>
> - Troubleshooting, "When sheet N failed, the browser was on …": the new facts in the line, the line about looking further, and the pictures of an app that could not be opened.
> - Troubleshooting, "Failed to create a thumbnail for N of M sheet(s)": a sheet that loads too slowly.
> - Troubleshooting, "The connection to Qlik Sense drops in the middle of a run", and the mention of `Lost the engine session` under "Failed to process N of M app(s)": the browser has a message of its own now.
> - Troubleshooting, "`--skip-login` stops the run (QSEoW)": the quoted message no longer ends in `?targetId=...`.
> - "App overview screenshots": two more files in the image directory, and the warning about its contents.
> - The `--browser-page-timeout` option of `qscloud create-sheet-thumbnails`: up to version 6.3.0 it did not apply to the sheets.

## Why

A sheet that could not be captured used to end in a line like this:

```text
error: QSEOW APP: Failed to create a thumbnail for sheet 3 ('Margins', ID a1b2c3d4-...) in app 5e6f7a8b-...: Waiting for selector `#grid-wrap` failed
```

It says what did not appear, not what was there instead. Many different problems end in that same line. Butler Sheet Icons now says what it could see. It does not guess at causes.

## A sheet that could not be captured

The line about the picture of the failed sheet can now say three more things:

- **The browser was somewhere else.** `not on <address>` names the page that was asked for.
- **The server answered with an error.** The HTTP status is given after the title of the page.
- **The login form was on the page.** Then the browser was not signed in there.

For example, when the Qlik Sense session has ended during the run:

```text
warn: QSEOW APP: When sheet 3 failed, the browser was on https://sense.company.com/internal_forms_authentication/ (title "Login"), not on https://sense.company.com/sense/app/5e6f7a8b-.../sheet/a1b2c3d4-.... The login form was on the page, so the browser was not signed in there. Saved a picture of it: ./img/qseow/5e6f7a8b-.../sheet-3-failed.png
```

And when the server answered with an error:

```text
warn: QSEOW APP: When sheet 3 failed, the browser was on https://sense.company.com/sense/app/5e6f7a8b-.../sheet/a1b2c3d4-... (title "Internal Server Error", HTTP 500 Internal Server Error). Saved a picture of it: ./img/qseow/5e6f7a8b-.../sheet-3-failed.png
```

### When nothing explains it

If a part of the sheet did not appear in time, and the page had neither an error nor a login form on it, one more line follows. It comes once per run, however many sheets fail:

```text
warn: QSEOW APP: What Butler Sheet Icons could check does not show why the sheet did not appear. It waited 90 seconds (--browser-page-timeout) for #grid-wrap, the part of the sheet that --includesheetpart 1 captures, after the 5 seconds that --pagewait gives the page. On a computer with a screen, --headless false shows the browser. If you report the problem, include the line above.
```

**What to do:**

1. Open the picture named in the line above it.
2. If the sheet was still loading, raise `--browser-page-timeout`, and `--pagewait` for a sheet that needs longer to draw its charts.
3. If the picture does not explain it, run the command again with `--headless false` on a computer with a screen, and watch what happens.

## An app that could not be opened

Butler Sheet Icons now saves a picture and logs the same facts when the sign-in fails or an app cannot be opened:

```text
warn: QSEOW APP: When the app could not be opened, the browser was on https://sense.company.com/internal_forms_authentication/ (title "Login"), not on https://sense.company.com/sense/app/5e6f7a8b-.... The login form was on the page, so the browser was not signed in there. Saved a picture of it: ./img/qseow/5e6f7a8b-.../overview-before-failed.png
```

| File                         | What it shows                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `overview-before-failed.png` | What the browser was showing when the app could not be opened for its sheets                            |
| `overview-after-failed.png`  | The same, when the app could not be opened for the closing picture. The thumbnails are in place by then |

Both are in the app's image directory, `img/qseow/<app-id>/` or `img/cloud/<app-id>/`. When a later run opens the same app for its sheets, it first removes both files, so what you find there belongs to the latest run that got that far.

> **Warning: these pictures are never blurred.** Like `sheet-<number>-failed.png`, they show the whole browser window. They can also show the login form with the user name in it. They are saved only on the computer that runs Butler Sheet Icons, and are never uploaded to Qlik Sense. Take care if you archive or share the image directory.

## A page that takes too long to load

The message now says which page it was, and which option sets the limit:

```text
Navigation timeout of 90000 ms exceeded while opening https://sense.company.com/sense/app/5e6f7a8b-.... --browser-page-timeout sets the limit.
Navigation timeout of 90000 ms exceeded after the login form was submitted. --browser-page-timeout sets the limit.
```

### One slow sheet no longer stops the app

Up to version 6.3.0, a sheet page that took too long to load stopped the whole app, with the message `Lost the engine session`. That was wrong: the engine session was fine.

Now it counts as that sheet's failure, and the run goes on with the next sheet. The other sheets get their thumbnails, the app is reported as partly processed, and **the run exits with `2` instead of `1`** if nothing else fails. Check this if a scheduled job acts on the exit code.

If the next sheet is too slow as well, the app stops there, so that a server that has stopped answering does not cost a full wait for every sheet. The app is then reported as failed, as before:

```text
error: QSEOW APP: Failed to create a thumbnail for sheet 4 ('Drafts', ID b2c3d4e5-...) in app 5e6f7a8b-... for the same reason as the sheet before it, abandoning the remaining sheets: Navigation timeout of 90000 ms exceeded while opening https://sense.company.com/sense/app/5e6f7a8b-.../sheet/b2c3d4e5-.... --browser-page-timeout sets the limit.
```

**What to do:** if the sheets do open when you try them in a browser, but slowly, raise `--browser-page-timeout`.

### Qlik Sense Cloud: the option now applies to the sheets

On Qlik Sense Cloud, `--browser-page-timeout` applied to the sign-in, but each sheet page always got 90 seconds. Now the option applies to the sheets too. If you have set it lower than 90, sheets that used to have time enough can now fail. Raise it, or leave it out to use the default of 90 seconds.

## When the browser itself is gone

If the browser crashes or stops answering in the middle of an app, the message used to say that the engine session was lost. It can now say what was lost:

```text
error: QSEOW APP: Lost contact with the browser while processing app 5e6f7a8b-... at sheet 3, abandoning the remaining sheets: ...
```

Which message you get depends on what Butler Sheet Icons was doing when the browser went. If a sheet was loading, only that sheet fails, and the run tries the next one.

## Addresses in sign-in messages

The messages about a failed sign-in no longer show the part of an address after `?`, because it can hold sign-in details. For example, a message that ended in `/internal_windows_authentication/?targetId=...` now ends in `/internal_windows_authentication/`.

If the virtual proxy asks for Windows authentication when Butler Sheet Icons expected its login form, the message now says so:

```text
The virtual proxy asked for Windows authentication instead of serving its login form. Use --prefix with a virtual proxy that serves its login form, or --skip-login or --login-method skip if the Windows account running Butler Sheet Icons can open the app in Qlik Sense.
```
