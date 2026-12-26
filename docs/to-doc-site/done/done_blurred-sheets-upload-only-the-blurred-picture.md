<!--
PUBLISHED 2026-12-26 to the doc site, with 6.1.0: ptarmiganlabs/butler-sheet-icons-docs#160 (into
`next`, 2026-12-25) and ptarmiganlabs/butler-sheet-icons-docs#161 (`next` into `main`).

Where it went:
- guide/concepts/sheet-blurring.md - the section "What is uploaded to Qlik Sense", a warning at the
  top of the page, and the changed bullet about blurred copies.
- guide/configuration/qlik-sense-cloud.md - how thumbnails are replaced, and the warnings about old
  images.
- guide/concepts/run-card.md, guide/concepts/how-it-works.md, guide/advanced/ci-cd.md and
  reference/qseow.md - the smaller changes.

The release text of 6.1.0 begins with a note for people who blur sheets, as asked for below.
-->

# Only the blurred picture of a blurred sheet is uploaded

**Status:** pending publication
**Suggested target pages:** a new section in `/guide/concepts/sheet-blurring`, and small changes in `/guide/configuration/qlik-sense-cloud`, `/guide/concepts/run-card`, `/guide/concepts/how-it-works` and `/guide/advanced/ci-cd`. The publisher notes below have the details.
**Version gate:** not released yet. Read the open release-please PR title for the version before publishing. The text says 6.1.0, which is the version that was being prepared when this was written.

<!--
PUBLISHER NOTES

1. /guide/concepts/sheet-blurring:
   - The second bullet at the top says that a blurred image "is set as the sheet icon". Replace it
     with: "A blurred copy of every sheet's picture is saved on the computer that runs BSI, next to
     the regular one. If a sheet matches any blur filter, the blurred picture is uploaded and
     becomes the sheet's icon. The regular one is not uploaded."
   - The warning "The image directory holds unblurred images too" stays as it is.
   - The new section goes before "Files on disk", as
     "## What is uploaded to Qlik Sense {#what-is-uploaded}". Everything from "What is uploaded"
     to the end of "Pictures that a run does not reach" below is its text.
   - Link to the section from the top of the page, so that people who already blur sheets see that
     they have to run again.
2. /guide/configuration/qlik-sense-cloud, "How thumbnails are replaced". See "Changes for Qlik
   Sense Cloud" below.
3. /guide/concepts/run-card:
   - The sample says "uploaded 20 image file(s)" for 10 captured sheets, one of them blurred. It is
     11 now. "images kept ... 44 file(s)" stays: that is what is on disk.
   - In the table of old and new log lines, the row "uploaded N image file(s) to content library"
     gets: "From BSI 6.1.0, N is one for each captured sheet, and two or three for a blurred one".
4. /guide/concepts/how-it-works, "Upload and assign": "Uploads images" becomes "Uploads the picture
   that each sheet is going to show", with a link to the new section.
5. /guide/advanced/ci-cd, "Artifacts and outputs". See "Changes for the CI/CD page" below.
6. The release notes should tell people who blur sheets to run again, with a link to the new
   section.
-->

---

**Applies to:** `qseow create-sheet-thumbnails` and `qscloud create-sheet-thumbnails`, when any of the `--blur-sheet-...` options is used.

## What is uploaded

::: warning Changed in BSI 6.1.0: run again if you blur sheets
Earlier versions uploaded **both** pictures of every sheet: the blurred one, and the one that can be read. A blurred sheet showed the blurred picture, but the readable one was stored next to it. Somebody who knew or guessed its address could open it.

