# `--blur-sheet-status public` works in Qlik Cloud apps that aren't published

Applies to Qlik Sense Cloud (`qscloud create-sheet-thumbnails`). Client-managed Qlik Sense is not affected.

## What was wrong

`--blur-sheet-status public` is meant to blur the thumbnails of all public sheets. In a Qlik Cloud app that isn't published, it blurred none of them. The public sheets got thumbnails that can be read, and the run did not say so.

In published apps the option has always worked. So have the other options for blurring: `--blur-sheet-number` and `--blur-sheet-title`.

`--exclude-sheet-status public`, which leaves public sheets out, has always worked in both kinds of app.

## What happens now

| The app is    | `--blur-sheet-status public` blurs    | `--blur-sheet-status published` blurs                   |
| ------------- | ------------------------------------- | ------------------------------------------------------- |
| published     | the sheets the app was published with | the sheets that users have added since, and made public |
| not published | the public sheets                     | the public sheets                                       |

Private sheets are blurred by neither. Use `--blur-sheet-number` or `--blur-sheet-title` for them.

## What you need to do

If you use `--blur-sheet-status public` for Qlik Cloud apps that aren't published, run Butler Sheet Icons again with the same options. The run replaces the readable thumbnails of the public sheets with blurred ones, and removes the readable ones from the app.

To see beforehand which sheets will be blurred, add `--dry-run`.

<!--
For whoever publishes this:
- It belongs on the page "Sheet Blurring" (docs/guide/concepts/sheet-blurring.md), under "What sheets to blur", with "Requires BSI <version of the release>".
- The page docs/examples/qscloud.md has an example with `--blur-sheet-status private`, which the program refuses. Correct it.
-->
