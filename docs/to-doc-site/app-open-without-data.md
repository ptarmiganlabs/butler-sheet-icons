# "App already open in different mode"

> Applies to Butler Sheet Icons 6.4.0 and later.
>
> Suggested place: a section on the troubleshooting page.

## The error

Up to version 6.3.0, Butler Sheet Icons could fail on an app with this error, on Qlik Cloud and on client-managed Qlik Sense:

```text
error: CLOUD APP: App already open in different mode
error: QSEOW: qseowProcessApp: App already open in different mode
```

It happened when a script or tool had the same app open **without its data**, with the same user as Butler Sheet Icons. On Qlik Cloud, it could go on for minutes after that script had finished.

## Why it happened

Qlik Sense can open an app with its data or without it. Scripts that only read or change sheets, for example, often leave the data out, as that is faster. Butler Sheet Icons always opens apps with their data, because the thumbnails are pictures of it.

When one user connects to the same app twice, Qlik Sense can put both connections in the same session, and in one session an app is open either with its data or without it. So Butler Sheet Icons could end up in the session that the script had started, and be refused. Qlik Cloud also keeps such a session for a while: when we measured it, it took almost six minutes from when the script had closed the app until it could be opened with its data. We have not measured this on client-managed Qlik Sense.

## What has changed

From version 6.4.0, each run of Butler Sheet Icons uses sessions of its own. What other scripts do with the app at the same time, or did just before, no longer makes a difference. There is nothing to set.

We have checked this on Qlik Cloud, and on client-managed Qlik Sense May 2026 and November 2026. On all of them, an app that was open without its data was refused in the old way and opened in the new one.

## If you use an earlier version

Wait until about ten minutes after the script has finished, then run Butler Sheet Icons again. If the script is a scheduled job, run the two at different times. Or let the script use another user than Butler Sheet Icons.

## Finding a run in the logs of Qlik Sense

With `--loglevel debug`, Butler Sheet Icons writes the name of the run's sessions once:

```text
debug: Engine sessions of this run have the identity bsi-213bc5b1-905c-4b7e-931b-9ccc9d57783c
```

The name is new for each run, and is not a secret.
