import { setupEnigmaConnection } from './cloud-enigma.js';
import { withEngineSession } from '../util/engine-session.js';
import { isInterrupted } from '../util/interrupt.js';
import { logError, describeWithCauses } from '../util/log-error.js';
import { getSheetList, readSheetThumbnailUrl } from '../util/sheet-list.js';

/**
 * The names BSI gives its images, with the sheet's number as the first group: `thumbnail-3.png` and
 * `thumbnail-3-blurred.png` for sheet 3, and either with a number added when that name was taken
 * (see `cloud-upload.js`).
 */
const OWN_IMAGE_NAME = /^thumbnail-(\d+)(-blurred)?(-\d+)?\.png$/;

/**
 * Lists the thumbnail images already in an app's media library.
 *
 * Three places needed this: the clean-up in a capture run, the delete pass in
 * `cloud-remove-sheet-icons.js`, and that command's dry-run counterpart. All three carried their own
 * copy of the same folder predicate and the same two endpoints, and the last two are a real-run and
 * planner pair - so the dry run and the run it predicts could come to disagree about how many files
 * would be deleted. That is the drift ptarmiganlabs/butler-sheet-icons#1091 exists to remove.
 *
 * Returns only entries of type `image`; the folder listing also contains directories.
 *
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} saasInstance - QlikSaas instance for the tenant.
 * @param {object} logger - Logger instance.
 * @param {string} logPrefix - Prefix for the error log, e.g. `'CREATE THUMBNAILS 2'`.
 *
 * @returns {Promise<object[]>} The thumbnail images, or an empty array when the app has no
 *     thumbnails folder at all.
 *
 * @throws {Error} When the folder exists but its contents cannot be listed. Acting on an app whose
 *     existing images are in an unknown state is worse than stopping.
 */
export const listExistingCloudThumbnails = async (appId, saasInstance, logger, logPrefix) => {
    // Does the app have a thumbnail folder in its media library?
    logger.verbose(`Getting media list for app ${appId}, media path is "apps/${appId}/media/list"`);
    const mediaList = await saasInstance.Get(`apps/${appId}/media/list`);

    const hasThumbnailFolder = mediaList.find((item) => {
        const thumbnailFolderExists = item.type === 'directory' && item.name === 'thumbnails';
        return thumbnailFolderExists;
    });

    if (!hasThumbnailFolder) {
        return [];
    }

    // "thumbnails" folder exists in app's media library
    logger.debug(`App ${appId} has a "thumbnails" folder in its media library`);

    let existingThumbnails;
    try {
        logger.verbose(
            `Getting existing thumbnails for app ${appId}, media path is "apps/${appId}/media/list/thumbnails"`
        );
        existingThumbnails = await saasInstance.Get(`apps/${appId}/media/list/thumbnails`);
    } catch (err) {
        logError(`${logPrefix}: Error getting existing thumbnails`, err);
        throw new Error('Error getting existing thumbnails', { cause: err });
    }

    return existingThumbnails.filter((item) => item.type === 'image');
};

/**
 * Reads the address of the thumbnail each sheet in an app shows.
 *
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} options - The run's options, for the engine connection.
 *
 * @returns {Promise<string[]>} One address per sheet, empty for a sheet without a thumbnail.
 */
const readSheetThumbnailUrls = async (appId, options) =>
    withEngineSession(
        setupEnigmaConnection(appId, options),
        {
            logPrefix: 'CLOUD SHEET THUMBNAILS',
            loglevel: options.loglevel,
            connectionLabel: `Qlik Sense Cloud tenant ${options.tenanturl}`,
        },
        async (global) => {
            const app = await global.openDoc(appId, '', '', '', false);
            const urls = [];

            for (const sheet of await getSheetList(app)) {
                urls.push(await readSheetThumbnailUrl(app, sheet));
            }

            return urls;
        }
    );

/**
 * Whether any sheet shows an image as its thumbnail.
 *
 * @param {string} name - The image's file name.
 * @param {string[]} thumbnailUrls - From {@link readSheetThumbnailUrls}.
 *
 * @returns {boolean} True when one does.
 */
