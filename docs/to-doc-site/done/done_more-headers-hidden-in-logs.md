<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- reference/log-redaction.md - #authorization-headers, #cookies and #pictures-in-the-debug-log.
- guide/advanced/crash-dumps.md - points to the first of them.
-->

# Secret redaction: more is kept out of the log, and long messages no longer hold up a run

**Status:** pending publication
**Suggested target pages:** two bullets and a new section in `/reference/log-redaction`, and one of the bullets in `/guide/advanced/crash-dumps`. The publisher notes below have the details.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

Covers issues #955 and #1270, and the cookies and the pictures in the debug log, which have no issue.

1. /reference/log-redaction, "Patterns that are always redacted in text", the bullet on authorization
   headers. It says that Bearer, Basic and Token are recognised, and nothing else. From this version
   the value is also hidden after other words and without one. "Authorization headers" below has the
   rule and the examples.
2. /guide/advanced/crash-dumps, the list of what is replaced with [REDACTED], has the same bullet. A
   link to the first page is enough there.
3. /reference/log-redaction, "Property names that are always redacted", the list of names. Add
   `cookie` and `set-cookie`, with a link to or a short form of "Cookies from Qlik Sense Cloud" below.
   The rest of that section speaks of options only; the headers of an answer are the other thing that
   is redacted by name.
4. /reference/log-redaction, a section of its own after "Patterns that are always redacted in text":
   "Pictures in the debug log" below. The page speaks of passwords and keys only, and a picture of a
   sheet can hold something that is just as confidential.
5. "Long messages" needs no place on the site. It is worth a line in the release notes.
-->

---

**Applies to:** every command, for Qlik Sense Enterprise on Windows and for Qlik Sense Cloud. It is always on, and there is nothing to set.

## Summary

Butler Sheet Icons hides passwords and keys in its log and in crash dumps. It now recognises more kinds of `Authorization` headers. It also keeps the cookies from Qlik Sense Cloud, and the pictures it uploads there, out of the debug log. And a very long message no longer holds up a run.

## Authorization headers

An `Authorization` header holds the key or the password that one program sends to another. It can end up in a log when an error message repeats the request that failed.

Before, the value was hidden only when it came after the word `Bearer`, `Basic` or `Token`. Now it is also hidden after another word, such as `ApiKey` or `Negotiate`, and when there is no such word:

| In the message                              | In the log                                  |
| ------------------------------------------- | ------------------------------------------- |
| `Authorization: Bearer eyJhbGciOi…`         | `Authorization: Bearer [REDACTED]`          |
| `Authorization: ApiKey 3f9a81c2…`           | `Authorization: ApiKey [REDACTED]`          |
| `Authorization: 3f9a81c2…`                  | `Authorization: [REDACTED]`                 |
| `Proxy-Authorization: Negotiate YIIGhgYGK…` | `Proxy-Authorization: Negotiate [REDACTED]` |

The rule for `Bearer`, `Basic` and `Token` has not changed. After another word, or without one, the value is hidden if it looks like a key: it has at least ten characters, and there is a digit in it, a capital letter right after a small one, or 24 small letters in a row. Messages such as `Authorization: required` and `Authorization header is missing` can therefore still be read.

A `Digest` header is not changed. It holds a one-time answer that is calculated from the password, not the password itself.

The API key that Butler Sheet Icons sends to Qlik Sense Cloud always comes after `Bearer`, so earlier versions hid it too.

## Cookies from Qlik Sense Cloud

With `--loglevel debug` or `--loglevel silly`, the log shows the headers that Qlik Sense Cloud answers with. If there were cookies among them, the log showed those in full. A cookie can hold a session, and a session is as good as a password for as long as it lasts.

Now the log only says that there were cookies. The other headers are shown as before:

```
debug: CLOUD Got response 1 (headers): {
  "content-type": "application/json",
  "set-cookie": "***redacted***",
  "date": "Thu, 24 Dec 2026 14:22:46 GMT"
}
```

The other log levels, `info` among them, do not show these headers, in this version or in earlier ones.

If you have a debug log from an earlier version, take out the `set-cookie` lines and the cookies below them before you share it.

## Pictures in the debug log

With `--loglevel debug` or `--loglevel silly`, the log also held every picture that was uploaded to Qlik Sense Cloud. Each picture was there twice, as a long row of numbers. Anyone with the log could turn those numbers back into the picture, and see what is on the sheet.

Now the log only says how large the picture is:

```
debug: CLOUD Sending request 1 using config: {"method":"put", … ,"data":"[657227 bytes]"}
```

This also makes the log much smaller. In a test with an app that has three sheets, it went from 31 MB to 23 kB.

The other log levels never had pictures in them. Nor did the log of a run against Qlik Sense Enterprise on Windows, at any level.

If you have a debug log from an earlier version, take out the lines with `"method":"put"` in them before you share it. Each of those lines holds a picture.

## Long messages

Butler Sheet Icons cleans every message before it writes it to the log or to a crash dump. That could take a long time if the message had a very long piece of text in it without a single space, such as a key, an image or a list of addresses. The run stood still in the meantime: one line in the log with a key of 100,000 characters took about 18 seconds. Now it takes a few milliseconds.
