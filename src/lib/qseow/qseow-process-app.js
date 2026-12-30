import path from 'path';

import { setupEnigmaConnection } from './qseow-enigma.js';
import { logger } from '../../globals.js';
import { qseowUploadToContentLibrary } from './qseow-upload.js';
import { qseowUpdateSheetThumbnails } from './qseow-updatesheets.js';
import { determineSheetExcludeStatus } from './determine-sheet-exclude-status.js';
import { determineSheetBlurStatus } from './determine-sheet-blur-status.js';
import { readQseowAppContext } from './qseow-tagged-sheets.js';
import { QseowError } from '../util/errors.js';
import {
    sortSheetsByRank,
    getSheetList,
    readSheetThumbnailUrl,
    runOverSheets,
    SHEET_SKIPPED,
    SHEET_LIST_FIELDS_WITH_SHOW_CONDITION,
} from '../util/sheet-list.js';
import { markSheetFailure } from '../util/run-outcome.js';
import { withEngineSession } from '../util/engine-session.js';
import { readSectionAccess } from '../util/section-access.js';
import { assertNoSenseErrorDialog } from '../util/sense-error-dialog.js';
import { createAppImageDir } from '../util/image-dir.js';
import { activeLiveView } from '../util/run-live.js';
import {
    addAppToReport,
    recordPlannedSheet,
    recordAppOutcome,
    recordUnmatchedSheetSelectors,
} from '../util/run-report.js';
import { appProgressLine, sheetProgressLine } from '../util/run-report-render.js';
import { captureSheetImage, blurSheetImage } from './sheet-screenshot.js';
import { getQseowHubSelectors } from './qseow-selectors.js';
import { logError, logAppFailure, describeWithCauses } from '../util/log-error.js';
import { captureQseowOverviewAfter, qseowPageTimeout } from './qseow-app-session.js';
import { parseTrueFalseOption } from '../util/true-false-option.js';
import { extensions } from '#extensions';
import { runImageTransform } from '../extensions/apply.js';

/**
 * Processes a Qlik Sense Enterprise on Windows (QSEoW) application to generate
 * and manage thumbnails for app sheets. It handles navigating through app sheets,
 * capturing screenshots, and managing session interactions with the Qlik engine.
 * The browser and its sign-in come from the run's session, which outlives the app.
 *
 * @param {string} appId - The ID of the QSEoW application to process.
 * @param {object} options - Configuration options for processing the application.
 * @param {string} options.senseVersion - The version of Qlik Sense being used.
 * @param {string} options.imagedir - Directory path for storing image thumbnails.
 * @param {string} options.host - Host address of the Qlik server.
 * @param {string} options.logonuserdir - User directory for login.
 * @param {string} options.logonuserid - User ID for login.
 * @param {string} options.logonpwd - Password for login.
 * @param {string|string[]} options.excludeSheetTag - Tags for sheets to exclude from processing.
 * @param {string|string[]} options.blurSheetTag - Tags for sheets whose thumbnail should be blurred.
 * @param {Array<string>} options.excludeSheetNumber - Sheet numbers to exclude.
 * @param {Array<string>} options.excludeSheetTitle - Sheet titles to exclude.
 * @param {Array<string>} options.excludeSheetStatus - Sheet statuses to exclude.
 * @param {string} options.includesheetpart - Part of the sheet to include in screenshots.
 * @param {number} options.pagewait - Time to wait between page interactions.
 * @param {boolean|string} options.secure - Whether to use secure connections.
 * @param {string} options.prefix - URL prefix for accessing Qlik services.
 * @param {boolean|string} options.headless - Whether to run the browser in headless mode.
 * @param {number} options.blurFactor - Factor by which to blur images.
 * @param {object} [report] - Run report from `createRunReport`; per-sheet
 *     decisions and outcome counts are recorded onto it as they happen. The
 *     progress lines and the run verdict render from these records.
 * @param {object} runSession - The run's session, from `createQseowRunSession`. The
 *     caller made it and ends it: one sign-in serves every app (issue #1312).
 *
 * @returns {Promise<void>} Resolves when thumbnail generation, upload, and sheet-property updates for the app are complete.
 */
