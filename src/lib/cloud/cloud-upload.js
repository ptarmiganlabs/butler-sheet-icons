import fs from 'fs';
import path from 'path';

import { logger, setLoggingLevel } from '../../globals.js';
import { CloudError } from '../util/errors.js';
import QlikSaas from './cloud-repo.js';
import { isAbortArtifact } from '../util/abort-artifact.js';
import { interruptAbortSignal, isInterrupted } from '../util/interrupt.js';
import { logError } from '../util/log-error.js';

/**
 * Picks the name an image gets in the app: its own if that is free, otherwise the first one that is
 * with a number added, such as `thumbnail-3-2.png`.
 *
 * @param {string} fileName - Short name of the file on disk.
 * @param {Set<string>} namesInApp - Names of the images that are in the app already.
 *
 * @returns {string} The name.
 */
const freeName = (fileName, namesInApp) => {
    const { name, ext } = path.parse(fileName);
    let candidate = fileName;
    let number = 2;

    while (namesInApp.has(candidate)) {
        candidate = `${name}-${number}${ext}`;
        number += 1;
    }

    return candidate;
};

/**
 * Uploads the image that one sheet is going to show, and never the other one.
 *
 * The readable image of a blurred sheet stays on this computer. In the app it would be open to
 * everybody who can open the app, and its name is easy to work out.
 *
 * @param {object} file - The sheet's object in `createdFiles`, see `qscloudUploadToApp`.
 * @param {string} imageFolder - Folder on disk that has the images.
 * @param {Function} upload - Uploads the image with the file name it is given, and resolves to the
 *     name the image has in the app.
 *
 * @returns {Promise<object|null>} A copy of the object, with the name the image has in the app as
 *     `nameInApp`. Null if the file is not a thumbnail image, and then nothing was uploaded.
 */
const uploadSheetImage = async (file, imageFolder, upload) => {
    const fileName = file.blurSheet ? file.fileNameShortBlurred : file.fileNameShort;

    // Get complete path for file
    const fileFullPath = path.join(imageFolder, fileName);
    logger.debug(`fileFullPath: ${fileFullPath}`);

    const fileStat = fs.statSync(fileFullPath);
    logger.silly(`fileStat: ${JSON.stringify(fileStat, null, 2)}`);

    if (
        fileStat.isFile() &&
        fileName.substring(0, 10) === 'thumbnail-' &&
        path.extname(fileName) === '.png'
    ) {
        return { ...file, nameInApp: await upload(fileName) };
    }

    if (fileStat.isDirectory()) {
        logger.verbose(`${fileFullPath} is a directory, skipping.`);
    }

    return null;
};

/**
 * Uploads sheet thumbnails to a Qlik Sense Cloud app, one for each sheet.
 *
 * The images that are in the app already stay as they are, because sheets are showing them. Qlik
 * Cloud would not have it any other way: an upload to a name that is taken is refused. So an image
 * whose name is taken gets another one, and the sheets have to be given the names this returns.
 *
 * @param {Array<object>} createdFiles - The new images, one object per sheet with these properties:
 *     - `blurSheet` (boolean): Whether the sheet is to show the blurred image.
 *     - `fileNameShort` (string): Name of the image, without path.
 *     - `fileNameShortBlurred` (string): Name of the blurred image, without path.
 * @param {string} appId - The ID of the Qlik Sense Cloud app to which the files
 *     will be uploaded.
 * @param {object} options - Object containing options for the upload. Must
 *     contain the following properties:
 *     - `loglevel` (string): Log level for the upload operation. One of 'error',
 *         'warn', 'info', 'verbose', 'debug', 'silly'. Default is 'info'.
 *     - `tenanturl` (string): URL of the Qlik Sense Cloud tenant.
 *     - `apikey` (string): API key for authentication.
 *     - `imagedir` (string): Directory path for storing image thumbnails.
 * @param {Set<string>} [namesInApp] - Names of the images that are in the app already.
 *
 * @returns {Promise<Array<object>>} The objects of the sheets whose image was uploaded, with the
 *     name it has in the app as `nameInApp`. Resolves only when every qualifying file was uploaded.
 *
 * @throws {CloudError} When any file failed to upload, or the upload could not be set up
 *     at all, or the run was interrupted. The caller must not go on to point sheets at images
 *     that are not there.
 */
