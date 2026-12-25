<!--
PUBLISHED 2026-12-25 to the doc site via ptarmiganlabs/butler-sheet-icons-docs#159 (into `next`;
production follows when `next` is merged to the doc site's `main` at the release). The version gate
is 6.1.0, read from the open release pull request.

Where it went:
- guide/configuration/qlik-sense-cloud.md - a new section, #how-thumbnails-are-replaced, with
  #a-pause-in-the-log, #when-icons-are-removed and #repairing-broken-thumbnails.
- guide/concepts/interrupting-a-run.md, sheet-exclusion.md, how-it-works.md and run-card.md,
  guide/troubleshooting.md and reference/qscloud.md - text that described the old order is
  corrected, and points to the new section.
-->

# Qlik Sense Cloud: sheets keep their thumbnails when a run fails or is stopped

**Status:** pending publication
**Suggested target pages:** corrections to three pages that describe the old behaviour, a new section in `/guide/configuration/qlik-sense-cloud`, and a few smaller additions. The publisher notes below list them all.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. Do not copy a version number from this draft.

<!--
PUBLISHER NOTES

Covers issue #1217.

WRONG once this version is out. Each of these three has a link to the issue:

1. /guide/concepts/interrupting-a-run, "What happens to the app it was in the middle of". Remove the
   warning box "Qlik Sense Cloud: the old thumbnail images may already be gone". The sentence above it
   ("nothing is changed in that app") now holds on both platforms, so it need not name only Qlik Sense
   Enterprise on Windows. The note in done/done_interrupting-a-run.md that says not to restore the old
   sentence is about versions before this one.
2. /guide/concepts/sheet-exclusion#sheets-that-are-always-skipped. A skipped sheet keeps the thumbnail
   it had on both platforms. Remove the sentence on Qlik Sense Cloud.
3. /guide/troubleshooting#failed-to-create-a-thumbnail-for-some-sheets. Remove the paragraph that starts
   "On Qlik Sense Cloud that old image may no longer exist".

A short note for people on earlier versions belongs in each of the three places.

SMALLER CHANGES:

4. /guide/troubleshooting, "Failed to upload N of M thumbnail image(s)": step 1 says that existing icons
   are intact and that there is nothing to clean up. On Qlik Sense Cloud that is true from this version.
5. /guide/troubleshooting, "Still stretched after a new run?": Butler Sheet Icons uses the same file name
   every time on Qlik Sense Enterprise on Windows only.
6. /guide/concepts/how-it-works, step "Upload and assign": on Qlik Sense Cloud, new images are added next
   to the ones in use, and old ones that no sheet uses are deleted.
7. /guide/concepts/run-card, the table of log lines: add the line under "Removing icons" below.
8. /reference/qscloud#remove-sheet-icons, the tip box: the image files are kept when an icon could not be
   removed.

"What you may notice" suits a new section in /guide/configuration/qlik-sense-cloud.
/guide/concepts/dry-run is still right.
-->

---

**Applies to:** `qscloud create-sheet-thumbnails` and `qscloud remove-sheet-icons`. Nothing changes for Qlik Sense Enterprise on Windows, where Butler Sheet Icons never deleted images.

## Summary

On Qlik Sense Cloud, Butler Sheet Icons no longer deletes a sheet's thumbnail before the new one is in place. If a run fails or is stopped, every sheet still has a thumbnail. A sheet that the run skips, or cannot capture, keeps the thumbnail it had.

## What was wrong before

For each app, `qscloud create-sheet-thumbnails` started by deleting the thumbnail images that earlier runs had put there. The sheets went on pointing at those images until the new ones had been captured, uploaded and assigned, which can take many minutes. A sheet was left with a broken thumbnail if:

- the run failed, or was stopped, before the new thumbnails were in place
- the sheet was excluded, for example with `--exclude-sheet-number` or `--exclude-sheet-status`, even if the run succeeded
- the sheet was skipped because it is hidden or empty, even if the run succeeded
- the sheet could not be captured or updated

## What happens now

For each app, Butler Sheet Icons works in this order:

1. It captures the sheets. This takes nearly all of the time, and nothing in the app changes while it goes on.
2. It deletes old thumbnail images that no sheet uses. Images it did not make itself are left alone, which was not the case before.
3. It uploads the new images, next to the ones the sheets are using.
4. It points the sheets at the new images and saves the app.

The image a sheet was using until then stays in the app, and the next run deletes it.

A run that fails or is stopped in steps 1 to 3 leaves every sheet with the thumbnail it had. If that happens in step 4, some sheets may have their new thumbnail while the others still have the old one. In both cases, run the command again. There is nothing to clean up first.

## What you may notice

### New file names in the app's media library

Qlik Sense Cloud does not let a new image replace one that has the same name. If the usual name is taken, the new image gets a number at the end, such as `thumbnail-3-2.png` instead of `thumbnail-3.png`. The run after that can use the usual name again, so a sheet's image alternates between the two.

The files in the image directory on your computer keep their usual names.

If you have used one of these images somewhere else in the app, for example in an image object, it still shows a picture of the same sheet. The picture may be one run older than the sheet's own thumbnail.

### More image files

Because the previous images stay until the next run, an app holds more thumbnail images than before. The number does not grow from run to run.

### A pause in the log

Qlik Sense Cloud limits how many uploads and deletions it accepts: 100 per minute and user, as of December 2026. An app with more than about 25 sheets can reach that limit. Butler Sheet Icons now waits for as long as Qlik Sense Cloud asks it to, and then goes on:

```
info: Qlik Sense Cloud limits how many requests it takes per minute. Waiting 13 seconds before going on.
```

You do not need to do anything. Earlier versions did not wait, so the thumbnails of a large app could fail to upload.

### Warnings about old images

If Butler Sheet Icons cannot delete old images, it logs one of these warnings and goes on. The sheets still get their new thumbnails, and the exit code is not affected.

```
warn: CLOUD APP: Could not delete 2 of 14 old thumbnail images in app <app id>. They do no harm there, and the next run tries again. Request failed with status code 403
```

```
warn: CLOUD APP: Could not see which thumbnail images the sheets in app <app id> use, so no old ones are deleted. The next run tries again. <reason>
```

One such warning needs no action. If you see it in every run, old images collect in the app. The reason is at the end of the line. For status code 403, check that the owner of the API key may edit the app.

### Private sheets that belong to other people

Butler Sheet Icons sees only the sheets that the owner of the API key can see. If somebody else has made a private copy of a sheet, the copy uses the same thumbnail image as the original. It still has a thumbnail after each run, but that thumbnail may be one run older than the original's.

The exception is a run that fails or is stopped in the few seconds between steps 2 and 3. Such a copy may then have no thumbnail until the next run.

## Removing icons

`qscloud remove-sheet-icons` first removes the icon from each sheet and then deletes the thumbnail images. It now deletes the images only if no sheet has an icon left. If an icon could not be removed, that sheet may still be using one of the images, so they are all kept:

```
info:   kept the thumbnail media files in the app media library, as 1 sheet(s) may still use them
```

Earlier versions deleted the images anyway, which left such a sheet with a broken icon.

Fix the problem that the log describes and run the command again. It removes the remaining icons and then deletes the images.

## Repairing broken thumbnails from earlier versions

Run `qscloud create-sheet-thumbnails` for the app. If you normally exclude the sheet, include it once. If you would rather have no icon on it, `qscloud remove-sheet-icons` removes the icons from all sheets in the app.
