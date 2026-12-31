/**
 * Detection of the error dialog Qlik Sense shows over an app it will not open.
 *
 * When Qlik Sense refuses to open an app - the account has no access, its licence or session
 * limit is used up, no engine answers - the browser still gets an ordinary page: HTTP 200, signed
 * in, no login form. Only a dialog inside the page says what is wrong. Depending on
 * `--includesheetpart`, one of two things then went wrong (issue #1165): the run waited out the
 * full page timeout for a sheet that was never going to appear, and reported only
 * ``Waiting for selector `#grid-wrap` failed``; or the sheet element did exist, and the dialog
 * was photographed, uploaded and assigned as the sheet's thumbnail, with exit code 0.
 *
 * What is reported is what Qlik Sense itself wrote in the dialog, in the language it wrote it in.
 * Finding the dialog never depends on the wording, so it works in every language. Neither does telling
 * a refusal for too many sessions from the others, as long as the browser's traffic could be watched:
 * see {@link watchForTooManySessions}.
 */

import { isPuppeteerError } from './sheet-failure-evidence.js';

/**
 * The body of the Qlik Sense client's alert dialog.
 *
 * Read off live client-managed Qlik Sense May 2026 and November 2026 clients, with the app
 * refused ("Access is denied.") and with an app id that does not exist. Both used the same
 * dialog, and a rendered sheet and a normal app overview had no such element at all. The elements
 * around it are only told apart by generated class names, which change between builds.
 */
export const SENSE_ERROR_DIALOG_SELECTOR = '[data-testid="alert-dialog-content"]';

/** The dialog's expandable "Details" section. Its label is not part of the message. */
const DETAILS_SELECTOR = '[data-testid="alert-dialog-accordion-container"]';

/** Longest message quoted in a log line. */
const MAX_TEXT_LENGTH = 300;

/**
 * Reads the text of Qlik Sense's error dialog, if one is showing.
 *
 * Never throws: it runs on the capture path of a working run, and a page that cannot be asked
 * must not cost that run a thumbnail it would otherwise have produced.
 *
 * @param {object} page - Puppeteer page.
 * @param {object} [logger] - Logger, used only to record why detection was skipped.
 *
 * @returns {Promise<string|null>} The dialog's text on one line, e.g. `An error occurred: Access
 *     is denied.`, or `null` when no dialog is showing.
 */
