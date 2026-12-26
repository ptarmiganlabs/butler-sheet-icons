/**
 * Whether a run really gave an app's sheets their new thumbnails.
 *
 * What a run returns is only what it says about itself. For a while it said success whatever had
 * happened, and the live tests, which asked for no more, passed while no browser could be started
 * at all (issue #908). So the live suites look at the app as well: once before the run and once
 * after it, with a reader for each platform, and then {@link findThumbnailProblems} compares the two.
 *
 * It takes four things together to say that a sheet has its new thumbnail:
 *
 * - The sheet shows the image that belongs to it, by the number in the image's name.
 * - That image is stored where the sheet looks for it.
 * - It was stored during this run. Asked separately, because a sheet that looks the same in two runs
 *   can get the same image twice, byte for byte. Without this, an upload that never happened would
 *   go unnoticed.
 * - It is the picture this run took of the sheet, byte for byte.
 *
 * And a sheet that is blurred must not be readable in another stored image. Until 6.1.0, BSI stored
 * the readable image of every blurred sheet next to the blurred one. Nothing about the sheet gave
 * that away.
 *
 * A sheet that the run leaves out must be as it was, and so must the image it shows. The image has to
 * be asked about too: on a client-managed server a new image takes the name of the old one, and then
 * the sheet looks the same whether it was left out or not.
 *
 * One thing this cannot see: whether the picture is of the right sheet. For that, somebody has to
 * look at it.
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

import fs from 'node:fs';
import path from 'node:path';

import { logger } from '../../globals.js';
import { listExistingCloudThumbnails } from '../cloud/cloud-delete-thumbnails.js';
import { setupEnigmaConnection as setupCloudEnigmaConnection } from '../cloud/cloud-enigma.js';
import QlikSaas from '../cloud/cloud-repo.js';
import { setupEnigmaConnection as setupQseowEnigmaConnection } from '../qseow/qseow-enigma.js';
import { readSheetIconState } from './sheet-icon-state.js';
import { readCloudImage, readLibraryImageDates, readLibraryImages } from './stored-images.js';

const LOG_PREFIX = 'THUMBNAIL CHECK';

/**
 * @typedef {object} AppThumbnails
 * @property {number} readAt - When this was read, in milliseconds since 1970.
 * @property {object} options - The run's options.
 * @property {Array<object>} sheets - The app's sheets, from `readSheetIconState`.
 * @property {Map<string, string>|Set<string>} stored - The names of the stored images.
 * @property {string} folderUrl - Start of the address of every stored image, up to its name.
 * @property {string} imageDir - The folder on disk that a run saves its pictures of the app in.
 * @property {string} nameStart - Start of the name of every image, up to the sheet's number.
 * @property {(name: string) => string} nameOnDisk - The name on disk of an image, from its name
 *     where it is stored.
 * @property {(name: string, before: AppThumbnails, previousUrl: string) => boolean} isNew - Whether
 *     an image was stored after `before` was read. `previousUrl` is the address of the image that
 *     the sheet showed then.
 * @property {(names: string[]) => Promise<Buffer[]>} readImages - Downloads stored images.
 */

/**
 * Reads what the sheets of an app show, and which images are stored for them, on a client-managed
 * Qlik Sense server.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app to read.
 *
 * @returns {Promise<AppThumbnails>} What there is right now.
 */
export const readQseowThumbnails = async (options, appId) => {
    const readAt = Date.now();
    const stored = await readLibraryImageDates(options, appId);

    return {
        readAt,
        options,
        sheets: await readSheetIconState(setupQseowEnigmaConnection(appId, options), appId, {
            logPrefix: LOG_PREFIX,
            loglevel: options.loglevel,
            connectionLabel: `server ${options.host}`,
        }),
        stored,
        folderUrl: `/content/${options.contentlibrary}/`,
        imageDir: path.join(options.imagedir, 'qseow', appId),
        nameStart: `thumbnail-${appId}-`,
        nameOnDisk: (name) => name,
        // An upload replaces the image that has the name, and gives it a new date.
        isNew: (name, before) => stored.get(name) !== before.stored.get(name),
        readImages: (names) => readLibraryImages(options, names),
    };
};

