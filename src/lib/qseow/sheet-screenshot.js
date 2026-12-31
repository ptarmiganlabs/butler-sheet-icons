import { Jimp } from 'jimp';

import { sleep } from '../../globals.js';
import { QSEOW_SHEET_PART_SELECTORS, QSEOW_SHEET_PART_STARTS_BELOW } from './sheet-parts.js';
import { sheetWasStillLoading, stillLoadingWarning } from '../util/sheet-loading.js';
import { fitSheetPartToThumbnailAspect } from '../util/thumbnail-aspect-fit.js';
import { keepEvidenceOfFailure, openPage } from '../util/sheet-failure-evidence.js';
import { assertNoSenseErrorDialog, waitForSheetPart } from '../util/sense-error-dialog.js';
import { QseowError } from '../util/errors.js';
import { QSEOW_LOGIN_FORM } from './qseow-app-session.js';

/**
 * Navigates to a sheet and captures it to disk.
 *
 * Split from the blur step below rather than folded into one function as the Cloud twin does
 * (`../cloud/sheet-screenshot.js`), because the two failures mean different things on QSEoW and
 * that difference is load-bearing: a capture failure fails the whole run, while a blur failure
 * drops the one sheet, is counted, and lets the run continue. Cloud treats both the same way.
 * Reconciling that is #1091 step 4's job, not this extraction's - this step is behaviour-preserving.
 *
 * @param {object} page - Puppeteer page instance.
 * @param {string} appUrl - URL of the app.
 * @param {string} imgDir - Directory to save images.
 * @param {string} appId - App ID.
 * @param {object} sheet - Sheet object.
 * @param {number} iSheetNum - Sheet number.
 * @param {object} options - Options object.
 * @param {object} logger - Logger instance.
 * @param {number} pageTimeout - Page operation timeout in milliseconds.
 *
 * @returns {Promise<{ fileName: string, fileNameShort: string }>} The captured file, full path and
 *     basename. The basename is what the upload and update steps carry.
 *
 * @throws {QseowError} When Qlik Sense shows its error dialog instead of the sheet.
 */
export async function captureSheetImage(
    page,
    appUrl,
    imgDir,
    appId,
    sheet,
    iSheetNum,
    options,
    logger,
    pageTimeout
) {
    // Build URL to current sheet
    const sheetUrl = `${appUrl}/sheet/${sheet.qInfo.qId}`;
    logger.debug(`Sheet URL: ${sheetUrl}`);

    const fileName = `${imgDir}/qseow/${appId}/thumbnail-${appId}-${iSheetNum}.png`;
    const fileNameShort = `thumbnail-${appId}-${iSheetNum}.png`;

    const evidence = {
        imagePath: `${imgDir}/qseow/${appId}/sheet-${iSheetNum}-failed.png`,
        failure: `sheet ${iSheetNum} failed`,
        askedFor: sheetUrl,
        loginSelectors: QSEOW_LOGIN_FORM,
        logPrefix: 'QSEOW APP',
        logger,
        options,
        pageTimeout,
    };

    await keepEvidenceOfFailure(page, evidence, async (seen) => {
        // Open sheet in browser, then take screen shot
        seen.response = await openPage(page, sheetUrl, pageTimeout);

        await sleep(options.pagewait * 1000);

        // Which part of the sheet to capture. The map is the single source
        // of truth for the values --includesheetpart accepts - see
        // sheet-parts.js.
        const selector = QSEOW_SHEET_PART_SELECTORS[options.includesheetpart];

        // Wait for the element we're interested in, or for Qlik Sense to say why it is not coming
        // (issue #1165).
        const dialogContext = { insteadOf: 'the sheet', ErrorClass: QseowError, logger };
        await waitForSheetPart(page, selector, dialogContext);

        // The hub shows thumbnails in a 3:2 box and stretches anything else to fill it (#1246), so
        // bring the captured element to 3:2 by resizing the browser. Done at most once per page;
        // later sheets of the app keep the new size. Capture the element it returns, because the
        // new layout can replace the one found before it.
        const { element: sheetMainPart, clip } = await fitSheetPartToThumbnailAspect(
            page,
            selector,
            {
                logger,
                logPrefix: 'QSEOW APP',
                sheetPart: options.includesheetpart,
                below: QSEOW_SHEET_PART_STARTS_BELOW[options.includesheetpart],
            }
        );

        // Checked before the shutter rather than after: the two are
        // milliseconds apart, and of the two ways to be wrong, a
        // spurious warning is far cheaper than staying silent about a
        // thumbnail that shows the loading screen.
        if (await sheetWasStillLoading(page, logger)) {
            logger.warn(
                stillLoadingWarning('QSEOW APP', iSheetNum, sheet?.qMeta?.title, options.pagewait)
            );
        }

        await sheetMainPart.screenshot({
            path: fileName,
            ...(clip && { clip }),
        });

        // And once more after the shutter: a dialog that arrived while the browser was being resized is
        // in the picture. Throwing keeps the image out of the upload, and the sheet keeps its icon.
        await assertNoSenseErrorDialog(page, dialogContext);
    });

    return { fileName, fileNameShort };
}

/**
 * Creates a blurred copy of an already-captured sheet image.
 *
 * Loads the image from disk, blurs it, and writes it back under a new name. Throws on failure and
 * leaves the decision about what that means to the caller - see the note on
 * {@link captureSheetImage}.
 *
 * @param {string} fileName - Full path of the already-captured image.
 * @param {string} imgDir - Directory to save images.
 * @param {string} appId - App ID.
 * @param {number} iSheetNum - Sheet number.
 * @param {object} options - Options object.
 * @param {object} logger - Logger instance.
 *
 * @returns {Promise<{ fileNameShortBlurred: string }>} Basename of the blurred file.
 *
 * @throws {Error} Whatever Jimp throws when the image cannot be read, blurred or written.
 */
export async function blurSheetImage(fileName, imgDir, appId, iSheetNum, options, logger) {
    const fileNameBlurred = `${imgDir}/qseow/${appId}/thumbnail-${appId}-${iSheetNum}-blurred.png`;
    const fileNameShortBlurred = `thumbnail-${appId}-${iSheetNum}-blurred.png`;

    let blurFactor;

    // Blur factor should be between 1 and 100
    if (options?.blurFactor < 1) {
        blurFactor = 1; // Min blur value
    } else if (options?.blurFactor > 100) {
        blurFactor = 100; // Max blur value
    } else {
        blurFactor = parseInt(options?.blurFactor, 10);
    }

    // Use Jimp instead of Sharp
    const image = await Jimp.read(fileName);
    await image.blur(blurFactor).write(fileNameBlurred);

    logger.verbose(`Created blurred image: ${fileNameBlurred}`);

    return { fileNameShortBlurred };
}
