<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- reference/log-redaction.md - #refused-command-line and #earlier-version-printed-a-password.
- guide/troubleshooting.md - the entry about an address that carries a scheme.
-->

# Passwords are no longer printed when a command line is refused

**Status:** pending publication
**Suggested target pages:** a correction and two additions in `/reference/log-redaction`, and one sentence in `/guide/troubleshooting`. The publisher notes below list them.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy the new version's number from this draft.

<!--
PUBLISHER NOTES

Covers issue #1267.

WRONG on the site for versions 5.1.0 to 6.0.1:

1. /reference/log-redaction, the paragraph below the "After" example. It ends "so a credential can no
   longer reach the logs by that route in the first place". The address was refused, but the refusal
   itself printed the password. It is true from this version.

ADDITIONS:

2. /reference/log-redaction, "Where does the redaction happen?": the message that refuses a command
   line is one more place. "What happens now" below has the text. The sentence under that list says
   "In both places", which has been wrong since a third place was added.
3. /reference/log-redaction: "If an earlier version printed a password" suits a section of its own.
   It is worth a line in the release notes too.
4. /guide/troubleshooting#tenant-url-or-host-carries-a-scheme, the warning box: an address with
   credentials in it is refused without being repeated.

done/done_tenant-url-and-host-accept-a-pasted-url.md says that the message does not repeat an address
with credentials in it. That was not so until this version.
-->

---

**Applies to:** every command, for Qlik Sense Enterprise on Windows and for Qlik Sense Cloud.

## Summary

When Butler Sheet Icons refuses a command line, it says what was wrong and repeats what was typed. That could print a password. Butler Sheet Icons now leaves out whatever may be a password, and shows `[REDACTED]` in its place.

## What was wrong before

`--host` and `--tenanturl` take the name of a server. An address that also has a user name and a password in it is refused, because those have options of their own. But the message repeated the whole address, with the password in it:

```
error: option '--host <host>' argument 'https://admin:MyPassword@sense.example.com' is invalid. Credentials are not part of the host - the logon user and the API user have their own options. Enter the host on its own, for example "sense.example.com".
```

The same happened when the address came from an environment variable, such as `BSI_QSEOW_CST_HOST` or `BSI_QSCLOUD_CST_TENANTURL`.

Scheduled tasks, build servers and containers usually save what a program prints. A password in such a message could therefore end up in a log file that other people can read.

## What happens now

| What was typed                                                           | What the message shows                                    |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| A refused address, or other value, with a user name and a password in it | `[REDACTED]` in place of the whole value                  |
| An option that does not exist, with a value after `=`                    | The name of the option, and `[REDACTED]` as its value     |
| Words that do not belong to any option                                   | How many there were. The words themselves are not listed. |

The message still names the option, and the environment variable if the value came from one, so you can see which setting to correct:

```
error: option '--host <host>' value '[REDACTED]' from env 'BSI_QSEOW_CST_HOST' is invalid. Credentials are not part of the host - the logon user and the API user have their own options. Enter the host on its own, for example "sense.example.com".
```

```
error: unknown option '--apikye=[REDACTED]'
```

Words that do not belong to any option are usually the last part of a value that has a space in it and no quotes around it. That value can be a password, so the message now says what to look for instead:

```
error: too many arguments for 'create-sheet-thumbnails'. Expected 0 arguments but got 1. A value with a space in it needs quotes around it.
```

Other refused values are still shown, because they help you find the mistake. Examples are an address with a path or a port in it, a number that is out of range, and a word that is not one of the accepted ones.

## If an earlier version printed a password

This can have happened in versions up to and including 6.0.1. Look at the saved output of runs that stopped at once, with a message that starts with `error: option`, `error: unknown option` or `error: too many arguments`. If there is a password or an API key in it, replace that password or key, and delete the log if you can.