Upgrade, and run Butler Sheet Icons once more with the same options as before. The run takes care of the readable pictures of the sheets that it blurs. See [What to do after upgrading](#after-upgrading).
:::

Butler Sheet Icons uploads one picture for each sheet, the one that the sheet is going to show:

| The sheet is | Uploaded            | Stays on the computer that runs BSI |
| ------------ | ------------------- | ----------------------------------- |
| blurred      | the blurred picture | both pictures                       |
| not blurred  | the regular picture | both pictures                       |

Who could open the readable pictures depends on where they are stored:

- **Client-managed Qlik Sense:** everybody who may read the content library. A content library has security rules of its own, so this can include people who may not open the app.
- **Qlik Sense Cloud:** everybody who may open the app. The pictures are stored in the app itself.

## What to do after upgrading {#after-upgrading}

If you have never blurred a sheet, there is nothing to do.

Otherwise, run `create-sheet-thumbnails` again for the same apps, **with the same options as before**. For each sheet that the run blurs, the readable picture that is already in Qlik Sense goes away:

- **Client-managed Qlik Sense:** the blurred picture is stored over the readable one, under the same file name. So a blurred sheet has two files in the content library, and both are blurred:

    ```text
    thumbnail-<app id>-3.png
    thumbnail-<app id>-3-blurred.png
    ```

- **Qlik Sense Cloud:** the readable picture is deleted from the app's media library.

This also works for a sheet that has been moved to another place in the app since the last run, and for a sheet that you blur for the first time.

::: tip If you use the pictures somewhere else
If a mashup or a web page shows `thumbnail-<app id>-3.png` from the content library, and sheet 3 is blurred, it now shows the blurred picture.
:::

## Pictures that a run does not reach {#not-reached}

A run only takes care of the sheets that it captures and blurs. A readable picture from an earlier version can still be there if:

- the sheet is excluded now, or could not be captured in the last run
- the sheet has been removed from the app
- on client-managed Qlik Sense, the sheet has had more than one other place in the app over time. The run finds the picture from the place that the sheet had in the last run, but not from places before that
- on client-managed Qlik Sense, the app has been deleted. Its pictures are still in the content library
- on client-managed Qlik Sense, an earlier run used another content library with `--contentlibrary`

Delete those pictures yourself:

- **Client-managed Qlik Sense:** in the QMC, open **Content libraries**, edit the library, and choose **Contents** under **Associated items**. Select the pictures and click **Delete**. Their names start with `thumbnail-`, followed by the app's id and the number of the sheet. If you are not sure which ones to delete, or if sheets have been moved or removed since you began to blur them, delete all the pictures of the app and then run `create-sheet-thumbnails` again. `qseow remove-sheet-icons` does not delete any pictures.
- **Qlik Sense Cloud:** run `qscloud remove-sheet-icons` for the app, which deletes all its thumbnail pictures, and then `create-sheet-thumbnails` again.

The computer that runs Butler Sheet Icons keeps both pictures of every sheet, in the folder given by `--imagedir`. Let only the right people read that folder.

## Changes for Qlik Sense Cloud

### In the numbered list and the sentence after it

Today:

> The image a sheet was using until then stays in the app, and the next run deletes it.

New:

> The image a sheet was using until then stays in the app, and the next run deletes it. There is one exception: if the sheet is blurred now and was using a readable image, that image is deleted at the end of the same run.

### In "Warnings about old images"

A third warning, and the only one that needs attention:

```text
warn: CLOUD APP: App <app id> still has old thumbnail images on which blurred sheets can be read: thumbnail-3.png. Run again, or delete them from the app's media library in Qlik Cloud. <reason>
```

The blurred sheets have their new thumbnails, but a readable image from an earlier run could not be deleted. The next run tries again. If the warning comes back, look at the reason at the end of the line. For status code 403, check that the owner of the API key may edit the app.

The exit code is not affected by this warning.

### In "Private copies of a sheet"

> If you blur a sheet that was not blurred before, a private copy of it that somebody else has made loses its thumbnail. Otherwise the copy would keep a readable picture of the sheet in the app.

## Changes for the CI/CD page

After "In CI, you can upload the `img` directory as a build artifact for review or auditing":

> The directory also holds the readable picture of every blurred sheet. If you blur sheets, make sure that only the right people can open the artifact, or upload only the files whose names end with `-blurred.png`.
