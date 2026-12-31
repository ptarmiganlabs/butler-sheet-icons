import { isInterrupted } from './interrupt.js';
import { removeStaleImage } from './image-dir.js';
import { parseHeadlessOption } from './headless-option.js';

/**
 * Keeps what the browser was showing when an app could not be opened or a sheet could not be
 * captured (issues #1165 and #1034).
 *
 * A failed capture usually reports only what did not appear: ``Waiting for selector `#grid-wrap`
 * failed``. What was there instead - a blank page, a login form, a message nobody has seen
 * before - was gone as soon as the browser closed, and a failure that a second run does not
 * repeat could then never be explained.
 *
 * Only facts are reported: which page the browser was on and which one it was asked for, the HTTP
 * status, whether the login form was there. Many causes end in the same missing element, and a
 * confident wrong guess at one of them costs an administrator more than no guess at all.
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
export const printableAddress = (address) => {
    try {
        const url = new URL(address);

        return url.origin === 'null' ? `${url.protocol}...` : `${url.origin}${url.pathname}`;
    } catch {
        return 'an unknown address';
    }
};

/**
 * A page title on one line, no longer than a log line can take.
 *
 * @param {unknown} title - The title the browser reports.
 *
 * @returns {string} The title. Empty when there is none.
 */
export const printableTitle = (title) =>
    typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';

/**
 * Whether an error is one of Puppeteer's, by the name of its class.
 *
 * Puppeteer names an error after its class, and the packaged program is one bundle: where two modules
 * in it have a class of the same name, esbuild puts a number after one of them. Which one depends on
 * their order, so `TimeoutError` can turn into `TimeoutError2` with any dependency update.
 *
 * @param {Error|unknown} err - The error.
 * @param {...string} classNames - Class names, e.g. `TimeoutError`.
 *
 * @returns {boolean} `true` when it is one of them, numbered or not.
 */
export const isPuppeteerError = (err, ...classNames) =>
    classNames.includes(String(err?.name).replace(/\d{1,4}$/, ''));

/**
 * Says what was being done when a page took too long to load, and which option sets the limit.
 *
 * Puppeteer's own message, `Navigation timeout of 90000 ms exceeded`, names neither. It stays the
 * first part of the message, because operators search for it. The error keeps its class, and gets a
 * mark, `pageLoadTimeout`: a sheet part that did not appear is a `TimeoutError` too, and
 * `runOverSheets` has to tell the two apart.
 *
 * @param {Error|unknown} err - What the navigation rejected with.
 * @param {string} when - What was being done, e.g. `while opening https://...`.
 *
 * @returns {Error|unknown} The same error, for the caller to throw.
 */
export const explainPageLoadTimeout = (err, when) => {
    if (isPuppeteerError(err, 'TimeoutError')) {
        err.message = `${err.message} ${when}. --browser-page-timeout sets the limit.`;
        err.pageLoadTimeout = true;
    }

    return err;
};

/**
 * Opens an address, and waits until the page has loaded.
 *
 * @param {object} page - Puppeteer page.
 * @param {string} url - What to open.
 * @param {number} pageTimeout - How long the page may take, in milliseconds.
 *
 * @returns {Promise<object|null>} The response the navigation ended on.
 *
 * @throws {Error} Puppeteer's error. For a timeout, see {@link explainPageLoadTimeout}.
 */
export const openPage = async (page, url, pageTimeout) => {
    try {
        return await page.goto(url, { waitUntil: 'networkidle2', timeout: pageTimeout });
    } catch (err) {
        throw explainPageLoadTimeout(err, `while opening ${printableAddress(url)}`);
    }
};

/**
 * Gets ready to record what the browser shows if an app cannot be opened.
 *
 * An app is opened for its sheets, and once more for its overview after the update. The two have a
 * picture each, or the second would overwrite what is known about the first. When the app is opened
 * for its sheets, old pictures of both go: a run that never gets as far as the overview afterwards
 * would otherwise leave an earlier run's, which reads as its own.
 *
 * @param {object} params - What is being opened. What is not named here is handed on.
 * @param {string} params.appImageDir - The app's image directory.
 * @param {string} params.loginPagePrefix - Basename stem of the login screenshots: `loginpage` when the
 *     app is opened for its sheets, `loginpage-after` when it is for the overview afterwards.
 *
 * @returns {object} The context for {@link keepEvidenceOfFailure}.
 */
