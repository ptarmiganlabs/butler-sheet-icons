# A copied browser that lost its executable permission is now caught before it is used

**Target pages:**

- `guide/advanced/air-gapped.md`: the new **platform-must-match** callout (§1), and a corrected
  row in the troubleshooting table near the end of the page (§2).
- `guide/troubleshooting.md`: one new entry (§3).

**Version gate:** not in 6.0.1. This is a `fix`, so it ships in 6.0.2 if it is merged before that
release (release pull request #1301), and in the release after it otherwise. Check which one lists
it, and add `::: warning Requires BSI X.Y.Z or later` with that number above the new
troubleshooting entry.

Both parts come from issue #931, the last open items on making a copied browser cache safe.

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

## 2. Correct the air-gapped troubleshooting row about `EACCES`

The table near the end of `air-gapped.md` currently says, for `the browser could not be started`:

> On Linux or macOS, `EACCES` in the message means the executable bit was lost in the copy.

That was the only symptom until now: the copy looked usable, and the failure surfaced only when
the browser was launched. Butler Sheet Icons now catches it before it gets that far, so the row
should say so. Add this row above the existing one:

| Symptom                                                 | Cause                                                                                                                           | Fix                                                                |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `cached browsers have lost their executable permission` | The browser cache was copied with a tool that drops file permissions — PowerShell's `Compress-Archive` and several zip tools do | `chmod -R u+x` on the cache directory, or copy it again with `tar` |

Leave the existing `EACCES` row in place. It still covers a browser started from somewhere
Butler Sheet Icons does not inspect, such as `--browser-executable-path`.

## 3. Troubleshooting entry: "not marked as executable"

**Symptom.** On Linux or macOS, `browser check` or `doctor` reports:

```
Result: FAILED - cached browsers have lost their executable permission
```

A screenshot run logs this:

```
Found 1 cached chrome build(s) for this machine whose browser executable is not marked as
executable, so it cannot be started: 157.0.8103.50. This happens when a browser cache is copied
with a tool that drops file permissions - PowerShell's Compress-Archive and several zip tools
do. Copy the cache again with tar, which keeps permissions, or restore them in place with:
chmod -R u+x "/opt/bsi/browser-cache". Browser cache directory: /opt/bsi/browser-cache
```

`browser install` reports this for a build that is already in the cache:

```
The cached chrome 157.0.8103.50 at /opt/bsi/browser-cache/chrome/linux-157.0.8103.50 is
complete, but its browser executable is not marked as executable, so it cannot be started.
```

**Cause.** Every file of the browser made it across, but the files lost their _executable_
permission on the way. Without it the operating system refuses to start the browser. Zip-based
tools are the usual cause, PowerShell's `Compress-Archive` in particular, when a cache is packed
on Windows and unpacked on Linux.

**Fix.** Nothing needs to be downloaded or copied again. Restore the permission on the files that
are already there, using the command the message prints:

```bash
chmod -R u+x "/opt/bsi/browser-cache"
```

Then run `browser check` again to confirm. If you copy the cache again later, use `tar`, which
keeps permissions.

**What Butler Sheet Icons does not do.** It does not delete such a browser and download a new
one, which is what it does when the browser files are actually missing. Here the files are fine,
and on a server without internet access a fresh download is not possible anyway. It stops and
tells you how to fix the copy you already have.

For scripts, the finding is `BSI-BROWSER-029`.

Windows has no executable permission, so this cannot happen there.

## Note for the publishing pass

Every message above was copied from a real run against a staged cache whose browser binary had
mode `644`; only the directory and platform in the paths were changed. The printed `chmod` command was then run as written, and `browser check` went from
`FAILED` to `OK`. Verify the wording against `src/lib/browser/browser-detect.js`,
`src/lib/browser/browser-install.js` and `src/lib/doctor/checks/browser-cache-executable.js`
before publishing, since a paraphrase is worse than no entry.
