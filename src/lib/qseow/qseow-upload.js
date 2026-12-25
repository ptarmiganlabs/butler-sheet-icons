import fs from 'fs';
import path from 'path';
import qrsInteract from 'qrs-interact';

import { logger, setLoggingLevel } from '../../globals.js';
import { QseowError } from '../util/errors.js';
import { setupQseowQrsConnection } from './qseow-qrs.js';
import { logError } from '../util/log-error.js';

/**
 * The name of the readable image that goes with the thumbnail a sheet has shown until now: the
 * thumbnail itself, or the image a blurred one was made from.
 *
 * @param {string} [thumbnailUrl] - Address of the thumbnail.
 * @param {string} appId - The app the sheet is in.
 * @param {string} contentlibrary - The content library the run uploads to.
 *
 * @returns {string|null} The name. Null when BSI did not make the thumbnail for this app, or when
 *     it is in another content library.
 */
const readableNameBehind = (thumbnailUrl, appId, contentlibrary) => {
    const libraryUrl = `/content/${contentlibrary}/`;
    // Qlik Sense finds a content library whatever the case of its name, so the address can have
    // been written with another one in an earlier run.
    const start = (thumbnailUrl ?? '').slice(0, libraryUrl.length);
    if (start.toLowerCase() !== libraryUrl.toLowerCase()) {
        return null;
    }

    const name = thumbnailUrl.slice(libraryUrl.length).replace('-blurred.png', '.png');
    const ownStart = `thumbnail-${appId}-`;

    return name.startsWith(ownStart) && /^\d+\.png$/.test(name.slice(ownStart.length))
        ? name
        : null;
};

/**
 * Lists the images to upload: which file on disk, and the name it gets in the content library.
 *
 * A sheet gets the image it is going to show, and never the other one. The readable image of a
 * blurred sheet stays on this computer: a content library has security rules of its own, so what
 * is in it can be open to people who may not open the app, and the names are easy to work out.
 *
 * The name that the readable image would have is not left alone either, because there may be one
 * already: from the time before the sheet was blurred, or from a version of BSI that uploaded both.
 * It gets the blurred image. That takes no more than the right to upload, where deleting it would
 * take another one, and a copy of the sheet that shows it still has a picture.
 *
 * The images are named after the sheets' numbers. So the same goes for the number the sheet had when
 * it got the thumbnail it shows now - unless that number is another sheet's by now, and that sheet
 * has a new image coming.
 *
 * @param {Array<object>} createdFiles - See `qseowUploadToContentLibrary`.
 * @param {string} appId - The app the sheets are in.
 * @param {string} contentlibrary - The content library to upload to.
 *
 * @returns {Array<{fileNameShort: string, nameInLibrary: string}>} The images, in upload order. For
 *     a blurred sheet the readable names come first: if the run fails halfway, what is left must not
 *     be the readable image.
 */
const listUploads = (createdFiles, appId, contentlibrary) => {
    const namesOfNewImages = new Set(createdFiles.map((file) => file.fileNameShort));

    return createdFiles.flatMap(
        ({ blurSheet, fileNameShort, fileNameShortBlurred, previousThumbnailUrl }) => {
            if (!blurSheet) {
                return [{ fileNameShort, nameInLibrary: fileNameShort }];
            }

            const previousName = readableNameBehind(previousThumbnailUrl, appId, contentlibrary);
            const names = [fileNameShort];
            if (previousName && !namesOfNewImages.has(previousName)) {
                names.push(previousName);
            }
            names.push(fileNameShortBlurred);

            return names.map((nameInLibrary) => ({
                fileNameShort: fileNameShortBlurred,
                nameInLibrary,
            }));
        }
    );
};

/**
 * Upload sheet thumbnails to a Qlik Sense Enterprise on Windows (QSEoW) content library.
 *
 * Which image of a sheet is uploaded, and under which names, is decided by {@link listUploads}.
 *
 * @param {Array<object>} createdFiles - The new images, one object per sheet with these properties:
 *     - `blurSheet` (boolean): Whether the sheet is to show the blurred image.
 *     - `fileNameShort` (string): Name of the image, without path.
 *     - `fileNameShortBlurred` (string): Name of the blurred image, without path.
 *     - `previousThumbnailUrl` (string): Address of the thumbnail the sheet has shown until now.
 *         Only needed for a sheet that is blurred.
 * @param {string} appId - ID of the app to which the files will be uploaded.
 * @param {object} options - Object containing options for the upload. Must
 *     contain the following properties:
 *     - `loglevel` (string): Log level for the upload operation. One of 'error',
 *         'warn', 'info', 'verbose', 'debug', 'silly'. Default is 'info'.
 *     - `contentlibrary` (string): Name of the content library where the files
 *         will be uploaded.
 *     - `imagedir` (string): Directory where the files to be uploaded are
 *         located. Must contain a subdirectory named `qseow` with a subdirectory
 *         named after the app ID, which contains the files to be uploaded.
 *
 * @returns {Promise<void>} Resolves only when every qualifying file was uploaded. This
 *     previously claimed to resolve to a boolean; it never returned one.
 *
 * @throws {QseowError} When any file failed to upload, or the upload could not be set up
 *     at all. The caller must not go on to point sheets at images that are not there.
 */
