# A thumbnail run no longer signs the logon user out of Qlik Sense

**Target pages:**

- The Qlik Sense Enterprise on Windows configuration page: the section listing the ports Butler Sheet Icons connects to.
- The troubleshooting entry about too many parallel sessions: add the new port next to the advice on giving runs their own account.
- The generated option table for `qseow create-sheet-thumbnails`, which gains `--qpsport`. Regenerate it with `npm run docs:cli-tables`; do not type the row by hand.

Applies to Qlik Sense Enterprise on Windows only. Runs against Qlik Sense Cloud have no logout step and were never affected.

## What changed

`qseow create-sheet-thumbnails` signs in to the Qlik Sense web UI as the logon user (`--logonuserdir` and `--logonuserid`, or the Windows account with `--skip-login`) to take its screenshots, and signs out again when it is done.

Until now, that sign-out also signed the **same user out everywhere else**. If you ran Butler Sheet Icons with your own account while you had the hub open in your browser, your browser session ended when the run finished, and Qlik Sense asked you to log in again. With the "after" overview screenshot (on by default) that happened twice for every app.

Butler Sheet Icons now ends only the session it created itself. Your other sessions stay signed in.

## Why it used to happen

Qlik Sense's own **Log out** ends every session the user has on that virtual proxy, not just the one in the browser where you clicked it. Butler Sheet Icons used the same logout, so it had the same effect.

Qlik Sense also has a way to end one session by its id, through the Qlik Sense Proxy Service (QPS) API. That API listens on its own port, **4243** by default, and accepts the same client certificate that Butler Sheet Icons already uses for the repository service (4242) and the engine (4747). Butler Sheet Icons now uses it.

## What you need to do

Usually nothing. On a standard installation the QPS API listens on 4243, and the client certificate exported from the QMC is accepted there.

Butler Sheet Icons must be able to reach that port on the Qlik Sense server. If a firewall sits between the machine running Butler Sheet Icons and the Sense server, allow port 4243 in the same way as 4242 and 4747.

To check from the machine that runs Butler Sheet Icons:

```powershell
# Windows
Test-NetConnection sense.example.com -Port 4243
```

```bash
# macOS or Linux
nc -vz sense.example.com 4243
```

If your proxy API listens on a different port, give it with `--qpsport` or the `BSI_QSEOW_CST_QPS_PORT` environment variable:

```bash
butler-sheet-icons qseow create-sheet-thumbnails --qpsport 14243 ...
```

## If the port cannot be reached

The run still works and still signs out, but in the old way, which also ends your other sessions on that virtual proxy. Butler Sheet Icons says so the first time it happens in a run:

```text
info: QSEOW: Could not reach the Qlik Sense proxy API at sense.example.com:4243 to end only this run's session: connect ECONNREFUSED 10.0.0.10:4243
info: QSEOW: Logging out through the Qlik Sense proxy instead, which also signs the logon user out of their other Qlik Sense sessions on this virtual proxy.
info: QSEOW: To keep those sessions signed in, allow this machine to reach port 4243 on the Qlik Sense server, or set --qpsport if the proxy API listens on another port.
```

Later sign-outs in the same run skip the attempt, so a blocked port costs one delay per run rather than one per app.

The same fallback is used when the proxy API refuses the request. The log then shows the HTTP status it answered with, for example `HTTP 403`.

Skipping the sign-out entirely is not an option. A session that is not signed out stays alive until the virtual proxy's session inactivity timeout, and every live session counts against the user's limit on parallel sessions. Reaching that limit shows "You cannot access Qlik Sense because you have too many sessions active in parallel" and can take a service restart to clear.

### Ways around it when you cannot open the port

- **Use a dedicated account for the logon user.** Give `--logonuserid` an account that no person signs in with. Signing that account out everywhere then affects no one. This is good practice anyway: it keeps a failed run from using up a person's parallel sessions.
- **Give Butler Sheet Icons its own virtual proxy.** Point `--prefix` at a virtual proxy that people do not use. A sign-out only reaches sessions on the virtual proxy it was made through, so sessions on the proxy people normally use are left alone. If Butler Sheet Icons runs on Windows and needs a form-login virtual proxy anyway, that proxy can serve both purposes.

## How to see that it worked

At `--loglevel verbose`, a run that ended only its own session logs:

```text
verbose: QSEOW: Ended this run's Qlik Sense session through the proxy API at sense.example.com:4243. Other sessions of the same user stay signed in.
```

Or keep the hub open in your own browser, signed in as the logon user, while the run goes. Your tab is still signed in when the run finishes.
