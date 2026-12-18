import { isInterrupted } from './interrupt.js';
import { removeStaleImage } from './image-dir.js';

/**
 * Keeps what the browser was showing when a sheet could not be captured (issue #1165).
 *
 * A failed capture usually reports only what did not appear: ``Waiting for selector `#grid-wrap`
 * failed``. What was there instead - a blank page, a login form, a message nobody has seen
 * before - was gone as soon as the browser closed, and a failure that a second run does not
 * repeat could then never be explained.
 */

/**
 * How long to spend on the picture. The page has just failed, possibly because it has stopped
 * answering, and without a limit Puppeteer would wait three minutes for it.
 */
export const EVIDENCE_TIMEOUT_MS = 15000;

/**
 * A page address without its query string, fragment or credentials, which can hold sign-in
 * tickets and do not belong in a log.
 *
 * @param {string} address - The address the browser reports.
 *
 * @returns {string} Origin and path, or the scheme alone for an address that has no origin.
 */
const printableAddress = (address) => {
    try {
        const url = new URL(address);

        return url.origin === 'null' ? `${url.protocol}...` : `${url.origin}${url.pathname}`;
    } catch {
        return 'an unknown address';
    }
};

/**
 * Settles with `promise`, or rejects once the time is up.
 *
 * @template T
 * @param {Promise<T>} promise - What to wait for.
 *
 * @returns {Promise<T>} What `promise` settles with.
 */
const withinTimeLimit = async (promise) => {
    let timer;
    const limit = new Promise((_resolve, reject) => {
        timer = setTimeout(
            () => reject(new Error(`no answer within ${EVIDENCE_TIMEOUT_MS / 1000} seconds`)),
            EVIDENCE_TIMEOUT_MS
        );
    });

    try {
        return await Promise.race([promise, limit]);
    } finally {
        clearTimeout(timer);
    }
};

/**
 * Saves a picture of the page and logs its address and title. Never throws.
 *
 * @param {object} page - Puppeteer page.
 * @param {object} ctx - See {@link keepEvidenceOfFailure}.
 * @param {string} ctx.imagePath - Where the picture goes.
 * @param {number} ctx.iSheetNum - Sheet number within the app.
 * @param {string} ctx.logPrefix - Platform log prefix.
 * @param {object} ctx.logger - Logger instance.
 *
 * @returns {Promise<void>} Resolves when there is nothing more to record.
 */
const recordFailedPage = async (page, { imagePath, iSheetNum, logPrefix, logger }) => {
    try {
        const address = printableAddress(page.url());
        const [title, picture] = await Promise.allSettled([
            withinTimeLimit(page.title()),
            withinTimeLimit(page.screenshot({ path: imagePath })),
        ]);

        const titleText =
            title.status === 'fulfilled'
                ? `title "${String(title.value).replace(/\s+/g, ' ').trim().slice(0, 200)}"`
                : 'title could not be read';
        const pictureText =
            picture.status === 'fulfilled'
                ? `Saved a picture of it: ${imagePath}`
                : `No picture of it could be saved: ${picture.reason?.message ?? picture.reason}`;

        logger.warn(
            `${logPrefix}: When sheet ${iSheetNum} failed, the browser was on ${address} (${titleText}). ${pictureText}`
        );
    } catch (err) {
        logger.debug(`Could not record what the browser showed when the sheet failed: ${err}`);
    }
};

/**
 * Runs a sheet capture, and records what the browser was showing if it fails.
 *
 * The failure itself passes through untouched. Nothing is recorded for a run that was
 * interrupted: the shutdown closes the browser under the capture, so there is no page left to
 * look at and nothing to explain.
 *
 * @template T
 * @param {object} page - Puppeteer page the capture uses.
 * @param {object} ctx - Where to record it.
 * @param {string} ctx.imagePath - Where the picture goes. A file left there by an earlier run is
 *     removed first, so one that exists afterwards always belongs to this run.
 * @param {number} ctx.iSheetNum - Sheet number within the app.
 * @param {string} ctx.logPrefix - Platform log prefix, e.g. `QSEOW APP`.
 * @param {object} ctx.logger - Logger instance.
 * @param {() => Promise<T>} capture - The capture.
 *
 * @returns {Promise<T>} What `capture` returns.
 *
 * @throws {Error} Whatever `capture` throws.
 */
export const keepEvidenceOfFailure = async (page, ctx, capture) => {
    removeStaleImage(ctx.imagePath);

    try {
        return await capture();
    } catch (err) {
        if (!isInterrupted()) {
            await recordFailedPage(page, ctx);
        }
        throw err;
    }
};
