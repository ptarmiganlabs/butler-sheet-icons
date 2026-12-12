# Sign the browser in without a password: `--login-method session`

**Target pages:**

- The Qlik Sense Enterprise on Windows configuration page: the section on how the browser signs in (today the form login and `--skip-login`). Add `session` as a third way, with the table below.
- The security or certificates page: the note under "Who can sign in as whom".
- The troubleshooting page: the error messages below.
- The generated option table for `qseow create-sheet-thumbnails`, which gains `--login-method`. Regenerate it with `npm run docs:cli-tables`; do not type the row by hand.

Applies to Qlik Sense Enterprise on Windows only. Qlik Sense Cloud has no such option.

## What it is

To take its screenshots, `qseow create-sheet-thumbnails` opens each app in a browser, signed in as the logon user. Until now there were two ways to sign that browser in:

- **The login form** (the default). Butler Sheet Icons types `--logonuserdir`, `--logonuserid` and `--logonpwd` into the virtual proxy's login page. That puts a person's or a service account's password in every scheduled run's environment.
- **`--skip-login`**. Nothing is typed: the virtual proxy signs the browser in by itself, usually with Windows authentication as the account that runs Butler Sheet Icons. That only works when that account may open the apps, which a service account often may not.

The new `session` method needs no password at all. Butler Sheet Icons asks the Qlik Sense Proxy Service (QPS) to create a session for the logon user, using the client certificate it already uses for the repository service (port 4242) and the engine (4747). It then gives the browser that session's cookie before it opens anything. When the run is done, it ends that session again, and only that one.

| `--login-method` | What is typed into Qlik Sense | Needs                                                                       |
| ---------------- | ----------------------------- | --------------------------------------------------------------------------- |
| `form` (default) | User and password             | `--logonuserdir`, `--logonuserid`, `--logonpwd`                             |
| `skip`           | Nothing                       | A virtual proxy that signs the browser in by itself. Same as `--skip-login` |
| `session`        | Nothing                       | `--logonuserdir`, `--logonuserid`, and the QPS API port reachable           |

## How to use it

```bash
butler-sheet-icons qseow create-sheet-thumbnails \
    --host sense.example.com \
    --certfile ./cert/client.pem \
    --certkeyfile ./cert/client_key.pem \
    --apiuserdir INTERNAL --apiuserid sa_api \
    --login-method session \
    --logonuserdir ACME --logonuserid svc_thumbnails \
    --appid 3b8b5f4e-1d2c-4a5b-9c8d-7e6f5a4b3c2d \
    --contentlibrary "Butler sheet thumbnails"
```

Or in the environment, for a scheduled run:

```text
BSI_QSEOW_CST_LOGIN_METHOD=session
BSI_QSEOW_CST_LOGON_USER_DIR=ACME
BSI_QSEOW_CST_LOGON_USER_ID=svc_thumbnails
```

Leave `BSI_QSEOW_CST_LOGON_PWD` out. The interactive wizard (`--interactive`) asks "How should the browser sign in?" after the `--skip-login` question, and does not ask for a password when you answer `session`.

The thumbnails show what the logon user sees, as with the form login. Section access and sheet visibility follow that user.

## What it needs

- **Port 4243 on the Qlik Sense server**, reachable from the machine that runs Butler Sheet Icons. That is the QPS API, the same port Butler Sheet Icons uses to sign out without ending your other sessions. If your proxy API listens on another port, give it with `--qpsport` or `BSI_QSEOW_CST_QPS_PORT`.
- **The client certificate** exported from the QMC, the one you already give with `--certfile` and `--certkeyfile`.
- **A logon user with an access pass.** The session is accepted for any user, but Qlik Sense only lets a user with an access pass open the hub or an app.
- **A virtual proxy that does not use header authentication.** Ticket virtual proxies (the default, used for Windows and forms authentication) and JWT virtual proxies work; both were checked on Qlik Sense Enterprise November 2026. SAML and OIDC virtual proxies are not refused, but have not been tried. A header virtual proxy wants its header on every request, so a session alone does not get the browser in, and Butler Sheet Icons refuses it before it creates anything.
- **The proxy on `--host`.** A session exists only in the proxy service that created it. On a site with several proxy nodes, `--host` must be the node the browser goes through, which it normally is: Butler Sheet Icons uses one host name for everything.

Butler Sheet Icons reads the virtual proxy's settings from the repository service, as the API user (`--apiuserdir` / `--apiuserid`). From them it takes the name of the session cookie and the authentication method. Over plain HTTP (`--secure false`) the proxy expects the cookie name with `-HTTP` added, and Butler Sheet Icons sets it that way.

## Rules for the options

- **No password with `session`.** Giving `--logonpwd`, or leaving `BSI_QSEOW_CST_LOGON_PWD` set in the environment, stops the run before it connects to anything:

    ```text
    QSEOW: --login-method session signs the browser in without a password, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the environment as well as the command line - or use --login-method form.
    ```

- **`--skip-login` and `--login-method` must agree.** `--skip-login` stays and means the same as `--login-method skip`. Giving `--skip-login` with `--login-method form` or `session` is an error:

    ```text
    QSEOW: --skip-login (BSI_QSEOW_CST_SKIP_LOGIN) and --login-method session (BSI_QSEOW_CST_LOGIN_METHOD) are both set, and they ask for different ways to sign in. --skip-login is the same as --login-method skip. Keep one of them - from the environment as well as the command line.
    ```