const isShownBySheet = (name, thumbnailUrls) =>
    thumbnailUrls.some((url) => url.includes(`/${name}`));

/**
 * The number of the sheet an image was made for.
 *
 * @param {string} name - The image's file name.
 *
 * @returns {number} The number. NaN for an image BSI did not make.
 */
const sheetNumberOf = (name) => Number(OWN_IMAGE_NAME.exec(name)?.[1]);

/**
 * The name of the readable image that goes with the thumbnail a sheet has shown until now: the
 * thumbnail itself, or the image a blurred one was made from. Versions of BSI before 6.1.0 uploaded
 * both.
 *
 * @param {string} [thumbnailUrl] - Address of the thumbnail.
 *
 * @returns {string|null} The name, or null when BSI did not make the thumbnail.
 */
const readableNameBehind = (thumbnailUrl) => {
    const name = thumbnailUrl?.split('/').pop() ?? '';

    return OWN_IMAGE_NAME.test(name) ? name.replace('-blurred', '') : null;
};

/**
 * Says that an app still has images on which the contents of blurred sheets can be read.
 *
 * Unlike other old images these are no harmless leftovers: the operator asked for the sheets to be
 * blurred, and is the only one who can see to it that the images go.
 *
 * @param {string[]} names - Names of the images.
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} logger - Logger instance.
 * @param {string} reason - Why they are still there.
 *
 * @returns {void}
 */
const warnAboutReadableImages = (names, appId, logger, reason) => {
    logger.warn(
        `CLOUD APP: App ${appId} still has old thumbnail images on which blurred sheets can be read: ${names.join(', ')}. Run again, or delete them from the app's media library in Qlik Cloud. ${reason}`
    );
};

/**
 * Makes room in an app for new images, by deleting old ones that no sheet shows.
 *
 * To be called when all new images have been captured, right before they are uploaded. An image that
 * a sheet shows is never deleted: a run can fail or be stopped at any point, and until the sheet has
 * its new image there would be nothing left to show (issue #1217).
 *
 * The others are only deleted when they belong to a sheet that has a new image coming, or to a sheet
 * the app no longer has. BSI does not see every sheet: other people's private copies of a sheet
 * show the same images as the original, and are not in the list. An image that looks unused may be
 * one of theirs. The names freed here are used again within seconds, so such a copy gets a new
 * picture rather than none. For the same reason, the image a sheet showed until this run is not
 * deleted at the end of it, but here, in the next run.
 *
 * Not being able to delete an old image is a warning and no more. Most of them do no harm; the
 * warning is another one for the readable image of a sheet that is blurred.
 *
 * @param {Array<object>} createdFiles - The new images, one object per sheet: its number as
 *     `sheetPos`, and whether it is blurred as `blurSheet`.
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} saasInstance - QlikSaas instance for the tenant.
 * @param {object} options - The run's options, for the engine connection.
 * @param {object} logger - Logger instance.
 *
 * @returns {Promise<Set<string>>} The names of the images that are in the app now. The new ones have
 *     to have other names: Qlik Cloud refuses an upload to a name that is taken.
 *
 * @throws {Error} When the images in the app cannot be listed.
 */
