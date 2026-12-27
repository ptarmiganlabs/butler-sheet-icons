# `--includesheetpart 3` includes the selection bar again

Applies to client-managed Qlik Sense (`qseow create-sheet-thumbnails`). Qlik Sense Cloud has no sheet part 3.

## What was wrong

`--includesheetpart 3` is meant to give a thumbnail of the sheet, its title and the selection bar. In newer releases of Qlik Sense, the selection bar was missing. The thumbnail was the same as the one that `--includesheetpart 2` gives, and the run did not say so.

The reason is that Qlik has moved the selection bar to another place on the page. It has been confirmed for Qlik Sense May 2026. Which release it started with is not known.

## What happens now

Part 3 is everything below the menu bar at the top of the page:

| Value | What is in the thumbnail                     |
| ----- | -------------------------------------------- |
| `1`   | The objects on the sheet                     |
| `2`   | The same, and the sheet title                |
| `3`   | The same as 2, and the selection bar         |
| `4`   | The whole page, with the menu bar at the top |

In May 2026, the selection bar shares its row with a few buttons: **Assets**, **Sheets**, **Bookmarks** and **Insight Advisor**. They are in the thumbnail too.

The selection bar is there even when nothing is selected. It then says "No selections applied". Butler Sheet Icons makes no selections, so that is what the thumbnails normally show.

In older releases, where the selection bar is still in its old place, nothing changes.

## What you need to do

Nothing, unless you use `--includesheetpart 3`. If you do, the thumbnails look different after the next run: they have one more row at the top, and the sheet itself is a little smaller. If you prefer the thumbnails as they were, use `--includesheetpart 2`.

<!--
For whoever publishes this:
- It belongs on the page "Sheet Parts" (docs/guide/concepts/sheet-parts.md), with "Requires BSI <version of the release>".
- That page says "If there are no active selections, the selection bar (part of option 3) may not be visible". On May 2026 the bar is always visible, so change or remove that note.
- The example picture there (sheet-parts-example.png) is from an older release. Take a new one, from an app with a neutral name.
- Confirm the pictures of all four parts on a live server before publishing.
-->