/**
 * Reads what the sheets of an app show, and which images are stored for them, in Qlik Sense Cloud.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app to read.
 *
 * @returns {Promise<AppThumbnails>} What there is right now.
 */
export const readCloudThumbnails = async (options, appId) => {
    const readAt = Date.now();
    const saasInstance = new QlikSaas({ url: options.tenanturl, token: options.apikey });
    const images = await listExistingCloudThumbnails(appId, saasInstance, logger, LOG_PREFIX);
    const folderUrl = `/api/v1/apps/${appId}/media/files/thumbnails/`;

    return {
        readAt,
        options,
        sheets: await readSheetIconState(setupCloudEnigmaConnection(appId, options), appId, {
            logPrefix: LOG_PREFIX,
            loglevel: options.loglevel,
            connectionLabel: `Qlik Sense Cloud tenant ${options.tenanturl}`,
        }),
        stored: new Set(images.map((image) => image.name)),
        folderUrl,
        imageDir: path.join(options.imagedir, 'cloud', appId),
        nameStart: 'thumbnail-',
        // `thumbnail-3-2.png` is `thumbnail-3.png` on disk: BSI adds a number when a name is taken.
        nameOnDisk: (name) => name.replace(/^(thumbnail-\d+(?:-blurred)?)-\d+\.png$/, '$1.png'),
        // An image is never replaced, and none that a sheet shows is deleted before the upload. So a
        // new one has another name than the one the sheet showed, unless that one was not there.
        isNew: (name, before, previousUrl) =>
            `${folderUrl}${name}` !== previousUrl || !before.stored.has(name),
        readImages: (names) =>
            Promise.all(names.map((name) => readCloudImage(options, `${folderUrl}${name}`))),
    };
};

/**
 * Whether a run was told to leave a sheet out, by the sheet's number.
 *
 * @param {object} options - The run's options.
 * @param {number} number - The sheet's number.
 *
 * @returns {boolean} True when it was.
 */
const isExcluded = (options, number) =>
    // Asked the same way as the run asks it.
    options.excludeSheetNumber?.includes(number.toString()) === true;

/**
 * The sheets that only `--exclude-sheet-number` kept from getting a new thumbnail.
 *
 * A suite that excludes sheets has to know that there was one to exclude.
 *
 * @param {AppThumbnails} thumbnails - What there is, before the run or after it.
 *
 * @returns {Array<object>} The sheets.
 */
export const excludedSheets = ({ options, sheets }) =>
    sheets.filter((sheet, index) => sheet.shouldHaveIcon && isExcluded(options, index + 1));

/**
 * The names a run can have given its picture of a sheet.
 *
 * @param {AppThumbnails} after - What there is after the run.
 * @param {number} number - The sheet's number.
 *
 * @returns {string[]} One name, or two when only Qlik Sense knows whether the sheet is blurred.
 */
const namesForSheet = ({ options, nameStart }, number) => {
    const readable = `${nameStart}${number}.png`;
    const blurred = `${nameStart}${number}-blurred.png`;

    // Asked the same way as the run asks it.
    if (options.blurSheetNumber.includes(number.toString())) {
        return [blurred];
    }

    return options.blurSheetStatus.length > 0 || options.blurSheetTag.length > 0
        ? [readable, blurred]
        : [readable];
};

/**
 * What is wrong with the thumbnail of a sheet that should have got a new one, as far as can be told
 * without downloading it.
 *
 * @param {AppThumbnails} before - What there was before the run.
 * @param {AppThumbnails} after - What there is after it.
 * @param {object} sheet - The sheet, from `after.sheets`.
 * @param {number} number - The sheet's number.
 * @param {string} previousUrl - Address of the image the sheet showed before the run.
 *
 * @returns {string|null} What is wrong, or null.
 */
const problemWithSheet = (before, after, sheet, number, previousUrl) => {
    const { iconUrl } = sheet;
    if (!iconUrl) {
        return 'has no thumbnail';
    }

    const name = iconUrl.slice(after.folderUrl.length);
    const names = namesForSheet(after, number);
    if (!iconUrl.startsWith(after.folderUrl) || !names.includes(after.nameOnDisk(name))) {
        return `shows ${iconUrl}, and not ${names.join(' or ')}`;
    }
    if (!after.stored.has(name)) {
        return `shows ${name}, which is not stored`;
    }
    if (!after.isNew(name, before, previousUrl)) {
        return `shows ${name}, which was stored before the run`;
    }

    const file = path.join(after.imageDir, after.nameOnDisk(name));
    const savedAt = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;

    return savedAt >= before.readAt ? null : `was not captured: the run did not save ${file}`;
};