export const qseowUploadToContentLibrary = async (createdFiles, appId, options) => {
    let uploadedCount = 0;
    let failedCount = 0;

    try {
        setLoggingLevel(options.loglevel);

        logger.debug(
            `Files will be uploaded to Qlik Sense content library ${options.contentlibrary}`
        );
        createdFiles.forEach((file) => logger.debug(JSON.stringify(file)));

        const qseowConfigQrs = setupQseowQrsConnection(options);

        const qrsInteractInstance = new qrsInteract(qseowConfigQrs);

        logger.debug(`QSEoW QRS config: ${JSON.stringify(qseowConfigQrs, null, 2)}`);

        const iconFolderAbsolute = path.resolve(`${options.imagedir}/qseow/${appId}`);

        const { contentlibrary } = options;

        logger.verbose(`Uploading images in folder: ${iconFolderAbsolute}`);
        logger.verbose(`Uploading images to Qlik Sense content library: ${contentlibrary}`);

        const uploads = listUploads(createdFiles, appId, contentlibrary);

        logger.debug(`Files to be uploaded to QSEoW`);
        uploads.forEach((file) => logger.debug(JSON.stringify(file)));

        for (const file of uploads) {
            // Each file is isolated so one bad image does not skip the ones after it.
            // Failures are counted rather than ignored - see the throw below the loop.
            try {
                logger.verbose(`Uploading file: ${JSON.stringify(file)}`);

                // Get complete path for file
                const fileFullPath = path.join(iconFolderAbsolute, file.fileNameShort);
                logger.debug(`fileFullPath: ${fileFullPath}`);

                const fileStat = fs.statSync(fileFullPath);
                logger.silly(`fileStat: ${JSON.stringify(fileStat, null, 2)}`);

                if (
                    fileStat.isFile() &&
                    file.fileNameShort.substring(0, 10) === 'thumbnail-' &&
                    path.extname(file.fileNameShort) === '.png'
                ) {
                    const apiUrl = `/contentlibrary/${encodeURIComponent(
                        contentlibrary
                    )}/uploadfile?externalpath=${file.nameInLibrary}&overwrite=true`;

                    logger.debug(`Thumbnail imague upload URL: ${apiUrl}`);

                    const fileData = fs.readFileSync(fileFullPath);

                    const result = await qrsInteractInstance.Post(apiUrl, fileData, 'image/png');
                    logger.debug(`QSEoW image upload result=${JSON.stringify(result)}`);
                    logger.verbose(`QSEoW image upload done: ${JSON.stringify(file)}`);

                    uploadedCount += 1;
                } else if (fileStat.isDirectory()) {
                    logger.verbose(`${fileFullPath} is a directory, skipping.`);
                }
            } catch (err) {
                failedCount += 1;
                logError('QSEOW UPLOAD 1', err);
            }
        }
    } catch (err) {
        logError('QSEOW UPLOAD 2', err);

        // Rethrow: returning normally here told the caller every image was in place, and
        // it went on to point every sheet at files that had never been uploaded.
        throw new QseowError(
            `Failed to upload sheet thumbnails to content library ${options.contentlibrary}`,
            { cause: err }
        );
    }

    // Individual failures were logged above but must still fail the app. Sheets that had
    // working icons keep them, rather than being pointed at images that are not there.
    if (failedCount > 0) {
        throw new QseowError(
            `Failed to upload ${failedCount} of ${failedCount + uploadedCount} thumbnail image(s) to content library ${options.contentlibrary}`
        );
    }

    // The countable line the two verbose lines above used to approximate:
    // what went where, once, with a number.
    logger.info(
        `  uploaded ${uploadedCount} image file(s) to content library "${options.contentlibrary}"`
    );
};
