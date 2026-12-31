import path from 'path';

import { setupEnigmaConnection } from './cloud-enigma.js';
import { logger } from '../../globals.js';
import { qscloudUploadToApp } from './cloud-upload.js';
import { qscloudUpdateSheetThumbnails } from './cloud-updatesheets.js';
import {
    deleteReplacedReadableThumbnails,
    deleteUnusedCloudThumbnails,
} from './cloud-delete-thumbnails.js';
import { readCloudAppContext } from './cloud-app-context.js';
import { takeSheetScreenshot } from './sheet-screenshot.js';
import { CloudError } from '../util/errors.js';
import { launchBrowserForApp, closeBrowserQuietly } from '../browser/browser-launch.js';
import {
    runOverSheets,
    SHEET_SKIPPED,
    sortSheetsByRank,
    getSheetList,
    readSheetThumbnailUrl,
    SHEET_LIST_FIELDS_WITH_SHOW_CONDITION,
} from '../util/sheet-list.js';
import { withEngineSession } from '../util/engine-session.js';
import { readSectionAccess } from '../util/section-access.js';
import { assertNoSenseErrorDialog } from '../util/sense-error-dialog.js';
import { createAppImageDir } from '../util/image-dir.js';
import { activeLiveView } from '../util/run-live.js';
import { determineSheetExcludeStatus } from './determine-sheet-exclude-status.js';
import { determineSheetBlurStatus } from './determine-sheet-blur-status.js';
import {
    addAppToReport,
    recordPlannedSheet,
    recordAppOutcome,
    recordUnmatchedSheetSelectors,
} from '../util/run-report.js';
import { appProgressLine, sheetProgressLine } from '../util/run-report-render.js';
import { logAppFailure, describeWithCauses } from '../util/log-error.js';
import { openCloudAppOverviewPage, captureCloudOverviewAfter } from './cloud-app-session.js';
import { parseTrueFalseOption } from '../util/true-false-option.js';
import { extensions } from '#extensions';
import { runImageTransform } from '../extensions/apply.js';

/**
 * Process a single Qlik Sense Cloud app.
 *
 * @param {string} appId - App ID of the app to process.
 * @param {import('./cloud-test-connection.js').QlikSaasInstance} saasInstance - QlikSaas object.
 * @param {object} options - Options object.
 * @param {object} [report] - Run report from `createRunReport`; per-sheet
 *     decisions and outcome counts are recorded onto it as they happen. The
 *     progress lines and the run verdict render from these records.
 *
 * @returns {Promise<void>} Resolves when thumbnail generation, upload, and property updates for the app have completed (or thrown, which is logged by the caller).
 */
