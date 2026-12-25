<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- guide/advanced/air-gapped.md - two new rows in the table of failures, one corrected row, and a
  warning about staging the browser on the server's own operating system.
- guide/troubleshooting.md - #browser-lost-execute-permission and #account-may-not-run-browser.
- reference/doctor.md - #doctor-json-browser-cannot-start.
- guide/concepts/browser-detection-and-environment-variables.md - what counts as a usable browser.
-->

# A copied browser that cannot be started is now caught before it is used

**Target pages:**

- `guide/advanced/air-gapped.md`: the new **platform-must-match** callout (§1), and two new rows and
  one corrected row in the table under "When `browser check` fails" (§2).
- `guide/troubleshooting.md`: two new entries under "A cached browser was rejected" (§3).
- `guide/concepts/browser-detection-and-environment-variables.md`, "Cached browser": the check that
  the browser program is present now also covers that it can be started (§3).

**Version gate:** not in 6.0.1. This is a `fix`, so it ships in the first release after 6.0.1 that is
cut with it merged. Check which release lists it, and use that number where the texts below say
X.Y.Z.

All of it comes from issue #931, the last open items on making a copied browser cache safe.

---

## 1. Callout: the browser must be staged on the same operating system

`air-gapped.md` already states this rule, but as one bullet among several in the Route B
prerequisites, where it is easy to read past. It is the most common staging mistake. The
connected machine is usually an administrator's laptop and the target a Windows Server, so the
rule deserves its own callout, placed directly above the Route B steps:

```markdown
::: warning Stage the browser on the same operating system as the server
A browser downloaded on one operating system cannot run on another. To stage a browser for a
Windows Sense server, run `browser install` on a Windows machine. A browser downloaded on a Mac
or on Linux will not work there.

Butler Sheet Icons checks this and refuses a cache staged on the wrong operating system, with:

    Found 1 cached chrome build(s), but none built for this machine (platform "win64").
    Cached chrome builds are for: mac_arm. A browser cache copied from a machine with a
    different operating system cannot be used.

Two combinations are accepted: a 32-bit Windows build on 64-bit Windows, and an Intel macOS
build on Apple Silicon.
:::
```

Verify the quoted message against `guide/troubleshooting.md`, which already carries it verbatim,
so the two pages stay word-for-word identical.

## 2. The table under "When `browser check` fails"

Two new rows, above the one for `the browser could not be started`:

