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
error: QSEOW CONTENT LIBRARY 1: QRS request error:Error: self-signed certificate in certificate chain
```

To have the certificate checked, tell Butler Sheet Icons to trust the issuer. Export the certificates from the QMC, and point the environment variable `NODE_EXTRA_CA_CERTS` to the file `root.pem` before you start Butler Sheet Icons:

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

<!--
For whoever publishes this:
- It belongs under "SSL/TLS Configuration" on the QSEoW configuration page (docs/guide/configuration/qseow.md), with "Requires BSI <version of the release>".
- Confirm on a live server that the engine (4747) and the repository service (4242) present the same certificate.
- Confirm on a live server that a run with `--rejectUnauthorized true` works with `NODE_EXTRA_CA_CERTS` pointing to an exported `root.pem`, and what the message says without it. So far this has been tried against a test server with a self-signed certificate.
-->
