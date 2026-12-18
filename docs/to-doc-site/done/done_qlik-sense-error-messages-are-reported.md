# Butler Sheet Icons now says why Qlik Sense would not open an app

**Status:** pending publication
**Suggested target pages:** `/guide/troubleshooting` (extend `#too-many-sessions-active-in-parallel`, and add a section for the general case)
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

---

**Applies to:** `qseow create-sheet-thumbnails` and `qscloud create-sheet-thumbnails`. Confirmed with the error dialog of Qlik Sense Enterprise on Windows, May 2026 and November 2026. The same check runs on Qlik Sense Cloud, but has not yet been seen meeting an error there.

## Summary

Sometimes Qlik Sense signs the user in but then refuses to open the app. It shows a dialog titled "An error occurred", with the reason below it. Examples:

- **Access is denied.** The account Butler Sheet Icons signs in with may not open the app.
- **You cannot access Qlik Sense because you have too many sessions active in parallel.**
- **No available Qlik Sense engine was found.** This is also what Qlik Sense shows for an app id that does not exist.

Butler Sheet Icons now looks for that dialog and puts its text in the log:

```
error: QSEOW: qseowProcessApp: Qlik Sense showed an error message instead of the app: "An error occurred: Access is denied."
```

The text is quoted as Qlik Sense wrote it, in the language Qlik Sense uses for that account.

## What was wrong before

One of two things happened, depending on the version of Qlik Sense and on `--includesheetpart`:

- **The run waited, then gave a message that did not explain anything.** It waited up to the page timeout for every sheet, and logged ``Waiting for selector `#grid-wrap` failed``.
- **The error itself became the thumbnail.** Every sheet got a picture of the error dialog as its icon, and the run ended as a success.

If you see sheets whose icon is a picture of an error message, fix the cause and run the command again. The icons are replaced.

## What happens now

- **The app cannot be opened at all.** The app fails before the first sheet, usually within seconds of signing in. `overview-before.png` in the image directory shows the dialog.
- **One sheet shows the error.** That sheet fails and keeps the icon it already had. The other sheets get their thumbnails.
- **Two sheets in a row show the same error.** Butler Sheet Icons stops working on that app, since the remaining sheets would fail the same way. Thumbnails made before that point are still applied, and the app counts as failed.

A picture of the error is never uploaded. The exit code is `1` or `2`, as described in the exit code table, where earlier versions could end with `0`. A scheduled job that checks the exit code may therefore start reporting a problem that was already there.

If the error appears only when Butler Sheet Icons signs in again for `overview-after.png`, the run logs a warning and does not fail, because the thumbnails are already in place.

## When a sheet fails for any other reason

Butler Sheet Icons now keeps what the browser was showing at that moment, for every sheet that could not be captured:

```
warn: QSEOW APP: When sheet 3 failed, the browser was on https://sense.example.com/sense/app/<app id>/sheet/<sheet id> (title "Qlik Analyze"). Saved a picture of it: ./img/qseow/<app id>/sheet-3-failed.png
```

Open `sheet-<number>-failed.png` in the app's image directory to see the page. It helps most with a failure that does not come back when you run the command again.

- The picture shows the whole browser window, so it can contain data from the app. If you blur sheets with `--blur-sheet-*`, note that this picture is **not** blurred. It stays on the computer running Butler Sheet Icons and is never uploaded to Qlik Sense.
- The next run that reaches the same sheet removes the old picture, so a picture always belongs to the latest attempt.
- The address is logged without its query string, which can hold sign-in details.

## What to do about each message

| Message | What to check |
|---|---|
| Access is denied | That the account used for the sign-in can open the app in a browser. For unpublished apps, that is normally only the owner: see `--change-app-owner`. |
| Too many sessions active in parallel | Leave more time between runs that use the same account, or give the runs an account of their own. |
| No available Qlik Sense engine was found | That the app id is right, then that the Qlik Sense engine is running. |