| The `Result:` line says                                  | Why                                                                                                                                                                                                                 | What to do                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cached browsers have lost their executable permission`  | Route B on Linux or macOS: the browser was copied with a tool that drops file permissions. PowerShell's `Compress-Archive` and several zip tools do.                                                                | Run the `chmod -R a+x` command that the report prints, or copy the folder again with `tar`                                                            |
| `this account is not allowed to run the cached browsers` | Route B on Linux or macOS: the browser may be run by other accounts, but not by the one that runs Butler Sheet Icons. Or the folder is on a disk mounted with the `noexec` option, which stops every program on it. | Give that account permission to read and run the files in the browser cache, or keep the cache on another disk and name it with `--browser-cache-dir` |

The row for `the browser could not be started` says today:

> On Linux or macOS, `EACCES` in the message means the executable bit was lost in the copy.

A copied browser cache no longer gets that far. What is left is Route A, a browser named with
`--browser-executable-path`, so the sentence should become:

> On Linux or macOS, `EACCES` in the message means that this account is not allowed to run the
> browser named with `--browser-executable-path`.

Its advice "or copy it again with `tar`" goes with it: the thing to do is to give the account
permission to run that browser.

## 3. Two entries under "A cached browser was rejected"

Three sentences in the introduction of that section need a small change first:

- "with the browser program actually present" becomes "with a browser program that is present and can
  be started". The same goes for the list on the page "Cached browser" that it links to.
- "The three messages below are the ones you will see" becomes "The messages below are the ones you
  will see".
- The version box says that the messages were added in 5.0.0. The two below were added in X.Y.Z.
  Before that, such a browser was accepted, and the run failed when it was started.

Place the two entries after "The cache is incomplete".

### Entry: "The browser lost its execute permission"

```
Found 1 cached chrome build(s) for this machine whose browser executable is not marked as
executable, so it cannot be started: 157.0.8103.50. This happens when a browser cache is copied
with a tool that drops file permissions - PowerShell's Compress-Archive and several zip tools
do. Copy the cache again with tar, which keeps permissions, or restore them in place with:
chmod -R a+x "/opt/bsi/browser-cache". Browser cache directory: /opt/bsi/browser-cache
```

This happens on Linux and macOS. The browser program is there, but the file has lost its _execute_
permission on the way, and without it the operating system refuses to start the program.

**Solution:** restore the permission, with the command that the message prints:

```bash
chmod -R a+x "/opt/bsi/browser-cache"
```

Then run `browser check` to see that the browser starts. If you copy the cache again later, pack it
with `tar`, which keeps permissions.

`browser install` does not download a new browser over one that is already in the cache. It stops
with the same explanation:

```
The cached chrome 157.0.8103.50 at /opt/bsi/browser-cache/chrome/linux-157.0.8103.50 cannot be
started: its browser executable is not marked as executable.
```

### Entry: "This account is not allowed to run the browser"

```
Found 1 cached chrome build(s) for this machine whose browser executable this account is not
allowed to run: 157.0.8103.50. Check who owns the file and who may run it, and whether its disk
is mounted with the noexec option, which stops every program on it. Browser cache directory:
/opt/bsi/browser-cache
```

This happens on Linux and macOS. The browser program has an execute permission, and the operating
system still does not let this account run it. There are two reasons for that:

- **The permission is for somebody else.** The browser was installed by an administrator, for
  example, and Butler Sheet Icons runs as a service account.
- **The disk is mounted with the `noexec` option.** No program on such a disk can be started,
  whatever the permissions of its file say.

**Solution:** look at the owner and the permissions of the browser program first. `browser check`
prints the command, with the full path filled in:

```bash
ls -l "/opt/bsi/browser-cache/chrome/linux-157.0.8103.50/chrome-linux64/chrome"
```

If the account that runs Butler Sheet Icons may not run the file, give it permission to read and run
the files in the browser cache. If it may, look at the disk. On Linux, this shows its options:

```bash
findmnt --target "/opt/bsi/browser-cache/chrome/linux-157.0.8103.50/chrome-linux64/chrome"
```

If `noexec` is among them, keep the browser cache on another disk, and point Butler Sheet Icons at it
with `--browser-cache-dir` or `BSI_BROWSER_CACHE_DIR`.

### For both entries: when another browser build in the cache works

An upgrade can leave two builds in the cache: the old one, which works, and the new one, which was
copied in without its permission. Butler Sheet Icons then names the build it needs, and the one that
could be used until the copy is repaired:

```
This run needs --browser-version "recommended" (build 157.0.8103.50). Other cached chrome builds
that this machine can run: 156.0.8078.47. Set --browser-version to one of those build ids to use it
instead.
```

It does not use the other build unless it is told to.

## 4. For scripts that read the JSON report

`doctor check --outputformat json` runs the same checks as `browser check`, among others, and prints
its report as JSON. For a script that looks at the findings:

| Finding           | Meaning                                                         |
| ----------------- | --------------------------------------------------------------- |
| `BSI-BROWSER-029` | Browsers in the cache have lost their execute permission        |
| `BSI-BROWSER-030` | This account is not allowed to run browsers in the cache        |
| `BSI-BROWSER-031` | The build that is needed is in the cache, but cannot be started |

- `BSI-BROWSER-009` (browser program missing), `-029` and `-030` are errors only when the build that
  is needed has the fault, or when it is not known which build is needed. When another build in the
  cache has it, they are warnings, and the `Result:` line is about the build that is needed.
- The `docs` field of the findings about staged browsers named a page that does not exist. It is
  `guide/advanced/air-gapped` now.

## Note for the publishing pass

Windows has no execute permission of this kind, so neither message can appear there.

Every message above comes from a real run on macOS, against copies of a browser cache: one whose
files had lost the permission (mode `644`), one whose browser program everybody but its owner may run
(mode `655`), and one on a disk mounted `noexec`. Only the directory, the platform and the older build
id were changed. The printed `chmod` command was run as written, and `browser check` then went from
`FAILED` to `OK`. Verify the wording against `src/lib/browser/browser-detect.js`,
`src/lib/browser/browser-inventory.js`, `src/lib/browser/browser-install.js` and
`src/lib/doctor/checks/browser-cache-executable.js` before publishing, since a paraphrase is worse
than no entry.