export const qseowProcessApp = async (appId, options, report, runSession) => {
    const pageTimeout = qseowPageTimeout(options);

    // The version-specific selectors are only needed at the end of the run, if the session cannot be
    // ended through the API. Checked here all the same, before anything is opened.
    if (!getQseowHubSelectors(options.senseVersion)) {
        logger.error(
            `CREATE QSEoW THUMBNAILS: Invalid Sense version specified as parameter when starting Butler Sheet Icons: "${options.senseVersion}"`
        );
        throw new QseowError(`Invalid QSEoW Sense version specified: ${options.senseVersion}`);
    }

    // Create image directory for this app
    let blurFailures = 0;
    let sheetRun;

    // The directory comes back because the image transform hook in the sheet loop is handed
    // absolute paths into it, derived here rather than re-spelled.
    const appImageDir = createAppImageDir({
        imagedir: options.imagedir,
        platform: 'qseow',
        appId,
        logPrefix: 'QSEOW CREATE THUMBNAILS 1',
        ErrorClass: QseowError,
    });

    try {
        // Every QRS read shared with the dry-run planner lives in
        // readQseowAppContext, so the two modes cannot drift apart.
        const { appMetadata, tagSheetAppMetadata, blurTagSheetAppMetadata, mapRepoEngineSheetId } =
            await readQseowAppContext(appId, options);

        // Configure Enigma.js
        const configEnigma = setupEnigmaConnection(appId, options);
        const imgDir = options.imagedir;
        const createdFiles = [];
        let appEntry = null;

        await withEngineSession(
            configEnigma,
            {
                logPrefix: 'QSEOW PROCESS APP',
                loglevel: options.loglevel,
                connectionLabel: `server ${options.host}`,
                // These two logged the session line at info, and the default level is
                // info - demoting it would drop a line operators see on every run.
                sessionLogLevel: 'info',
            },
            async (global, engineVersion) => {
                const app = await global.openDoc(appId, '', '', '', false);
                logger.verbose(`Opened app ${appId}`);
                logger.verbose(`App name: "${appMetadata[0].name}"`);
                logger.verbose(`App is published: ${appMetadata[0].published}`);

                // Get list of app sheets
                const sheets = await getSheetList(app, SHEET_LIST_FIELDS_WITH_SHOW_CONDITION);
                const sectionAccess = await readSectionAccess(app, engineVersion);

                // One line where four used to be: the name, count and publish
                // state under the `app i/n` line the app loop printed. The
                // individual facts moved to verbose above.
                logger.info(
                    appProgressLine({
                        name: appMetadata[0].name,
                        sheetCount: sheets.length,
                        published: appMetadata[0].published,
                        sectionAccess,
                    })
                );

                if (report) {
                    appEntry = addAppToReport(report, {
                        id: appId,
                        name: appMetadata[0].name,
                        sheetCount: sheets.length,
                        sectionAccess,
                    });
                    recordUnmatchedSheetSelectors(appEntry, sheets, options);
                }

                if (sheets.length > 0) {
                    // Signs in for the first app and opens the others with the same session. The
                    // overview picture further down is opened the same way, with
                    // `loginpage-after` for its screenshot stem, so a sign-in made there cannot
                    // overwrite the evidence from one made here.
                    const opened = await runSession.openApp(appId, {
                        imgDir,
                        loginPagePrefix: 'loginpage',
                    });

                    try {
                        const { browser, page, appUrl } = opened;

                        activeLiveView()?.appPhase('sheets');

                        // Take screenshot of app overview page
                        await page.screenshot({
                            path: `${imgDir}/qseow/${appId}/overview-before.png`,
                        });

                        // An app Qlik Sense will not open shows its error here already, so the app
                        // fails now, with the reason, rather than once per sheet (issue #1165). After
                        // the screenshot, so that shows the dialog too.
                        await assertNoSenseErrorDialog(page, {
                            insteadOf: 'the app',
                            ErrorClass: QseowError,
                            logger,
                        });

                        // Sort sheets
                        sortSheetsByRank(sheets);

                        // Loop over all sheets in app, processing each one unless excluded.
                        // runOverSheets carries the interrupt check, the per-sheet error
                        // isolation and the session-failure detection that this loop used to
                        // hand-mirror - see #1091 step 1.
                        sheetRun = await runOverSheets(
                            sheets,
                            {
                                logPrefix: 'QSEOW APP',
                                appId,
                                action: 'create a thumbnail for',
                                ErrorClass: QseowError,
                            },
                            async (sheet, iSheetNum) => {
                                // Get repository db sheet id from mapRepoEngineSheetId, using sheet.qInfo.qId as key
                                const repoDbSheetId = mapRepoEngineSheetId.get(sheet.qInfo.qId);
                                const engineSheetId = sheet.qInfo.qId;

                                // Should this sheet be processed, or is it on exclude list?
                                // Options are
                                // --exclude-sheet-tag <value>
                                // --exclude-sheet-number <number...>
                                // --exclude-sheet-title <title...>
                                // --exclude-sheet-status <status...>

                                const { excludeSheet, excludeReason, sheetIsHidden } =
                                    await determineSheetExcludeStatus(
                                        app,
                                        sheet,
                                        options,
                                        tagSheetAppMetadata,
                                        iSheetNum,
                                        repoDbSheetId,
                                        engineSheetId,
                                        logger
                                    );

                                // Decided here, once, for the whole run: the
                                // progress line and the report say `blurred`, the
                                // blurred image is the one that is uploaded, and it is
                                // the one the sheet is pointed at. The blur-tag
                                // metadata is passed, never the exclude-tag metadata:
                                // they are queried on different options, and handing
                                // the exclude set to the blur rule would blur sheets
                                // carrying the *exclude* tag. See issue #840.
                                const { blurSheet, blurReason } = excludeSheet
                                    ? { blurSheet: false, blurReason: null }
                                    : determineSheetBlurStatus(
                                          sheet,
                                          options,
                                          blurTagSheetAppMetadata,
                                          iSheetNum,
                                          logger
                                      );

                                // The ~230-column line with the sheet ids, description,
                                // approved/published/hidden fields lives at verbose now;
                                // the info line is the countable one-liner.
                                logger.verbose(
                                    `${excludeSheet === true ? 'Excluded' : 'Processing'} sheet ${iSheetNum}: '${sheet.qMeta.title}', sheet id '${repoDbSheetId}', engine sheet id '${engineSheetId}', description '${sheet.qMeta.description}', approved '${sheet.qMeta.approved}', published '${sheet.qMeta.published}', hidden '${sheetIsHidden}'`
                                );

                                if (excludeSheet === true) {
                                    // Recorded and logged immediately - the exclusion
                                    // is already a fact.
                                    if (appEntry) {
                                        recordPlannedSheet(appEntry, {
                                            n: iSheetNum,
                                            id: engineSheetId,
                                            title: sheet.qMeta.title,
                                            excludeSheet,
                                            excludeReason,
                                            blurSheet,
                                            blurReason,
                                        });
                                    }
                                    logger.info(
                                        sheetProgressLine({
                                            n: iSheetNum,
                                            total: sheets.length,
                                            label: 'excluded',
                                            title: sheet.qMeta.title,
                                            reason: excludeReason,
                                        })
                                    );

                                    return SHEET_SKIPPED;
                                } else {
                                    // Behind the thumbnail a blurred sheet shows now, there can be
                                    // a readable image in the content library. The upload step
                                    // replaces it.
                                    const previousThumbnailUrl = blurSheet
                                        ? await readSheetThumbnailUrl(app, sheet)
                                        : '';

                                    const { fileName, fileNameShort } = await captureSheetImage(
                                        page,
                                        appUrl,
                                        imgDir,
                                        appId,
                                        sheet,
                                        iSheetNum,
                                        options,
                                        logger,
                                        pageTimeout
                                    );

                                    // Blurred before anything is recorded, so a blur failure has
                                    // nothing to take back. Recording a sheet whose `-blurred.png`
                                    // was never created would have it repointed at a file that does
                                    // not exist, a broken icon. And --blur-sheet-* is a redaction
                                    // control, so falling back to the plain screenshot is not an
                                    // option either: it would publish the unredacted image the
                                    // operator asked to hide. A sheet whose blur failed is therefore
                                    // not recorded at all: updatesheets skips it and it keeps the
                                    // icon it already had. Counted on its own, apart from
                                    // runOverSheets' capture failures, so the app's verdict can say
                                    // which it was; the run goes on either way.
                                    let fileNameShortBlurred;
                                    try {
                                        ({ fileNameShortBlurred } = await blurSheetImage(
                                            fileName,
                                            imgDir,
                                            appId,
                                            iSheetNum,
                                            options,
                                            logger
                                        ));
                                    } catch (err) {
                                        logError(
                                            'QSEOW CREATE BLURRED IMAGE: Failed to create blurred image',
                                            err
                                        );

                                        blurFailures += 1;
                                        logger.error(
                                            `QSEOW APP: Sheet ${iSheetNum} in app ${appId} was left unchanged because its blurred thumbnail could not be created`
                                        );

                                        return undefined;
                                    }

                                    // The extension point's image transform, if the build has one
                                    // (issue #1158). Here and not before the upload, because by
                                    // then the browser is closed; and
                                    // before the pushes below, so a transform that throws fails
                                    // this sheet the way a capture failure does - reported and
                                    // counted by runOverSheets, never recorded, icon kept. In
                                    // place: the later steps rely on the names. The paths are
                                    // the directory createAppImageDir made plus the names the
                                    // capture and blur returned - the same derivation as Cloud's.
                                    await runImageTransform(
                                        extensions,
                                        {
                                            image: path.resolve(appImageDir, fileNameShort),
                                            blurredImage: path.resolve(
                                                appImageDir,
                                                fileNameShortBlurred
                                            ),
                                        },
                                        {
                                            platform: 'qseow',
                                            appId,
                                            sheetPos: iSheetNum,
                                            sheet,
                                            blurSheet,
                                            browser,
                                            options,
                                            logger,
                                        }
                                    );

                                    // Recorded and logged only now: both files exist and any
                                    // transform of them succeeded, so `captured` (or `blurred`) is
                                    // a fact rather than an intention. A sheet whose capture, blur
                                    // or transform failed leaves no row - the error lines tell that
                                    // story.
                                    createdFiles.push({
                                        sheetPos: iSheetNum,
                                        blurSheet,
                                        fileNameShort,
                                        fileNameShortBlurred,
                                        previousThumbnailUrl,
                                    });

                                    if (appEntry) {
                                        recordPlannedSheet(appEntry, {
                                            n: iSheetNum,
                                            id: engineSheetId,
                                            title: sheet.qMeta.title,
                                            excludeSheet,
                                            excludeReason,
                                            blurSheet,
                                            blurReason,
                                        });
                                    }
                                    logger.info(
                                        sheetProgressLine({
                                            n: iSheetNum,
                                            total: sheets.length,
                                            label: blurSheet ? 'blurred' : 'captured',
                                            title: sheet.qMeta.title,
                                            reason: blurReason,
                                        })
                                    );
                                }
                                return undefined;
                            }
                        );

                        logger.verbose(`QSEoW APP: Done creating thumbnails`);
                    } finally {
                        // The browser only. The session stays for the next app, and the run ends
                        // it when the last one is done (issue #1312).
                        await runSession.closeApp(opened);
                    }
                }
            }
        );
        logger.verbose(
            `Closed session after generating sheet thumbnail images for all sheets in QSEoW app ${appId} on host ${options.host}`
        );

        // Only for the interrupt, mirroring the Cloud twin: a genuine partial failure falls
        // through to the upload and update below so the sheets that did work are applied.
        // The assertAllProcessed() at the very end of this function is what still reports
        // the failed sheets: the app is then partly done, or failed if nothing landed (#1096).
        if (sheetRun?.interrupted) {
            sheetRun.assertAllProcessed();
        }

        // Upload to QSEoW content library
        await qseowUploadToContentLibrary(createdFiles, appId, options);

        const imageFileNames = createdFiles.flatMap((file) => [
            file.fileNameShort,
            file.fileNameShortBlurred,
        ]);

        // Update sheets in app.
        let sheetsUpdated;
        // Wrapped so the interrupt path still records what landed (issue
        // #1107). The update writes and saves each sheet as it goes, so a
        // signal part-way through leaves real thumbnails in Sense; the throw
        // that follows would otherwise skip `recordAppOutcome` below and the
        // verdict would report zero for work that was done.
        try {
            sheetsUpdated = await qseowUpdateSheetThumbnails(createdFiles, appId, options);
        } catch (err) {
            recordAppOutcome(appEntry, {
                sheetsUpdated: err?.sheetsUpdated ?? 0,
                imagesDir: `${imgDir}/qseow/${appId}`,
                imageFileNames,
            });
            throw err;
        }

        // The sheets now point at their new thumbnails, which is the first moment an
        // overview screenshot can show the result rather than the starting state. The
        // browser closed long before this point - uploading and assigning both happen
        // after it is gone - so showing the result means opening the app once more, with
        // the session the run already has. Opt out with --capture-overview-after false
        // when running over many apps, where that time is spent once per app.
        //
        // Never allowed to fail the run: the thumbnails are already created, uploaded and
        // assigned by now. Losing the evidence screenshot is worth a warning, not the
        // failure of work that has already succeeded.
        if (parseTrueFalseOption(options.captureOverviewAfter) && createdFiles.length > 0) {
            try {
                logger.info(
                    `QSEOW APP: Opening the app again to capture its overview after thumbnails were applied`
                );
                const afterImagePath = await captureQseowOverviewAfter(appId, {
                    imgDir,
                    runSession,
                });
                logger.verbose(`QSEOW APP: Wrote after-overview screenshot ${afterImagePath}`);
            } catch (err) {
                logger.warn(
                    `QSEOW APP: Could not capture the app overview after the update. The thumbnails themselves were applied successfully. ${describeWithCauses(err)}`
                );
            }
        }

        recordAppOutcome(appEntry, {
            sheetsUpdated,
            imagesDir: `${imgDir}/qseow/${appId}`,
            imageFileNames,
        });

        // The run card's verdict now closes the run; this line stays for
        // anyone debugging at verbose.
        logger.verbose(`Done processing app ${appId}`);
    } catch (err) {
        // Not logged when the shutdown itself caused it: an interrupted app
        // is abandoned, not failed, and the app loop says so at info. The
        // rule is shared by all four processors (issue #1210).
        logAppFailure('QSEOW: qseowProcessApp', err);
        // Rethrow so the app loop can count this app as failed. Logging and returning
        // normally made a run in which every app failed look exactly like a clean run.
        throw err;
    }

    // Asserted last, and outside the try, so the sheets that did work are still uploaded
    // and applied.
    // Capture failures are asserted before blur failures: a sheet that never produced an
    // image is the more fundamental failure, and its message names the sheet count.
    sheetRun?.assertAllProcessed();

    // Marked like a sheet that failed to capture (issue #1096): each of these sheets was left
    // unchanged, and the others still got their thumbnails. On Cloud a failed blur already fails
    // its sheet in the capture loop, so there is nothing to mark there.
    if (blurFailures > 0) {
        throw markSheetFailure(
            new QseowError(
                `Failed to create a blurred thumbnail for ${blurFailures} sheet(s) in app ${appId}`
            ),
            blurFailures
        );
    }
};