/**
 * What a run did to a sheet that it should have left alone.
 *
 * @param {AppThumbnails} before - What there was before the run.
 * @param {AppThumbnails} after - What there is after it.
 * @param {object} sheet - The sheet, from `after.sheets`.
 * @param {string} previousUrl - Address of the image the sheet showed before the run.
 *
 * @returns {string|null} What it did, or null.
 */
const changeToSheet = (before, after, sheet, previousUrl) => {
    const { iconUrl } = sheet;
    if (iconUrl !== previousUrl) {
        return 'its thumbnail was changed';
    }

    // Empty when the sheet has no thumbnail, and nothing is stored under that name.
    const name = iconUrl.slice(after.folderUrl.length);
    if (!after.stored.has(name)) {
        return before.stored.has(name) ? `${name} was deleted` : null;
    }

    return after.isNew(name, before, previousUrl) ? `${name} was stored again` : null;
};

/**
 * Lists the sheets that a run did not leave as it should have.
 *
 * For a run of `create-sheet-thumbnails` that excludes sheets by their number, or none at all. Every
 * other sheet should have a new thumbnail then, except those that BSI never captures. Those, and the
 * excluded ones, should be as they were.
 *
 * @param {AppThumbnails} before - What there was before the run.
 * @param {AppThumbnails} after - What there is after it.
 *
 * @returns {Promise<string[]>} One sentence per problem. Empty when there is none.
 *
 * @throws {Error} When a stored image cannot be downloaded.
 */
export const findThumbnailProblems = async (before, after) => {
    const problems = before.sheets
        .filter(({ id }) => !after.sheets.some((sheet) => sheet.id === id))
        .map(({ title }) => `Sheet "${title}" is gone from the app`);

    // An app like that would pass whatever the run did.
    if (
        !after.sheets.some(
            (sheet, index) => sheet.shouldHaveIcon && !isExcluded(after.options, index + 1)
        )
    ) {
        problems.push('The app has no sheet that should get a thumbnail');
    }

    const imagesToCompare = [];

    after.sheets.forEach((sheet, index) => {
        const number = index + 1;
        const label = `Sheet ${number} "${sheet.title}"`;
        const previousUrl = before.sheets.find(({ id }) => id === sheet.id)?.iconUrl ?? '';

        if (!sheet.shouldHaveIcon || isExcluded(after.options, number)) {
            const change = changeToSheet(before, after, sheet, previousUrl);
            if (change) {
                problems.push(
                    `${label} is ${sheet.shouldHaveIcon ? 'excluded' : 'hidden or empty'}, but ${change}`
                );
            }
            return;
        }

        const problem = problemWithSheet(before, after, sheet, number, previousUrl);
        if (problem) {
            problems.push(`${label} ${problem}`);
            return;
        }

        const name = sheet.iconUrl.slice(after.folderUrl.length);
        const file = path.join(after.imageDir, after.nameOnDisk(name));
        imagesToCompare.push({
            name,
            file,
            ifDifferent: `${label} shows another picture than the one the run took: ${name}`,
        });

        // An image with the readable name is fine when it is the blurred picture: that is how BSI
        // gets rid of a readable image in a content library.
        if (file.endsWith('-blurred.png')) {
            [...after.stored.keys()]
                .filter((other) => after.nameOnDisk(other) === `${after.nameStart}${number}.png`)
                .forEach((other) =>
                    imagesToCompare.push({
                        name: other,
                        file,
                        ifDifferent: `${label} is blurred, but can be read in ${other}`,
                    })
                );
        }
    });

    // All at once, because it takes a session on a client-managed server.
    const images = await after.readImages(imagesToCompare.map(({ name }) => name));

    imagesToCompare.forEach(({ file, ifDifferent }, index) => {
        if (!fs.readFileSync(file).equals(images[index])) {
            problems.push(ifDifferent);
        }
    });

    return problems;
};