export const readSenseErrorDialog = async (page, logger) => {
    let lines;

    try {
        lines = await page.evaluate(
            (dialogSelector, detailsSelector) => {
                // Serialised and run inside the page; `globalThis.document` for the same reason
                // as in sheet-loading.js.
                const dialog = [...globalThis.document.querySelectorAll(dialogSelector)].find(
                    (element) => element.offsetWidth > 0 && element.offsetHeight > 0
                );
                if (!dialog) {
                    return null;
                }

                const toLines = (element) =>
                    (element?.innerText ?? '')
                        .split('\n')
                        .map((line) => line.trim())
                        .filter(Boolean);
                const details = toLines(dialog.querySelector(detailsSelector));

                return toLines(dialog).filter((line) => !details.includes(line));
            },
            SENSE_ERROR_DIALOG_SELECTOR,
            DETAILS_SELECTOR
        );
    } catch (err) {
        logger?.debug?.(`Could not check whether Qlik Sense was showing an error: ${err}`);
        return null;
    }

    if (!Array.isArray(lines)) {
        return null;
    }

    // First line is the dialog's title, the rest its message.
    const [title, ...message] = lines.map((line) => String(line).replace(/\s+/g, ' ').trim());
    const text = [title, message.join(' ')].filter(Boolean).join(': ');

    if (!text) {
        return '(a dialog without text)';
    }

    return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}...` : text;
};

/**
 * What Qlik Sense sends the browser when it refuses a user who has too many sessions active in
 * parallel: the method of a JSON-RPC notification, seen on Qlik Sense May 2026.
 */
const TOO_MANY_SESSIONS_METHOD = 'OnMaxParallelSessionsExceeded';

/**
 * The words in the dialog the client then shows, in English.
 *
 * The fallback for a server that sends something else, or a page that could not be watched. In another
 * language the refusal is then not recognised, and the run does what it does for any other error
 * dialog: it fails the app and quotes the message.
 */
const TOO_MANY_SESSIONS_PATTERN = /too many sessions active in parallel/i;

/** The pages being watched for that notification, each with what was seen and how to stop. */
const watchedPages = new WeakMap();

/**
 * Whether a websocket frame is the notification about too many sessions.
 *
 * @param {string|undefined} payload - The frame's text.
 *
 * @returns {boolean} `true` when it is.
 */
const isTooManySessionsFrame = (payload) => {
    // Most frames are engine traffic, and can be large: only one that has the word in it is parsed.
    if (!payload?.includes(TOO_MANY_SESSIONS_METHOD)) {
        return false;
    }
    try {
        return JSON.parse(payload).method === TOO_MANY_SESSIONS_METHOD;
    } catch {
        return false;
    }
};

/**
 * Starts watching a page for the notification that the user has too many sessions, which says so in
 * every language. Call it before the page opens anything.
 *
 * Never throws: without it, {@link isRefusedForTooManySessions} still has the dialog's English text.
 *
 * @param {object} page - Puppeteer page.
 * @param {object} [logger] - Logger instance.
 *
 * @returns {Promise<void>} Always resolves.
 */
export const watchForTooManySessions = async (page, logger) => {
    try {
        const cdp = await page.createCDPSession();
        const watch = { seen: false, stop: () => cdp.detach() };
        cdp.on('Network.webSocketFrameReceived', ({ response }) => {
            watch.seen ||= isTooManySessionsFrame(response?.payloadData);
        });
        await cdp.send('Network.enable');
        watchedPages.set(page, watch);
    } catch (err) {
        logger?.debug?.(`Could not watch the page for a refused session: ${err}`);
    }
};

/**
 * Whether Qlik Sense refused to open an app because the user has too many sessions active in
 * parallel. Ends the watch on the page, which has served its purpose once the app has opened.
 *
 * Qlik Sense lets a user take five places within about six minutes and refuses the sixth. It is the
 * one refusal that passes by itself, so it is the one that is worth waiting for (issue #1312).
 *
 * @param {object} page - Puppeteer page, with the app opened in it.
 * @param {object} [logger] - Logger instance.
 *
 * @returns {Promise<boolean>} `true` when it did.
 */
export const isRefusedForTooManySessions = async (page, logger) => {
    const text = await readSenseErrorDialog(page, logger);
    const watch = watchedPages.get(page);
    watchedPages.delete(page);
    try {
        await watch?.stop();
    } catch (err) {
        logger?.debug?.(`Could not stop watching the page: ${err}`);
    }

    return watch?.seen === true || TOO_MANY_SESSIONS_PATTERN.test(text ?? '');
};

/**
 * Throws when Qlik Sense is showing its error dialog.
 *
 * The error carries the dialog's text as `senseErrorDialog`, which is how `runOverSheets`
 * recognises that sheet after sheet is being refused for the same reason.
 *
 * @param {object} page - Puppeteer page.
 * @param {object} ctx - What to say about it.
 * @param {string} ctx.insteadOf - What should have been on screen, e.g. `the sheet`.
 * @param {Function} ctx.ErrorClass - Platform error class to throw.
 * @param {object} [ctx.logger] - Logger, used only to record why detection was skipped.
 *
 * @returns {Promise<void>} Resolves when no dialog is showing.
 *
 * @throws {Error} An instance of `ErrorClass` quoting the dialog.
 */
export const assertNoSenseErrorDialog = async (page, { insteadOf, ErrorClass, logger }) => {
    const text = await readSenseErrorDialog(page, logger);

    if (text !== null) {
        const err = new ErrorClass(
            `Qlik Sense showed an error message instead of ${insteadOf}: "${text}"`
        );
        err.senseErrorDialog = text;
        throw err;
    }
};

/**
 * Waits for the part of the sheet that is about to be captured, or fails as soon as Qlik Sense
 * shows its error dialog instead.
 *
 * @param {object} page - Puppeteer page, already navigated to the sheet.
 * @param {string} selector - Selector of the sheet part.
 * @param {object} ctx - See {@link assertNoSenseErrorDialog}.
 *
 * @returns {Promise<void>} Resolves once the sheet part exists and no dialog covers it.
 *
 * @throws {Error} When the dialog is showing, or when neither appears within the page timeout. The
 *     error of a timeout carries the selector as `missingSheetPart`.
 */
export const waitForSheetPart = async (page, selector, ctx) => {
    const sheetOrDialog = `${selector}, ${SENSE_ERROR_DIALOG_SELECTOR}`;

    /**
     * Waits for one of them, and notes on a timeout which sheet part was missing.
     *
     * @param {string} wanted - Selector to wait for.
     *
     * @returns {Promise<void>} Resolves when it is on the page.
     */
    const waitFor = async (wanted) => {
        try {
            await page.waitForSelector(wanted);
        } catch (err) {
            // What is missing is the sheet. Operators search for that message, and the
            // troubleshooting page quotes it, so it keeps naming the sheet part alone.
            if (typeof err?.message === 'string') {
                err.message = err.message.replace(sheetOrDialog, selector);
            }
            if (isPuppeteerError(err, 'TimeoutError')) {
                err.missingSheetPart = selector;
            }
            throw err;
        }
    };

    await waitFor(sheetOrDialog);
    await assertNoSenseErrorDialog(page, ctx);

    // Already there, unless it was a dialog on its way in or out that ended the first wait.
    await waitFor(selector);
};