export const qscloudUploadToApp = async (createdFiles, appId, options, namesInApp = new Set()) => {
    const uploadedFiles = [];
    let failedCount = 0;

    try {
        setLoggingLevel(options.loglevel);

        // Get array of all available collections
        const cloudConfig = {
            url: options.tenanturl,
            token: options.apikey,
            // version: X, // optional. default is: 1
        };
        const saasInstance = new QlikSaas(cloudConfig);

        logger.debug(`Qlik Sense Cloud API config: ${JSON.stringify(cloudConfig, null, 2)}`);

        const iconFolderAbsolute = path.resolve(`${options.imagedir}/cloud/${appId}`);

        logger.verbose(
            `Uploading images in folder: ${iconFolderAbsolute} to Qlik Sense Cloud app ${appId}`
        );

        logger.debug(`Files to be uploaded to Qlik Sense Cloud`);
        createdFiles.forEach((file) => logger.debug(JSON.stringify(file)));

        /**
         * Uploads one image.
         *
         * @param {string} fileName - Short name of the file on disk.
         *
         * @returns {Promise<string>} The name the image has in the app.
         */
        const upload = async (fileName) => {
            const fileData = fs.readFileSync(path.join(iconFolderAbsolute, fileName));
            const nameInApp = freeName(fileName, namesInApp);

            const apiUrl = `apps/${appId}/media/files/thumbnails/${nameInApp}`;
            logger.verbose(`Uploading file: ${fileName}, named ${nameInApp} in the app`);
            logger.debug(`Thumbnail image upload URL: ${apiUrl}`);

            const result = await saasInstance.Put({
                path: apiUrl,
                data: fileData,
                contentType: 'application/octet-stream',
            });
            logger.debug(`QS Cloud image upload result=${JSON.stringify(result)}`);

            return nameInApp;
        };

        for (const file of createdFiles) {
            // No sheet has been changed yet, so stopping here leaves the app with the thumbnails
            // it had.
            if (isInterrupted()) {
                break;
            }

            // Each file is isolated so one bad image does not skip the ones after it.
            // Failures are counted rather than ignored - see the throw below the loop.
            try {
                const uploadedFile = await uploadSheetImage(file, iconFolderAbsolute, upload);

                if (uploadedFile) {
                    uploadedFiles.push(uploadedFile);
                }
            } catch (err) {
                // The interrupt cut a wait short (see `cloud-repo-request.js`). Not a failure.
                if (isInterrupted() && isAbortArtifact(err)) {
                    break;
                }

                failedCount += 1;
                logError('CLOUD UPLOAD 1', err);
            }
        }
    } catch (err) {
        logError('CLOUD UPLOAD 2', err);

        // Rethrow: returning normally here told the caller every image was in place, and
        // it went on to point every sheet at files that had never been uploaded.
        throw new CloudError(`Failed to upload sheet thumbnails to Qlik Sense Cloud app ${appId}`, {
            cause: err,
        });
    }

    // Individual failures were logged above but must still fail the app. Sheets that had
    // working icons keep them, rather than being pointed at images that are not there.
    if (failedCount > 0) {
        throw new CloudError(
            `Failed to upload ${failedCount} of ${failedCount + uploadedFiles.length} thumbnail image(s) to Qlik Sense Cloud app ${appId}`
        );
    }

    // After the failures, which are still there when the run is started again. The cause is what
    // makes this count as an app that was stopped, and not one that failed (issue #1210).
    if (isInterrupted()) {
        throw new CloudError(
            `App ${appId} was abandoned when the run was interrupted, before any sheet had been given its new thumbnail`,
            { cause: interruptAbortSignal().reason }
        );
    }

    // The countable line the per-file lines above used to approximate.
    logger.info(
        `  uploaded thumbnails for ${uploadedFiles.length} sheet(s) to the app's media library`
    );

    return uploadedFiles;
};
