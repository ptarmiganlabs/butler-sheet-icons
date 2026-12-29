# How long Butler Sheet Icons supports a Qlik Sense release

**Applies to:** `qseow create-sheet-thumbnails`, against client-managed Qlik Sense (QSEoW). Qlik Sense Cloud has no releases, and nothing changes there.

**Suggested target page:** `/reference/supported-versions`. The rule should be a section of its own, near the top. The dates fit in the table of supported versions as a column, and its Status column should then say whether a release is still supported. The troubleshooting page needs an entry for the warning. The examples on other pages that name an old release with `--sense-version` now cause the warning, so they should leave the option out or name a current release. The generated option table in the QSEoW reference has to be refreshed, as the help text of `--sense-version` has changed.

::: warning Requires Butler Sheet Icons X.Y.Z or later
Earlier versions don't warn about old Qlik Sense releases.
:::

## The rule

Butler Sheet Icons supports a Qlik Sense release for **24 months** after it came out. That is as long as Qlik supports it, and there is no extra time after that.

When the 24 months have passed:

1. **First, Butler Sheet Icons warns.** Everything works as before: the same options are accepted, and thumbnails are created as usual. Each run gives one warning in the log.
2. **Later, a new major version stops accepting the release.** A major version is one where the first number changes. It never happens in a smaller update, and the release notes say which Qlik Sense releases are affected.

So before you upgrade Butler Sheet Icons to a new major version, check that your Qlik Sense release is still supported. If it isn't, upgrade Qlik Sense first, or stay on the version of Butler Sheet Icons you have.

## When support ends

| Qlik Sense release          | Value for `--sense-version` | Supported through |
| --------------------------- | --------------------------- | ----------------- |
| November 2026               | `2026-Nov`                  | 17 November 2028  |
| May 2026                    | `2026-May`                  | 19 May 2028       |
| November 2025               | `2025-Nov`                  | 5 November 2027   |
| May 2025                    | `2025-May`                  | 7 May 2027        |
| November 2024               | `2024-Nov`                  | 26 November 2026  |
| May 2024                    | `2024-May`                  | 14 May 2026       |
| February 2024               | `2024-Feb`                  | 13 February 2026  |
| November 2023               | `2023-Nov`                  | 14 November 2025  |
| August 2023                 | `2023-Aug`                  | 29 August 2025    |
| May 2023                    | `2023-May`                  | 16 May 2025       |
| February 2023               | `2023-Feb`                  | 16 February 2025  |
| November 2022               | `2022-Nov`                  | 8 November 2024   |
| August 2022, and all before | `pre-2022-Nov`              | 23 August 2024    |

The dates follow Qlik's own [product lifecycle page](https://community.qlik.com/t5/Product-Lifecycle/Qlik-Sense-Enterprise-on-Windows-Product-Lifecycle/ta-p/1826335). The date for August 2022 is for that release; the ones before it ended earlier.

### How the list changes

- **A new Qlik Sense release** is added in an update of Butler Sheet Icons, together with the date its support ends.
- **A release gets too old** on its date, without any update. Butler Sheet Icons compares the date with the clock of the computer it runs on. A version you downloaded a year ago therefore starts to warn on the right day.
- **A release is removed** only in a new major version.

## The warning

It comes once per run, near the start, also on a dry run. It doesn't stop the run and doesn't change the exit code. With `--outputformat json` it is in the log and not in the report.

### The server runs an old release

```text
warn: QSEOW: The server runs Qlik Sense 2023-Nov, which is past its support. Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does, and for this one that ended on 2025-11-14. The run goes on, but a coming major version of Butler Sheet Icons will not accept this release. To be ready for that, upgrade Qlik Sense to a release that is still supported.
```

Butler Sheet Icons asked the server which release it runs. Plan an upgrade of Qlik Sense.

### An old release is named in your settings

```text
warn: QSEOW: --sense-version or BSI_QSEOW_CST_SENSE_VERSION names Qlik Sense 2023-Nov, which is past its support. Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does, and for this one that ended on 2025-11-14. The run goes on, but a coming major version of Butler Sheet Icons will not accept this release. If the server runs a newer release, leave out the option and the variable, and Butler Sheet Icons asks the server. If it doesn't, upgrade Qlik Sense to a release that is still supported.
```

You named the release, with the `--sense-version` option or the `BSI_QSEOW_CST_SENSE_VERSION` environment variable, so the server was not asked. **Your server may be newer than this.** An old name is easily left behind in a script or an `.env` file when Qlik Sense is upgraded.

Remove the option from your scripts, and the variable from your environment or `.env` file. Butler Sheet Icons then asks the server. If the warning still appears, now starting with "The server runs", the server really is that old.

### The release can be one of several old ones

```text
warn: QSEOW: The server's repository build 31.20.1.0 can be one of several Qlik Sense releases: 2022-Nov, 2023-Feb, 2023-May. The run goes on as if it were 2023-May. To name the release yourself, use --sense-version. All of them are past their support. Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does, and for the newest of them that ended on 2025-05-16. A coming major version of Butler Sheet Icons will not accept these releases. To be ready for that, upgrade Qlik Sense to a release that is still supported.
```

Butler Sheet Icons can't tell the releases from November 2022 to May 2023 apart. Naming the release makes the first part go away, but not the part about support.

### When there is no such warning

- The server didn't say which release it runs. Butler Sheet Icons then assumes the newest one it knows, and gives another warning about that.
- The server is newer than the releases Butler Sheet Icons knows.
- `qseow remove-sheet-icons` never finds out the release, so it doesn't warn.

### The date in the warning is still to come

Then the clock of the computer that runs Butler Sheet Icons is wrong. Set it right, and the warning goes away. A clock that is behind has the opposite effect: a warning that should be there is missing.

## Turning the warning off

There is no option for that. `--loglevel error` hides it, but hides all other warnings too.