export const processCloudApp = async (appId, saasInstance, options, report = null) => {
    // Get page timeout from options
    let pageTimeout = 90000; // 90 seconds
    if (options.browserPageTimeout && options.browserPageTimeout > 0) {
        pageTimeout = options.browserPageTimeout * 1000; // Convert to milliseconds
    }

    let sheetRun;
    let appEntry = null;

    // Create image directory on disk for this app. The directory comes back because the image
    // transform hook below is handed absolute paths into it, derived here rather than re-spelled.
    const appImageDir = createAppImageDir({
        imagedir: options.imagedir,
        platform: 'cloud',
        appId,
        logPrefix: 'CREATE THUMBNAILS 1',
        ErrorClass: CloudError,
    });
    try {
        // Shared with the dry-run planner so the two modes cannot drift apart.
        const { appMetadata, appIsPublished } = await readCloudAppContext(appId, saasInstance);

        // Configure Enigma.js
        const configEnigma = setupEnigmaConnection(appId, options);
        const imgDir = options.imagedir;
        const createdFiles = [];

        await withEngineSession(
            configEnigma,
            {
                logPrefix: 'CLOUD PROCESS APP',
                loglevel: options.loglevel,
                connectionLabel: `Qlik Sense Cloud tenant ${options.tenanturl}`,
                // These two logged the session line at info, and the default level is
                // info - demoting it would drop a line operators see on every run.
                sessionLogLevel: 'info',
            },
            async (global, engineVersion) => {
                const app = await global.openDoc(appId, '', '', '', false);
                logger.verbose(`Opened app ${appId}`);
                logger.verbose(`App name: "${appMetadata.attributes.name}"`);
                logger.verbose(`App is published: ${appIsPublished}`);

                // Get list of app sheets
                const sheets = await getSheetList(app, SHEET_LIST_FIELDS_WITH_SHOW_CONDITION);
                const sectionAccess = await readSectionAccess(app, engineVersion);

                // One line where four used to be: the name, count and publish
                // state under the `app i/n` line the app loop printed. The
                // individual facts moved to verbose above.
                logger.info(
                    appProgressLine({
                        name: appMetadata.attributes.name,
                        sheetCount: sheets.length,
                        published: appIsPublished,
                        sectionAccess,
                    })
                );

                if (report) {
                    appEntry = addAppToReport(report, {
                        id: appId,
                        name: appMetadata.attributes.name,
                        sheetCount: sheets.length,
                        sectionAccess,
                    });
                    recordUnmatchedSheetSelectors(appEntry, sheets, options);
                }

                if (sheets.length > 0) {
                    const browser = await launchBrowserForApp(options, {
                        appId,
                        logPrefix: 'CLOUD APP',
                        appLabel: 'Qlik Sense Cloud app',
                        ErrorClass: CloudError,
                    });

                    try {
                        // The live `signed in` row (issue #1075) is bound to
                        // the real login below - mirrors the QSEoW twin.
                        activeLiveView()?.beginStep('signed in');
                        activeLiveView()?.appPhase('signin');

                        // The same helper opens the after-capture session further down, so
                        // the two logins cannot drift apart. `loginpage` is this session's
                        // screenshot stem; the after-capture uses `loginpage-after` so it
                        // cannot overwrite the evidence from this one.
                        const { page, appUrl, loginSkipped } = await openCloudAppOverviewPage(
                            browser,
                            options,
                            appId,
                            { imgDir, pageTimeout, loginPagePrefix: 'loginpage' }
                        );

                        // Only now is the session real: the login click has
                        // navigated and the page has settled.
                        activeLiveView()?.stepDone(
                            'signed in',
                            loginSkipped ? 'skipped (--skip-login)' : (options.logonuserid ?? '')
                        );
                        if (loginSkipped) {
                            logger.info('Skipping login as --skip-login is set to true');
                        }
                        activeLiveView()?.appPhase('sheets');
                        // Take screenshot of app overview page
                        await page.screenshot({
                            path: `${imgDir}/cloud/${appId}/overview-before.png`,
                        });

                        // An app Qlik Sense will not open shows its error here already, so the app
                        // fails now, with the reason, rather than once per sheet (issue #1165). After
                        // the screenshot, so that shows the dialog too.
                        await assertNoSenseErrorDialog(page, {
                            insteadOf: 'the app',
                            ErrorClass: CloudError,
                            logger,
                        });

                        // Sort sheets
                        sortSheetsByRank(sheets);

                        // Loop over all sheets in app
                        sheetRun = await runOverSheets(
                            sheets,
                            {
                                logPrefix: 'CLOUD APP',
                                appId,
                                action: 'create a thumbnail for',
                                ErrorClass: CloudError,
                            },
                            async (sheet, iSheetNum) => {
                                // Should this sheet be processed, or is it on exclude list?
                                // Options are
                                // --exclude-sheet-number <number...>
                                // --exclude-sheet-title <title...>
                                // --exclude-sheet-status <status...>
                                const { excludeSheet, excludeReason, sheetIsHidden } =
                                    await determineSheetExcludeStatus(
                                        app,
                                        sheet,
                                        options,
                                        appIsPublished,
                                        iSheetNum,
                                        logger
                                    );

                                // Decided here, once, for the whole run: the
                                // progress line and the report say `blurred`,
                                // the blurred image is the one that is
                                // uploaded, and it is the one the sheet is
                                // pointed at.
                                const { blurSheet, blurReason } = excludeSheet
                                    ? { blurSheet: false, blurReason: null }
                                    : determineSheetBlurStatus(
                                          sheet,
                                          options,
                                          appIsPublished,
                                          iSheetNum,
                                          logger
                                      );

                                // The ~230-column line with the sheet id, description,
                                // approved/published/hidden fields lives at verbose now;
                                // the info line is the countable one-liner.
                                logger.verbose(
                                    `${excludeSheet === true ? 'Excluded' : 'Processing'} sheet ${iSheetNum}: '${sheet?.qMeta?.title}', ID ${sheet?.qInfo?.qId}, description '${sheet?.qMeta?.description}', approved '${sheet?.qMeta?.approved === true}', published '${sheet?.qMeta?.published === true}', hidden '${sheetIsHidden}'`
                                );

                                if (excludeSheet === true) {
                                    if (appEntry) {
                                        recordPlannedSheet(appEntry, {
                                            n: iSheetNum,
                                            id: sheet?.qInfo?.qId,
                                            title: sheet?.qMeta?.title,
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
                                            title: sheet?.qMeta?.title,
                                            reason: excludeReason,
                                        })
                                    );

                                    return SHEET_SKIPPED;
                                }

                                // A blurred sheet can be showing a readable image now. That one
                                // goes when the sheet has its new thumbnail.
                                const previousThumbnailUrl = blurSheet
                                    ? await readSheetThumbnailUrl(app, sheet)
                                    : '';

                                const createdFile = await takeSheetScreenshot(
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

                                // The extension point's image transform, if the build has one
                                // (issue #1158). Here and not before the upload, because by then
                                // the browser is closed; and before the push below, so a transform
                                // that throws fails this sheet the way a capture failure does -
                                // reported and counted by runOverSheets, never entered into
                                // createdFiles, icon kept. In place: the names are what the upload
                                // and update steps rely on. The paths are the directory
                                // createAppImageDir made plus the names the capture returned - the
                                // one derivation, not a second spelling of the layout.
                                await runImageTransform(
                                    extensions,
                                    {
                                        image: path.resolve(appImageDir, createdFile.fileNameShort),
                                        blurredImage: path.resolve(
                                            appImageDir,
                                            createdFile.fileNameShortBlurred
                                        ),
                                    },
                                    {
                                        platform: 'cloud',
                                        appId,
                                        sheetPos: iSheetNum,
                                        sheet,
                                        blurSheet,
                                        browser,
                                        options,
                                        logger,
                                    }
                                );

                                // Only reached when the screenshot, any blur of it, and any
                                // transform of both succeeded. A sheet whose thumbnail could not be
                                // produced is left out of createdFiles entirely, so nothing later
                                // repoints it at an image that does not exist - it keeps the icon
                                // it already had.
                                createdFiles.push({
                                    ...createdFile,
                                    blurSheet,
                                    previousThumbnailUrl,
                                });

                                // Recorded and logged only now, for the same
                                // reason: `captured` must be a fact, not an
                                // intention.
                                if (appEntry) {
                                    recordPlannedSheet(appEntry, {
                                        n: iSheetNum,
                                        id: sheet?.qInfo?.qId,
                                        title: sheet?.qMeta?.title,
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
                                        title: sheet?.qMeta?.title,
                                        reason: blurReason,
                                    })
                                );

                                return undefined;
                            }
                        );
                    } finally {
                        await closeBrowserQuietly(browser, 'CLOUD APP');
                    }
                }
            }
        );
        logger.verbose(
            `Closed session after generating sheet thumbnail images for all sheets in QS Cloud app ${appId} on tenant ${options.tenanturl}`
        );

        // Symmetry with the QSEoW twin, which abandons the app from inside its
        // bare sheet loop (issue #1107). Only for the interrupt: a genuine
        // partial failure still falls through to the upload and update below,
        // deliberately, so the sheets that did work are applied - that is what
        // the `assertAllProcessed()` at the very end of this function is for.
        //
        // An interrupt is different in both directions. The steps below are two
        // more round trips to the tenant during a shutdown that has to finish
        // inside `docker stop`'s ten seconds; and applying a partial set of
        // thumbnails would make the report's account of an abandoned app -
        // left exactly as it was - untrue on this platform and true on the
        // other.
        if (sheetRun?.interrupted) {
            sheetRun.assertAllProcessed();
        }

        // Up to this point the app has only been looked at, so a run that failed or was stopped
        // has changed nothing in it. From here on, an image that a sheet shows is neither deleted
        // nor replaced: the new ones are added next to them, and then the sheets are switched over.
        // Whatever goes wrong on the way, every sheet has a thumbnail (issue #1217).
        const namesInApp = await deleteUnusedCloudThumbnails(
            createdFiles,
            appId,
            saasInstance,
            options,
            logger
        );

        // Upload to QS Cloud app
        const uploadedFiles = await qscloudUploadToApp(createdFiles, appId, options, namesInApp);

        /**
         * Records what the run did with the app.
         *
         * @param {number} updated - How many sheets have been given a new thumbnail.
         *
         * @returns {void}
         */
        const recordOutcome = (updated) =>
            recordAppOutcome(appEntry, {
                sheetsUpdated: updated,
                imagesDir: `${imgDir}/cloud/${appId}`,
                imageFileNames: createdFiles.flatMap((file) =>
                    [file.fileNameShort, file.fileNameShortBlurred].filter(Boolean)
                ),
            });

        /**
         * Takes away the readable images of the sheets that are blurred now.
         *
         * @returns {Promise<void>}
         */
        const deleteReadableImages = () =>
            deleteReplacedReadableThumbnails(
                createdFiles,
                namesInApp,
                appId,
                saasInstance,
                options,
                logger
            );

        // Update sheets in app
        let sheetsUpdated;
        // Wrapped so the interrupt path still records what landed (issue
        // #1107). The update writes and saves each sheet as it goes, so a
        // signal part-way through leaves real thumbnails in Sense; the throw
        // that follows would otherwise skip `recordAppOutcome` below and the
        // verdict would report zero for work that was done.
        try {
            sheetsUpdated = await qscloudUpdateSheetThumbnails(uploadedFiles, appId, options);
        } catch (err) {
            const updated = err?.sheetsUpdated ?? 0;
            recordOutcome(updated);
            // The app was saved with these sheets, so their old images can go. If it was not
            // saved, none were, and every sheet still shows the image it had.
            if (updated > 0) {
                await deleteReadableImages();
            }
            throw err;
        }

        await deleteReadableImages();

        // The sheets now point at their new thumbnails, which is the first moment an
        // overview screenshot can show the result rather than the starting state. The
        // main session closed long before this point - uploading and assigning both
        // happen after the browser is gone - so showing the result costs a second
        // sign-in. Opt out with --capture-overview-after false when running over many
        // apps, where that login is paid once per app.
        //
        // Never allowed to fail the run: the thumbnails are already created, uploaded and
        // assigned by now. Losing the evidence screenshot is worth a warning, not the
        // failure of work that has already succeeded.
        if (parseTrueFalseOption(options.captureOverviewAfter) && createdFiles.length > 0) {
            try {
                logger.info(
                    `CLOUD APP: Signing in again to capture the app overview after thumbnails were applied`
                );
                const afterImagePath = await captureCloudOverviewAfter(options, appId, {
                    imgDir,
                    pageTimeout,
                });
                logger.verbose(`CLOUD APP: Wrote after-overview screenshot ${afterImagePath}`);
            } catch (err) {
                logger.warn(
                    `CLOUD APP: Could not capture the app overview after the update. The thumbnails themselves were applied successfully. ${describeWithCauses(err)}`
                );
            }
        }

        recordOutcome(sheetsUpdated);

        // The run card's verdict now closes the run; this line stays for
        // anyone debugging at verbose.
        logger.verbose(`Done processing app ${appId}`);
    } catch (err) {
        // Not logged when the shutdown itself caused it: an interrupted app
        // is abandoned, not failed, and the app loop says so at info. The
        // rule is shared by all four processors (issue #1210).
        logAppFailure('CLOUD APP', err);
        // Rethrow so the app loop can count this app as failed. Logging and returning
        // normally made a run in which every app failed look exactly like a clean run.
        throw err;
    }

    // Asserted last, and outside the try, so the sheets that did work are still uploaded
    // and applied. A sheet whose thumbnail could not be produced simply keeps the icon it
    // had; the app is reported partly done, or failed if nothing landed (issue #1096).
    sheetRun?.assertAllProcessed();
};