export const prepareOpeningEvidence = ({ appImageDir, loginPagePrefix, ...ctx }) => {
    const before = `${appImageDir}/overview-before-failed.png`;
    const after = `${appImageDir}/overview-after-failed.png`;
    const isAfter = loginPagePrefix.endsWith('-after');

    removeStaleImage(after);
    if (!isAfter) {
        removeStaleImage(before);
    }

    return { ...ctx, imagePath: isAfter ? after : before, failure: 'the app could not be opened' };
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
 * Whether the browser ended up somewhere else than on the page it was asked for.
 *
 * The Qlik Sense client adds to the address of the page it shows - `/state/analysis` for a sheet -
 * so a longer address is the same page.
 *
 * @param {string} address - Where the browser is, from {@link printableAddress}.
 * @param {string} askedFor - What it was asked for, from the same.
 *
 * @returns {boolean} `true` when it is another page.
 */
const isAnotherPage = (address, askedFor) => {
    const wanted = askedFor.replace(/\/state\/[^/]*$/, '');

    return address !== wanted && !address.startsWith(`${wanted}/`);
};

/**
 * The HTTP error a page came with.
 *
 * A page can move on by itself after the navigation has ended. The status then belongs to a page the
 * browser has left, so it is only used when the address is still the one that answered with it.
 *
 * @param {object|null|undefined} response - What the navigation resolved to, if it did.
 * @param {string} address - Where the browser is, from {@link printableAddress}.
 *
 * @returns {string} E.g. `HTTP 500 Internal Server Error`, or an empty string when there is none.
 */
const httpErrorOf = (response, address) => {
    if (!response || response.status() < 400 || printableAddress(response.url()) !== address) {
        return '';
    }

    return `HTTP ${response.status()} ${response.statusText()}`.trim();
};

/**
 * Whether the page has the login form on it.
 *
 * @param {object} page - Puppeteer page.
 * @param {{username: string, password: string}} selectors - The platform's login form.
 *
 * @returns {Promise<boolean>} `true` when both fields are there.
 */
const hasLoginForm = async (page, selectors) => {
    const fields = await Promise.all([page.$(selectors.username), page.$(selectors.password)]);

    return fields.every(Boolean);
};

/**
 * Saves a picture of the page and logs what is known about it. Never throws.
 *
 * @param {object} page - Puppeteer page.
 * @param {object} ctx - See {@link keepEvidenceOfFailure}.
 * @param {object} seen - What the attempt noted on the way: `response`, if the page answered.
 *
 * @returns {Promise<boolean>} `true` when there is nothing more to say: the page had an HTTP error or
 *     the login form on it, which is why what was wanted was not there, or the run was stopped.
 */
const recordFailedPage = async (page, ctx, seen) => {
    const { imagePath, failure, askedFor, loginSelectors, logPrefix, logger } = ctx;

    const address = printableAddress(page.url());
    const wanted = printableAddress(askedFor);
    const [title, picture, loginForm] = await Promise.allSettled([
        withinTimeLimit(page.title()),
        withinTimeLimit(page.screenshot({ path: imagePath })),
        withinTimeLimit(hasLoginForm(page, loginSelectors)),
    ]);

    // Stopped in the meantime: what did not answer is then the shutdown's doing.
    if (isInterrupted()) {
        return true;
    }

    const titleText =
        title.status === 'fulfilled'
            ? `title "${printableTitle(title.value)}"`
            : 'title could not be read';
    const pictureText =
        picture.status === 'fulfilled'
            ? `Saved a picture of it: ${imagePath}`
            : `No picture of it could be saved: ${picture.reason?.message ?? picture.reason}`;
    const httpError = httpErrorOf(seen.response, address);
    const signedOut = loginForm.status === 'fulfilled' && loginForm.value;

    const pageFacts = [titleText, httpError].filter(Boolean).join(', ');
    const elsewhere = isAnotherPage(address, wanted) ? `, not on ${wanted}` : '';
    const loginText = signedOut
        ? 'The login form was on the page, so the browser was not signed in there. '
        : '';

    logger.warn(
        `${logPrefix}: When ${failure}, the browser was on ${address} ` +
            `(${pageFacts})${elsewhere}. ${loginText}${pictureText}`
    );

    return Boolean(httpError) || signedOut;
};

/** The runs that have been told how to look further, by their options object. */
const toldHowToLookFurther = new WeakSet();

/**
 * Says how long something is, in seconds.
 *
 * @param {number} seconds - How many.
 *
 * @returns {string} E.g. `1 second` or `90 seconds`.
 */
const inSeconds = (seconds) => `${seconds} second${seconds === 1 ? '' : 's'}`;

/**
 * Says that nothing conclusive was found, what was waited for, and which options change it.
 *
 * Once per run: fifty sheets that fail alike need it said once.
 *
 * @param {string} sheetPart - Selector of the sheet part that did not appear.
 * @param {object} ctx - See {@link keepEvidenceOfFailure}.
 * @param {object} ctx.options - The run's command options.
 * @param {number} ctx.pageTimeout - How long was waited, in milliseconds.
 * @param {string} ctx.logPrefix - Platform log prefix.
 * @param {object} ctx.logger - Logger instance.
 *
 * @returns {void}
 */
const sayHowToLookFurther = (sheetPart, { options, pageTimeout, logPrefix, logger }) => {
    if (toldHowToLookFurther.has(options)) {
        return;
    }
    toldHowToLookFurther.add(options);

    const pagewait = Number(options.pagewait);
    const settled =
        pagewait > 0 ? `, after the ${inSeconds(pagewait)} that --pagewait gives the page` : '';
    const watch = parseHeadlessOption(options.headless)
        ? 'On a computer with a screen, --headless false shows the browser. '
        : '';

    logger.warn(
        `${logPrefix}: What Butler Sheet Icons could check does not show why the sheet did not appear. ` +
            `It waited ${inSeconds(pageTimeout / 1000)} (--browser-page-timeout) for ${sheetPart}, ` +
            `the part of the sheet that --includesheetpart ${options.includesheetpart} captures${settled}. ` +
            `${watch}If you report the problem, include the line above.`
    );
};

/**
 * Opens an app or captures a sheet, and records what the browser was showing if that fails.
 *
 * The failure itself passes through untouched, and gathering facts about it can neither replace nor
 * hide it. Nothing is recorded for a run that was interrupted: the shutdown closes the browser under
 * the attempt, so there is no page left to look at and nothing to explain.
 *
 * @template T
 * @param {object} page - Puppeteer page the attempt uses.
 * @param {object} ctx - What to record, and where.
 * @param {string} ctx.imagePath - Where the picture goes. A file left there by an earlier run is
 *     removed first, so one that exists afterwards always belongs to this run.
 * @param {string} ctx.failure - What will have failed, e.g. `sheet 3 failed`.
 * @param {string} ctx.askedFor - The address the browser is asked for.
 * @param {{username: string, password: string}} ctx.loginSelectors - The platform's login form.
 * @param {string} ctx.logPrefix - Platform log prefix, e.g. `QSEOW APP`.
 * @param {object} ctx.logger - Logger instance.
 * @param {object} [ctx.options] - The run's command options. Needed for a sheet only.
 * @param {number} [ctx.pageTimeout] - How long a sheet part may take, in milliseconds. The same.
 * @param {(seen: {response?: object|null}) => Promise<T>} attempt - The attempt. It puts the
 *     response of its last navigation in `seen.response`.
 *
 * @returns {Promise<T>} What `attempt` returns.
 *
 * @throws {Error} Whatever `attempt` throws.
 */
export const keepEvidenceOfFailure = async (page, ctx, attempt) => {
    removeStaleImage(ctx.imagePath);

    const seen = {};
    try {
        return await attempt(seen);
    } catch (err) {
        if (!isInterrupted()) {
            try {
                const conclusive = await recordFailedPage(page, ctx, seen);
                if (err?.missingSheetPart && !conclusive) {
                    sayHowToLookFurther(err.missingSheetPart, ctx);
                }
            } catch (recordErr) {
                ctx.logger.debug(
                    `Could not record what the browser showed when ${ctx.failure}: ${recordErr}`
                );
            }
        }
        throw err;
    }
};
