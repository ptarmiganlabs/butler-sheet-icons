# One sign-in per run on client-managed Qlik Sense

> Applies to Butler Sheet Icons 6.4.0 and later, and to `qseow create-sheet-thumbnails` only.
>
> Suggested places:
>
> - The troubleshooting section "Too many sessions active in parallel": replace what it says about the cause, about restarting services and about the cost per app.
> - "App overview screenshots": the section about the cost of a second sign-in, and the `loginpage-after-1.png` and `loginpage-after-2.png` files, which are no longer written.
> - The page about `--change-app-owner`: the paragraph about the wait, below.

## What has changed

Up to version 6.3.0, Butler Sheet Icons signed in to Qlik Sense once for every app, and once more for every app when `--capture-overview-after` was on, which it is by default. A run over five apps signed in ten times.

From version 6.4.0, a run signs in **once**, however many apps it updates. All apps, and the pictures of the app overviews, use that one session. Butler Sheet Icons signs out once, when the run ends. It does so too when the run fails or is stopped with Ctrl-C.

This is the same for all three ways to sign in: `--login-method form`, `skip` and `session`. There is nothing to set.

If Qlik Sense ends the session during a run, Butler Sheet Icons signs in once more and goes on.

## Why it matters: five sign-ins in about six minutes

Qlik Sense limits how many sessions a user can have at the same time. The limit is five, and it works in a way that is easy to misunderstand:

- **Each sign-in takes one of five places, and keeps it for about six minutes.**
- **Signing out does not give the place back.** Only time does.
- **All sign-ins of the same user count**: other runs of Butler Sheet Icons, other tools and the user's own browser, also when they use different virtual proxies.

The sixth sign-in within those six minutes is refused with this message:

> You cannot access Qlik Sense because you have too many sessions active in parallel.

We measured this on client-managed Qlik Sense May 2026. Earlier versions of Butler Sheet Icons could reach the limit by themselves, at the third app of a run.

## What happens when the limit is reached

Butler Sheet Icons now waits and tries again, once a minute, for up to seven minutes in all per run. The log says why:

```text
warn: QSEOW: Qlik Sense refused to open the app: this user has too many sessions active in parallel. Qlik Sense allows five sign-ins within about six minutes. Trying again in 60 seconds, for up to 7 minutes in all.
warn: QSEOW: Still too many sessions active in parallel. Trying again in 60 seconds. This run has waited 1 minute of at most 7 minutes.
info: QSEOW: Qlik Sense let the browser in after a wait of 2 minutes.
```

You can stop the run with Ctrl-C during the wait.

If it is still refused after seven minutes, the app fails with the message from Qlik Sense. Butler Sheet Icons then tries each remaining app once, without waiting again.

### With `--change-app-owner`

The wait can happen while an app has its temporary owner. The app then keeps that owner for up to seven minutes longer than usual. It is given back to its real owner afterwards, also when you stop the run during the wait.

## What to do if you still see the message

- **Wait about six minutes and run again.** You don't need to restart any Qlik Sense services.
- **Give Butler Sheet Icons a user of its own.** Then nobody else's sign-ins take up its places, and it doesn't take up theirs.
- **Don't start several runs with the same user at the same time.** Each run needs one sign-in. If you have many apps, put them in one run.

## Files in the image folder

`loginpage-1.png` and `loginpage-2.png` are now only in the folder of the app that the run signed in at, which is normally the first one. `loginpage-after-1.png` and `loginpage-after-2.png` are no longer created, except when the run has to sign in again just before the closing picture. If they are left from an earlier run, they are removed.

## When the proxy API cannot be reached

Butler Sheet Icons ends its session through the Qlik Sense proxy API, port 4243 by default. If it can't reach that port, it opens one more browser at the end of the run and signs out there, without signing in again. As in earlier versions, this also signs the user out of their other Qlik Sense sessions on the same virtual proxy. With `--login-method session` it doesn't do this: the session stays until Qlik Sense times it out.