export const deleteUnusedCloudThumbnails = async (
    createdFiles,
    appId,
    saasInstance,
    options,
    logger
) => {
    if (createdFiles.length === 0) {
        return new Set();
    }

    const images = await listExistingCloudThumbnails(
        appId,
        saasInstance,
        logger,
        'CREATE THUMBNAILS 2'
    );
    const namesInApp = new Set(images.map((image) => image.name));

    let thumbnailUrls;
    try {
        thumbnailUrls = namesInApp.size > 0 ? await readSheetThumbnailUrls(appId, options) : [];
    } catch (err) {
        logger.warn(
            `CLOUD APP: Could not see which thumbnail images the sheets in app ${appId} use, so no old ones are deleted. The next run tries again. ${describeWithCauses(err)}`
        );
        return namesInApp;
    }

    const capturedNumbers = new Set(createdFiles.map((file) => file.sheetPos));
    const unusedNames = [...namesInApp].filter((name) => {
        // Not a number for an image BSI did not make, and then neither of the first two holds.
        const sheetNumber = sheetNumberOf(name);

        return (
            (capturedNumbers.has(sheetNumber) || sheetNumber > thumbnailUrls.length) &&
            !isShownBySheet(name, thumbnailUrls)
        );
    });
    const failures = [];

    for (const name of unusedNames) {
        if (isInterrupted()) {
            break;
        }

        try {
            await saasInstance.Delete(`apps/${appId}/media/files/thumbnails/${name}`);
            namesInApp.delete(name);
            logger.verbose(
                `Deleted thumbnail image "${name}", which no sheet in app ${appId} uses`
            );
        } catch (err) {
            failures.push({ name, err });
        }
    }

    if (failures.length > 0 && !isInterrupted()) {
        const blurredNumbers = new Set(
            createdFiles.filter((file) => file.blurSheet).map((file) => file.sheetPos)
        );
        const readableNames = failures
            .map(({ name }) => name)
            .filter(
                (name) =>
                    name === readableNameBehind(name) && blurredNumbers.has(sheetNumberOf(name))
            );
        const reason = describeWithCauses(failures[0].err);

        if (readableNames.length > 0) {
            warnAboutReadableImages(readableNames, appId, logger, reason);
        } else {
            logger.warn(
                `CLOUD APP: Could not delete ${failures.length} of ${unusedNames.length} old thumbnail images in app ${appId}. They do no harm there, and the next run tries again. ${reason}`
            );
        }
    }

    return namesInApp;
};

/**
 * Deletes the readable images that blurred sheets have shown until this run.
 *
 * To be called when the sheets have been pointed at their new images and the app has been saved.
 * Before that, {@link deleteUnusedCloudThumbnails} has to leave these alone, because the sheets are
 * showing them. Other images that have been replaced are left for the next run, for the sake of the
 * private copies of a sheet that BSI does not see. Not these: whoever blurs a sheet wants its
 * contents gone from the app, so a private copy of it loses its picture.
 *
 * Never throws. The sheets have their new thumbnails, so what goes wrong here is a warning.
 *
 * @param {Array<object>} createdFiles - The new images, one object per sheet: whether it is blurred
 *     as `blurSheet`, and the address of the thumbnail it had before as `previousThumbnailUrl`.
 * @param {Set<string>} namesInApp - From {@link deleteUnusedCloudThumbnails}: the names of the
 *     images that were in the app before the new ones.
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} saasInstance - QlikSaas instance for the tenant.
 * @param {object} options - The run's options, for the engine connection.
 * @param {object} logger - Logger instance.
 *
 * @returns {Promise<void>}
 */
export const deleteReplacedReadableThumbnails = async (
    createdFiles,
    namesInApp,
    appId,
    saasInstance,
    options,
    logger
) => {
    const names = new Set(
        createdFiles
            .filter((file) => file.blurSheet)
            .map((file) => readableNameBehind(file.previousThumbnailUrl))
            .filter((name) => namesInApp.has(name))
    );

    // Every run but the first one that blurs a sheet, as a rule: then the sheet showed a blurred
    // image already.
    if (names.size === 0) {
        return;
    }

    if (isInterrupted()) {
        warnAboutReadableImages([...names], appId, logger, 'The run was stopped too early.');
        return;
    }

    const leftBehind = [];
    let firstError;

    try {
        const thumbnailUrls = await readSheetThumbnailUrls(appId, options);

        for (const name of names) {
            // Another sheet may show it too: an excluded copy, or a sheet that could not be
            // updated. No sheet is left without a picture (issue #1217).
            if (isShownBySheet(name, thumbnailUrls)) {
                continue;
            }

            try {
                await saasInstance.Delete(`apps/${appId}/media/files/thumbnails/${name}`);
                logger.verbose(
                    `Deleted thumbnail image "${name}", the readable image of a sheet in app ${appId} that is blurred now`
                );
            } catch (err) {
                leftBehind.push(name);
                firstError ??= err;
            }
        }
    } catch (err) {
        leftBehind.push(...names);
        firstError = err;
    }

    if (leftBehind.length > 0) {
        warnAboutReadableImages(leftBehind, appId, logger, describeWithCauses(firstError));
    }
};
