# Secret redaction: more headers are hidden, and long messages no longer hold up a run

**Status:** pending publication
**Suggested target pages:** one bullet in `/reference/log-redaction`, and the same bullet in `/guide/advanced/crash-dumps`. The publisher notes below have the details.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

Covers issues #955 and #1270.

1. /reference/log-redaction, "Patterns that are always redacted in text", the bullet on authorization
   headers. It says that Bearer, Basic and Token are recognised, and nothing else. From this version
   the value is also hidden after other words and without one. "Authorization headers" below has the
   rule and the examples.
2. /guide/advanced/crash-dumps, the list of what is replaced with [REDACTED], has the same bullet. A
   link to the first page is enough there.
3. "Long messages" needs no place on the site. It is worth a line in the release notes.
-->

---

**Applies to:** every command, for Qlik Sense Enterprise on Windows and for Qlik Sense Cloud. It is always on, and there is nothing to set.

## Summary

Butler Sheet Icons hides passwords and keys in its log and in crash dumps. It now recognises more kinds of `Authorization` headers, and a very long message no longer holds up a run.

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

## Long messages

Butler Sheet Icons cleans every message before it writes it to the log or to a crash dump. That could take a long time if the message had a very long piece of text in it without a single space, such as a key, an image or a list of addresses. The run stood still in the meantime: one line in the log with a key of 100,000 characters took about 18 seconds. Now it takes a few milliseconds.
