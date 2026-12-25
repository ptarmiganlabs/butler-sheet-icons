import { setupEnigmaConnection } from './cloud-enigma.js';
import { logger } from '../../globals.js';
import { CloudError } from '../util/errors.js';
import { withEngineSession } from '../util/engine-session.js';
import { logError } from '../util/log-error.js';
import {
    runOverSheets,
    SHEET_SKIPPED,
    sortSheetsByRank,
    saveIfChanged,
    getSheetList,
    logUpdatedSheetSummary,
} from '../util/sheet-list.js';

/**
 * Updates sheet thumbnails in a Qlik Sense Cloud app.
 *
 * @param {Array<object>} uploadedFiles - The images that were uploaded, one object per sheet, as
 * `qscloudUploadToApp` returns them. A sheet is pointed at the image named by `nameInApp`. Whether
 * that is the blurred one is not decided again here: it is the only one that was uploaded.
 * @param {string} appId - The ID of the Qlik Sense Cloud app to process.
 * @param {object} options - Configuration options for updating the app.
 * @param {string} options.tenanturl - URL of the Qlik Sense Cloud tenant.
 * @param {string} options.apikey - API key for authentication.
 * @param {string} options.loglevel - Log level for the operation.
 *
 * @returns {Promise<number>} How many sheets were given a new thumbnail - the number the
 *     run card's verdict reports.
 *
 * @throws {CloudError} When any sheet could not be updated, or when thumbnails were created
 *     but no sheet matched one. Other sheets are still attempted first and the engine
 *     session is always released.
 * @throws {Error} Whatever the engine threw, if the session itself was lost.
 */
export const qscloudUpdateSheetThumbnails = async (uploadedFiles, appId, options) => {
    let sheetRun;

    try {
        logger.verbose(`Starting update of sheet icons for app ${appId}`);

        // Configure Enigma.js
        const configEnigma = setupEnigmaConnection(appId, options);

        await withEngineSession(
            configEnigma,
            {
                logPrefix: 'CLOUD UPDATE SHEETS',
                loglevel: options.loglevel,
                connectionLabel: `Qlik Sense Cloud tenant ${options.tenanturl}`,
            },
            async (global) => {
                const app = await global.openDoc(appId, '', '', '', false);
                logger.verbose(`Opened app ${appId}`);

                // Get list of app sheets
                const sheets = await getSheetList(app);

                if (sheets.length > 0) {
                    // dimObj.qAppObjectList.qItems[] now contains array of app sheets.
                    logger.verbose(`Number of sheets: ${sheets.length}`);

                    // Sort sheets
                    sortSheetsByRank(sheets);

                    sheetRun = await runOverSheets(
                        sheets,
                        {
                            logPrefix: 'CLOUD UPDATE SHEETS',
                            appId,
                            action: 'update',
                            requireAttempt: uploadedFiles.length > 0,
                            ErrorClass: CloudError,
                        },
                        async (sheet, iSheetNum) => {
                            const uploadedFile = uploadedFiles.find(
                                (element) => element.sheetPos === iSheetNum
                            );
                            if (!uploadedFile) {
                                // Guarded: this line is inside the counted region, so an unguarded
                                // dereference here would fail the app over a sheet nobody was
                                // going to touch.
                                logger.verbose(
                                    `Skipping update of sheet ${iSheetNum}: Name '${sheet?.qMeta?.title}', ID ${sheet?.qInfo?.qId}, description '${sheet?.qMeta?.description}'`
                                );

                                return SHEET_SKIPPED;
                            } else {
                                // Get properties of current sheet
                                const sheetObj = await app.getObject(sheet.qInfo.qId);
                                const sheetProperties = await sheetObj.getProperties();

                                logger.verbose(
                                    `Using ${uploadedFile.blurSheet ? 'blurred' : 'regular'} thumbnail for sheet ${iSheetNum}: '${sheet.qMeta.title}', ID ${sheet.qInfo.qId}, description '${sheet.qMeta.description}', approved '${sheet.qMeta.approved}', published '${sheet.qMeta.published}'`
                                );

                                sheetProperties.thumbnail.qStaticContentUrlDef.qUrl = `/api/v1/apps/${appId}/media/files/thumbnails/${uploadedFile.nameInApp}`;

                                // Set & save new sheet thumbnail
                                const res = await sheetObj.setProperties(sheetProperties);
                                logger.debug(
                                    `Set thumbnail result: ${JSON.stringify(res, null, 2)}`
                                );
                            }
                        }
                    );
                }

                // Saved inside the session callback: withEngineSession closes the session once
                // this resolves or throws, so a save that rejects - a published app, or one the
                // service account may not write - still releases the websocket.
                await saveIfChanged(
                    app,
                    { logPrefix: 'CLOUD UPDATE SHEETS', appId },
                    sheetRun?.changed ?? 0
                );
            }
        );
        logger.verbose(
            `Closed session after updating sheet thumbnail images in QS Cloud app ${appId} on tenant ${options.tenanturl}`
        );
    } catch (err) {
        logError('CLOUD UPDATE SHEETS', err);

        throw new CloudError(`Failed to update sheet thumbnails in app ${appId}`, { cause: err });
    }

    // Summary BEFORE the assert: when one sheet failed, the others' writes
    // were already persisted by saveIfChanged, and the operator must learn
    // about them whether the app is counted partly done or failed (issue #1096).
    const changed = logUpdatedSheetSummary(sheetRun);

    try {
        sheetRun?.assertAllProcessed();
    } catch (err) {
        // The count rides out on the error for the same reason the summary is
        // logged before the assert: these sheets were repointed and saved, and
        // throwing loses the return value that would otherwise have told the
        // report so (issue #1107).
        //
        // It matters most on the interrupt path. Each sheet is written as the
        // loop reaches it, so a signal here leaves real, irreversible changes
        // in Sense - and without this the verdict says `0 thumbnails uploaded`
        // for an app whose thumbnails are live, which is the one thing the
        // run report must never get wrong.
        err.sheetsUpdated = changed;
        throw err;
    }

    return changed;
};
