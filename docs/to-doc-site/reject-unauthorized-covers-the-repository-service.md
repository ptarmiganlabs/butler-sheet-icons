# `--rejectUnauthorized true` also covers the repository service

Applies to client-managed Qlik Sense (the `qseow` commands).

## What is different

With `--rejectUnauthorized true`, Butler Sheet Icons refuses to talk to a Qlik Sense server whose certificate it can't verify.

Until now, that only covered the connection to the Qlik Sense engine and the calls to the proxy API. The repository service, on port 4242, was left out. That is where Butler Sheet Icons looks up apps and tags, uploads the thumbnails and changes the owner of an app. Those calls are now checked in the same way.

The default is still `false`, which means that the certificate isn't checked.

## What you need to do

| Your runs today                                       | What to do                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| Without `--rejectUnauthorized`, or with it at `false` | Nothing.                                                                        |
| With `--rejectUnauthorized true`, and they work       | Nothing. The engine and the repository service use the same server certificate. |
| With `--rejectUnauthorized true`, and they fail       | They still fail, only earlier. See below.                                       |

A standard installation of Qlik Sense issues its own certificates, and other computers don't know that issuer. With `--rejectUnauthorized true`, the run then stops with a message such as this one:

```
error: QSEOW CONTENT LIBRARY 1: QRS request error:Error: unable to verify the first certificate; if the root CA is installed locally, try running Node.js with --use-system-ca
```

The advice at the end of that message is for people who start Node.js themselves. With Butler Sheet Icons, tell it to trust the issuer instead. Export the certificates from the QMC, and point the environment variable `NODE_EXTRA_CA_CERTS` to the file `root.pem` before you start Butler Sheet Icons:

```powershell
$env:NODE_EXTRA_CA_CERTS = "C:\certs\root.pem"
```

```bash
export NODE_EXTRA_CA_CERTS=/certs/root.pem
```

The value of `--host` also has to be a name that is in the server's certificate.

## Clearer messages when a call fails

- **Something else than Qlik Sense answers.** This can be a proxy on the way that sends its login page. Butler Sheet Icons used to stop with a fatal error and a crash dump. Now it says what came back: `expected JSON, got "<html>…`.
- **The connection is refused.** The message used to be only `QRS request error:AggregateError`. Now it has the address and the port that Butler Sheet Icons tried.

## The help text is corrected

`--help` and the interactive mode used to describe `--rejectUnauthorized` as "Ignore warnings when Sense certificate does not match the --host paramater". That is what `false` does. The text now says that `true` refuses to connect, and that any certificate is accepted with `false`. How the option works has not changed because of this.

<!--
For whoever publishes this:
- It belongs under "SSL/TLS Configuration" on the QSEoW configuration page (docs/guide/configuration/qseow.md), with "Requires BSI <version of the release>".
- The option tables in docs/reference/qseow.md are made from the help text: run `docs:cli-tables` with the version that has the new text.
- Checked on a live server (May 2026) on 2026-12-27: the engine and the repository service present the same certificate, a call to the repository service works with `NODE_EXTRA_CA_CERTS` pointing to the exported `root.pem`, and without it the message is the one above.
- Not checked there: a whole run with `--rejectUnauthorized true`. That has worked against a test server with a self-signed certificate.
-->