- **The user is required.** Without `--logonuserdir` or `--logonuserid` the run stops and names the missing one.

## Who can sign in as whom

Whoever holds the client certificate and its key can use this to open Qlik Sense as **any user who has an access pass**, without knowing that user's password.

That is not a new power that `--login-method session` adds. The same certificate already gives full access to the repository service: it can, for example, make any user the owner of any app, which `--change-app-owner` does. But it is worth stating plainly, because the certificate is now the only secret a run needs:

- Keep `client_key.pem` readable only by the account that runs Butler Sheet Icons.
- Do not copy the certificate to machines that do not need it.
- If you would rather not have a run open Qlik Sense as a person, give `--logonuserid` a dedicated account that no person signs in with, and give it an access pass and access to just the apps it should update.

## The run's own session is ended, and nothing else

When an app's screenshots are done, or the app fails, or the run is interrupted with Ctrl-C, Butler Sheet Icons ends the session it created, by its id, through the same QPS API. It never uses Qlik Sense's ordinary log out, which would end every session the user has on that virtual proxy. If the logon user is also signed in somewhere else, for example in your own browser, that session stays signed in.

At `--loglevel verbose`:

```text
verbose: QSEOW: Ended this run's Qlik Sense session for ACME\svc_thumbnails through the proxy API at sense.example.com:4243. Other sessions of the same user stay signed in.
```

A session that cannot be ended stays until the virtual proxy's session inactivity timeout and counts against the user's parallel-session limit. Butler Sheet Icons says so as a warning:

```text
warn: QSEOW: Could not end this run's Qlik Sense session for ACME\svc_thumbnails through the proxy API at sense.example.com:4243: socket hang up. It stays until Qlik Sense times it out, which counts against the user's parallel-session limit. The user's other sessions were not touched.
```

The same applies if a run is stopped before it can clean up: a second Ctrl-C, or a container killed with no grace period.

## Error messages and what to do

**A header virtual proxy:**

```text
QSEOW: virtual proxy "header" authenticates with HeaderStaticUserDirectory, which wants its header on every request, so a session made through the proxy API cannot sign the browser in there. Use --prefix with a virtual proxy that uses ticket, JWT or another method, or use --login-method form.
```

Point `--prefix` at another virtual proxy. Nothing was created on the server.

**The user has no access pass:**

```text
QSEOW APP: not signed in with --login-method session: the proxy accepted the session, but Qlik Sense says ACME\svc_thumbnails has no access pass. Give ACME\svc_thumbnails an access pass under License management in the QMC, or use a user who has one, then run again.
```

The app fails at sign-in, before any sheet is captured, and the session is ended again.

**The QPS API port cannot be reached:**

```text
QSEOW APP: Could not make a Qlik Sense session for ACME\svc_thumbnails through the proxy API at sense.example.com:4243: connect ECONNREFUSED 10.0.0.10:4243. Allow this machine to reach port 4243 on the Qlik Sense server, or set --qpsport if the proxy API listens on another port.
```

Check the port with `Test-NetConnection sense.example.com -Port 4243` on Windows, or `nc -vz sense.example.com 4243` on macOS and Linux.

**The proxy API did not answer in time:**

```text
QSEOW APP: Could not make a Qlik Sense session for ACME\svc_thumbnails through the proxy API at sense.example.com:4243: No answer from sense.example.com:4243 within 10 s. The proxy API did not answer in time. If the Qlik Sense server is busy, run again; if port 4243 is blocked rather than slow, allow this machine to reach it, or set --qpsport if the proxy API listens on another port.
```

The proxy may have made the session even though its answer never arrived, so Butler Sheet Icons asks it to end that session, by its id, before it gives up on the app. If the server is so busy that it handles that request before the one that made the session, the session stays until the virtual proxy's inactivity timeout.

**The proxy refused to create the session:**

```text
QSEOW APP: The Qlik Sense proxy API at sense.example.com:4243 did not make a session for ACME\svc_thumbnails: HTTP 403. Check that the client certificate is the one this Qlik Sense site trusts, and that virtual proxy "form" is linked to the proxy on sense.example.com.
```

**The browser ended up on the login page:**

```text
QSEOW APP: not signed in with --login-method session: the browser is on the login page, so virtual proxy "form" did not find the session in the X-Qlik-Session-form cookie. Check that virtual proxy "form" is linked to the proxy on sense.example.com, and that its session cookie name in the QMC is X-Qlik-Session-form.
```

The usual cause is a `--host` that is not the proxy node the virtual proxy is linked to, or a proxy that sends the browser on to a different host name.

**No virtual proxy has the prefix:**

```text
QSEOW: No virtual proxy in QRS has the prefix "frm" (from --prefix), so there is no proxy to make a session for. Check --prefix against the virtual proxies in the QMC.
```

**The virtual proxy settings could not be read.** Butler Sheet Icons then warns and goes on with the usual cookie name, `X-Qlik-Session` or `X-Qlik-Session-<prefix>`. If the browser is then turned away, give the API user the right to read virtual proxies in the QMC, or use an API user who has it, such as `INTERNAL\sa_api`.

## How to see that it worked

The run card and the plan show the method next to the logon user:

```text
logon user   ACME\svc_thumbnails (session)
```

and each app's sign-in logs, at `info`:

```text
info: Signed the browser in as ACME\svc_thumbnails through a Qlik Sense proxy session (--login-method session)
```
