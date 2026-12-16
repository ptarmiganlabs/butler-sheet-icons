<!--
DRAFT — not yet published.

Covers issue #1275: when the program reading a run's log closes it, the run now stops cleanly
before it exits with 141, instead of exiting at once.

PUBLISHER NOTES:

1. TARGET PAGE: `guide/advanced/crash-dumps.md`, the section **A closed output pipe is not a crash**
   (`#a-closed-output-pipe-is-not-a-crash`). Add the paragraph below at the end of the section's
   main text, before **Real failures are unaffected**. Nothing else in the section changes: a
   closed pipe is still not a crash, writes no crash report, and exits with 141.

2. PUBLISH WITH `exit-codes-and-json-run-report.md` and `stopping-a-run-from-another-program.md`,
   which this change also updated (the 141 row, the report's `interrupted` field, and "When the
   reader goes away"). All three describe 6.0.0.

3. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publishing time rather than trusting this note.
-->

# A closed log stops a run cleanly

> **Target page:** `guide/advanced/crash-dumps.md`, section **A closed output pipe is not a crash**. Add the paragraph below before **Real failures are unaffected**.

**During a run, the run stops cleanly first.** If the pipe closes while Butler Sheet Icons is working through apps, it no longer exits at the next line it writes. It stops the run the way Ctrl-C does: it closes the browser and puts back any app owner it changed with `--change-app-owner`. A session it started with `--login-method session` is ended. Any other sign-in is not signed out, as after Ctrl-C: the browser closes, and Qlik Sense ends that session when it times out. Then it exits with `141`, unless the run was already stopping because of Ctrl-C or a signal, in which case it keeps that stop's exit code. This is what happens when a program that starts Butler Sheet Icons and reads its log crashes or is killed. With [`--outputformat json`](/guide/advanced/json-run-report#when-the-reader-goes-away), the report is still written to standard output. A command that is not working through apps, such as `browser list-available | head -3`, still exits at once.

The clean stop can take a few seconds, and in a shell pipeline such as `... | head` the prompt only comes back when it is done. Pressing Ctrl-C while it runs exits at once and skips the rest of the clean-up, as a second Ctrl-C always does.
