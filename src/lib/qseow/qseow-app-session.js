import { logger, sleep } from '../../globals.js';
import { assertNoSenseErrorDialog, watchForTooManySessions } from '../util/sense-error-dialog.js';
import { QseowError } from '../util/errors.js';
import { formLogin, assertAuthenticated } from '../browser/form-login.js';
import { skipLoginWording } from '../browser/login-credentials.js';
import { normalizeVirtualProxyPrefix } from './qseow-prefix.js';
import { removeStaleImage } from '../util/image-dir.js';
import {
    keepEvidenceOfFailure,
    openPage,
    prepareOpeningEvidence,
    printableAddress,
} from '../util/sheet-failure-evidence.js';
import { currentAccount } from '../util/os-account.js';
import { CAPTURE_VIEWPORT } from '../util/thumbnail-aspect.js';
import {
    QSEOW_SESSION_LOGIN_METHOD,
    assertQpsSessionSignedIn,
    startQpsSessionSignIn,
} from './qseow-session-login.js';

const selectorLoginPageUserName = '#username-input';
const selectorLoginPageUserPwd = '#password-input';
const selectorLoginPageLoginButton = '#loginbtn';

/** The login form, as one set, so everything that looks for it looks for the same thing. */
export const QSEOW_LOGIN_FORM = {
    username: selectorLoginPageUserName,
    password: selectorLoginPageUserPwd,
    submit: selectorLoginPageLoginButton,
};

/**
 * Builds the app and hub URLs for a QSEoW server.
 *
 * Both are derived from the same origin so they cannot disagree about which host,
 * scheme or port is being addressed - a class of bug that is invisible until a run
 * authenticates against one host and then navigates to another.
 *
 * @param {object} options - Command options (`host`, `port`, `secure`, `prefix`).
 * @param {string} appId - Qlik Sense app ID.
 *
 * @returns {{appUrl: string, hubUrl: string, qpsUserPath: string}} The app and hub URLs, and the
 *     path of the proxy's session-user endpoint on the same virtual proxy. A path, not a URL: it is
 *     fetched from inside the signed-in page, and has to resolve against wherever the browser
 *     actually ended up, which need not be the host `--host` names.
 */
export const buildQseowAppUrls = (options, appId) => {
    const scheme = options.secure === 'true' || options.secure === true ? 'https://' : 'http://';

    // --port is the web port, distinct from --engineport (4747) and --qrsport
    // (4242). It was declared and parsed but never reached the URL, so a
    // server on a non-standard web port could not be reached at all.
    const origin = options.port
        ? `${scheme}${options.host}:${options.port}`
        : `${scheme}${options.host}`;

    // Normalised, not used raw: a prefix written as it appears in the browser
    // address bar ("/form") produced "https://host//form/sense/app/<id>", which
    // authenticates fine and then never renders, failing 90 seconds later on a
    // selector that says nothing about the prefix.
    const prefix = normalizeVirtualProxyPrefix(options.prefix);

    const prefixPath = prefix.length > 0 ? `/${prefix}` : '';

    return {
        appUrl: `${origin}${prefixPath}/sense/app/${appId}`,
        hubUrl: `${origin}${prefixPath}/hub`,
        qpsUserPath: `${prefixPath}/qps/user`,
    };
};

/**
 * The one host the browser may offer the running account's Windows credentials to, if any.
 *
 * Decided here, by the QSEoW session code, and handed to the launcher explicitly: only a
 * `--skip-login` run relies on Windows authentication, and only QSEoW has one. Every QSEoW browser
 * that may have to sign in launches through this.
 *
 * @param {object} options - Command options (`skipLogin`, `host`).
 *
 * @returns {string|undefined} `--host` with `--skip-login`, otherwise undefined.
 */
export const ambientAuthHostFor = (options) =>
    options.skipLogin === true ? options.host : undefined;

/**
 * The page operation timeout of a run.
 *
 * @param {object} options - Command options (`browserPageTimeout`, in seconds).
 *
 * @returns {number} The timeout in milliseconds, 90 seconds when none is set.
 */
export const qseowPageTimeout = (options) =>
    options.browserPageTimeout && options.browserPageTimeout > 0
        ? options.browserPageTimeout * 1000
        : 90000;

/**
 * How long the best-effort session-user lookup may take before it is given up on.
 *
 * Without a limit a proxy that holds the request open would stall every app until Puppeteer's
 * own protocol timeout - three minutes - for a fact the run does not need.
 */
export const QSEOW_SESSION_USER_TIMEOUT_MS = 5000;

/** What Chromium says when a server asks for Windows authentication the browser cannot complete. */
const INVALID_AUTH_CREDENTIALS = 'ERR_INVALID_AUTH_CREDENTIALS';

/**
 * Turns Chromium's `net::ERR_INVALID_AUTH_CREDENTIALS` into what an operator can act on.
 *
 * Chromium raises it when the server asks for Windows authentication and the browser cannot
 * complete it. Which advice applies depends on whether BSI was expecting Windows authentication
 * at all: without `--skip-login` the proxy was expected to serve its login form, and the fix is
 * usually a different proxy; with it, the account running BSI was refused.
 *
 * With `--login-method session` the browser carried a session cookie, so the proxy falling back
 * to Windows authentication means it did not take that cookie.
 *
 * @param {Error} err - The error from `page.goto`.
 * @param {string} appUrl - The URL that was being opened.
 * @param {object} options - Command options; `skipLogin` decides the advice, and the skipping
 *     options are named the way the operator gave them.
 * @param {string} [sessionCookieName] - With `--login-method session`, the cookie the session was
 *     handed to the browser under.
 *
 * @returns {Error} A `QseowError` explaining it, or `err` itself for any other failure.
 */
const explainNavigationError = (err, appUrl, options, sessionCookieName) => {
    if (!String(err?.message).includes(INVALID_AUTH_CREDENTIALS)) {
        return err;
    }

    const prefix = `QSEOW APP: the browser could not sign in at ${appUrl} (ERR_INVALID_AUTH_CREDENTIALS).`;

    if (sessionCookieName) {
        return new QseowError(
            `${prefix} The virtual proxy asked for Windows authentication, so it did not take the ` +
                `session Butler Sheet Icons made, from the ${sessionCookieName} cookie. Check that ` +
                'the virtual proxy given by --prefix is linked to the proxy on --host, and that its ' +
                `session cookie name in the QMC is ${sessionCookieName}.`,
            { cause: err }
        );
    }

    const { skipNamed, skipHint } = skipLoginWording(options);

    if (options.skipLogin === true) {
        return new QseowError(
            `${prefix} With ${skipNamed} the virtual proxy signs the browser in with Windows ` +
                `authentication, as the Windows account running Butler Sheet Icons ` +
                `(${currentAccount({ withDomain: true })}), and it was refused. Check that this account can open the ` +
                'app in Qlik Sense, and that it is the account you expect.',
            { cause: err }
        );
    }

    return new QseowError(
        `${prefix} The virtual proxy asked for Windows authentication instead of serving its ` +
            "login form. Qlik Sense decides this from the browser's User-Agent, and a browser on " +
            'Windows matches the default pattern. Use --prefix with a virtual proxy whose Windows ' +
            "authentication pattern does not match (the convention is 'Form'), or, if the Windows " +
            `account running Butler Sheet Icons can open the app in Qlik Sense, use ${skipHint}.`,
        { cause: err }
    );
};

/**
 * Whether an address is the one where a virtual proxy signs browsers in with Windows authentication.
 *
 * @param {string} address - The address, from `printableAddress`.
 *
 * @returns {boolean} `true` when it is.
 */
const asksForWindowsAuthentication = (address) =>
    URL.canParse(address) &&
    new URL(address).pathname.split('/').includes('internal_windows_authentication');

/**
 * Says what the page a navigation ended on actually is, when it is an HTTP error.
 *
 * `page.goto` throws for network failures but resolves for HTTP errors, so a 401 from the Windows
 * authentication leg, a 400 from a proxy that does not recognise the host name, or a 500 all arrive
 * as an ordinary page. None of them has a login form, so without this the `--skip-login` check
 * would read "no login form" as "signed in", and the form path would read it as "already signed
 * in". Facts first - the status and where the browser ended up - and only then the causes known to
 * produce that status, worded as possibilities.
 *
 * @param {object|null} response - What `page.goto` resolved to. Null when Puppeteer had none.
 * @param {object} context - What was being opened.
 * @param {string} context.appUrl - The URL that was requested.
 * @param {string} context.host - `--host`, for the host-name cause of a 400.
 * @param {boolean} context.skipLogin - Whether `--skip-login` is set.
 * @param {boolean} [context.session] - Whether `--login-method session` is set: the browser
 *     carried a session cookie, so a 401 or 403 means the proxy did not accept that session.
 * @param {string} [context.skipNamed] - The skipping options as the operator gave them, from
 *     `skipLoginWording`.
 * @param {string} [context.skipHint] - What a run that did not skip the login page is pointed at,
 *     from `skipLoginWording`.
 *
 * @returns {string|null} A description of the failure, or null when the page is not an HTTP error.
 */
export const describeHttpFailure = (
    response,
    {
        appUrl,
        host,
        skipLogin,
        session = false,
        skipNamed = '--skip-login',
        skipHint = '--skip-login',
    }
) => {
    if (!response || response.ok()) {
        return null;
    }

    const status = response.status();
    const statusText = response.statusText();
    const requested = printableAddress(appUrl);
    const endedAt = response.url() ? printableAddress(response.url()) : requested;

    const httpStatus = [status, statusText].filter(Boolean).join(' ');
    const elsewhere = endedAt === requested ? '' : ` at ${endedAt}`;

    const facts =
        `opening ${appUrl} ended on HTTP ${httpStatus}${elsewhere} - ` +
        'not the app, and not a login page.';

    if ((status === 401 || status === 403) && session) {
        return (
            `${facts} The virtual proxy did not accept the session Butler Sheet Icons made for ` +
            'the logon user. Check that the virtual proxy given by --prefix is linked to the proxy ' +
            'on --host, and that the user may open Qlik Sense.'
        );
    }

    if (status === 401 || status === 403) {
        if (skipLogin) {
            return (
                `${facts} With ${skipNamed} the virtual proxy signs the browser in with Windows ` +
                'authentication, as the Windows account running Butler Sheet Icons ' +
                `(${currentAccount({ withDomain: true })}), and it was not accepted. Check that ` +
                'this account can open the app in Qlik Sense, and that it is the account you expect.'
            );
        }

        const refusal = asksForWindowsAuthentication(endedAt)
            ? 'The virtual proxy asked for Windows authentication instead of serving its login form. Use'
            : 'The virtual proxy refused the browser before showing any login form. If it uses Windows authentication, use';

        return (
            `${facts} ${refusal} --prefix with a virtual proxy that serves its login form, or ` +
            `${skipHint} if the Windows account running Butler Sheet Icons can open the app in Qlik Sense.`
        );
    }

    if (status === 400) {
        return (
            `${facts} One known cause: Qlik Sense answers 400 when the host name in the address ` +
            `("${host}", from --host) is not in the virtual proxy's host allow list. Compare --host ` +
            "with that list in the QMC, or with the name on the server's certificate."
        );
    }

    return `${facts} Check that the app opens in a browser on this machine, at the same address.`;
};

/**
 * Asks the proxy who the browser is signed in as.
 *
 * With `--skip-login` that identity is decided by Windows authentication, not by any option BSI
 * was given, and it decides what the thumbnails show: section access filters the data per user.
 * So it is worth stating, and the proxy session is the authority on it.
 *
 * Best effort: a proxy that does not answer, answers slowly, or answers in a shape not seen before
 * costs the run at most `timeoutMs` - the caller falls back to naming the mechanism instead of the
 * user. The body is not logged, because it carries the session id.
 *
 * The path is resolved by the page, against wherever the browser actually is, so the request is
 * same-origin and carries the session cookie even when the proxy moved the browser to a host name
 * other than the one `--host` gave.
 *
 * @param {object} page - Puppeteer page, signed in.
 * @param {string} qpsUserPath - Path of the proxy's `/qps/user` endpoint, from `buildQseowAppUrls`.
 * @param {number} [timeoutMs] - How long to wait for the answer.
 *
 * @returns {Promise<string|null>} `DIRECTORY\userid`, or null when it could not be read.
 */
export const readQseowSessionUser = async (
    page,
    qpsUserPath,
    timeoutMs = QSEOW_SESSION_USER_TIMEOUT_MS
) => {
    const user = await readQseowSessionUserParts(page, qpsUserPath, timeoutMs);

    return user ? `${user.userDirectory}\\${user.userId}` : null;
};

/**
 * The same question as {@link readQseowSessionUser}, answered as its two parts.
 *
 * The owner change needs the directory and the id separately, to find the user in QRS (issue
 * #1209); splitting the joined form back apart would only be guessing where one ends.
 *
 * @param {object} page - Puppeteer page, signed in.
 * @param {string} qpsUserPath - Path of the proxy's `/qps/user` endpoint, from `buildQseowAppUrls`.
 * @param {number} [timeoutMs] - How long to wait for the answer.
 *
 * @returns {Promise<{userDirectory: string, userId: string}|null>} The session user, or null when
 *     it could not be read.
 */
export const readQseowSessionUserParts = async (
    page,
    qpsUserPath,
    timeoutMs = QSEOW_SESSION_USER_TIMEOUT_MS
) => userPartsOf(await askWhoIsSignedIn(page, qpsUserPath, timeoutMs), qpsUserPath);

/**
 * Asks the proxy's `/qps/user` about the browser's session. Never throws.
 *
 * @param {object} page - Puppeteer page.
 * @param {string} qpsUserPath - Path of the endpoint, from `buildQseowAppUrls`.
 * @param {number} timeoutMs - How long to wait for the answer.
 *
 * @returns {Promise<object|null>} The answer, or null when there was none. It carries the session id
 *     of a live session, so it must not be logged.
 */
const askWhoIsSignedIn = async (page, qpsUserPath, timeoutMs) => {
    try {
        return await page.evaluate(
            async (path, limit) => {
                const response = await fetch(path, {
                    credentials: 'same-origin',
                    signal: AbortSignal.timeout(limit),
                });

                return response.ok ? response.json() : null;
            },
            qpsUserPath,
            timeoutMs
        );
    } catch (err) {
        logger.debug(
            `QSEOW APP: could not read the session user from ${qpsUserPath}: ${err.message}`
        );
        return null;
    }
};

/**
 * Takes the user out of an answer from `/qps/user`.
 *
 * @param {object|null} answer - From {@link askWhoIsSignedIn}.
 * @param {string} qpsUserPath - The path it came from, for the debug line.
 *
 * @returns {{userDirectory: string, userId: string}|null} The user, or null when it names none.
 */
const userPartsOf = (answer, qpsUserPath) => {
    if (answer?.userDirectory && answer?.userId) {
        return { userDirectory: answer.userDirectory, userId: answer.userId };
    }

    logger.debug(
        `QSEOW APP: ${qpsUserPath} did not name a session user (fields: ${Object.keys(answer ?? {}).join(', ') || 'none'}).`
    );
    return null;
};

/**
 * Opens a page sized and timed the way every QSEoW page is.
 *
 * @param {object} browser - Puppeteer browser instance.
 * @param {number} pageTimeout - Page operation timeout in milliseconds.
 *
 * @returns {Promise<object>} The page.
 */
const newAppPage = async (browser, pageTimeout) => {
    const page = await browser.newPage();

    // A starting size only: the capture changes the height once the sheet has loaded, so the
    // sheet part it screenshots comes out 3:2 like the hub's thumbnail box (#1246).
    await page.setViewport({
        width: CAPTURE_VIEWPORT.width,
        height: CAPTURE_VIEWPORT.height,
        deviceScaleFactor: 1,
    });

    // Set default timeout for all page operations to 90 seconds
    // https://stackoverflow.com/questions/52163547/node-js-puppeteer-how-to-set-navigation-timeout
    await page.setDefaultTimeout(pageTimeout);

    await watchForTooManySessions(page, logger);

    return page;
};

/**
 * Gets ready to record what the browser shows if an app cannot be opened, for both ways to open one.
 * See `prepareOpeningEvidence`.
 *
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} params - What is being opened.
 * @param {string} params.appUrl - The app's address.
 * @param {string} params.imgDir - Root image directory.
 * @param {string} params.loginPagePrefix - Basename stem for the login screenshots, which tells
 *     whether the app is opened for its sheets or for the overview afterwards.
 *
 * @returns {object} The context for `keepEvidenceOfFailure`.
 */
const evidenceOfOpening = (appId, { appUrl, imgDir, loginPagePrefix }) =>
    prepareOpeningEvidence({
        appImageDir: `${imgDir}/qseow/${appId}`,
        loginPagePrefix,
        askedFor: appUrl,
        loginSelectors: QSEOW_LOGIN_FORM,
        logPrefix: 'QSEOW APP',
        logger,
    });

/**
 * Opens a URL in a browser that already carries a Qlik Sense session cookie, and checks the page
 * is signed in as the logon user (`--login-method session`, issue #1259).
 *
 * @param {object} page - Puppeteer page, with the session cookie set.
 * @param {object} options - Command options.
 * @param {object} params - What to open and how.
 * @param {string} params.appUrl - URL to open: the app, or the hub.
 * @param {string} params.qpsUserPath - Path of the proxy's `/qps/user`, from `buildQseowAppUrls`.
 * @param {number} params.pageTimeout - Navigation timeout in milliseconds.
 * @param {string} [params.screenshotPath] - Where to save what the page looked like, if anywhere.
 * @param {string} params.cookieName - The session cookie's name, for the messages.
 * @param {{response?: object|null}} [params.seen] - Where to note what the page answered.
 *
 * @returns {Promise<string>} `DIRECTORY\userid` the page is signed in as.
 *
 * @throws {QseowError} When the page is not signed in as that user.
 */
const openWithQpsSession = async (
    page,
    options,
    { appUrl, qpsUserPath, pageTimeout, screenshotPath, cookieName, seen = {} }
) => {
    try {
        seen.response = await openPage(page, appUrl, pageTimeout);
    } catch (err) {
        throw explainNavigationError(err, appUrl, options, cookieName);
    }

    await sleep(options.pagewait * 1000);
    if (screenshotPath) {
        await page.screenshot({ path: screenshotPath });
    }

    return assertQpsSessionSignedIn(page, {
        options,
        cookieName,
        httpFailure: describeHttpFailure(seen.response, {
            appUrl,
            host: options.host,
            skipLogin: false,
            session: true,
        }),
        loginSelectors: QSEOW_LOGIN_FORM,
        // The navigation timeout, not the lookup's usual 5 s: here the answer decides whether the
        // app is processed at all, so a slow proxy must not fail a session that worked.
        readSessionUser: () => readQseowSessionUserParts(page, qpsUserPath, pageTimeout),
        logPrefix: 'QSEOW APP',
    });
};

/**
 * Opens a page, signs in to the QSEoW web UI and leaves the browser sitting on the
 * app overview.
 *
 * The one sign-in of a run goes through this, and so does every sign-in that replaces it when the
 * session is lost or refused (`qseow-run-session.js`, issue #1312). An app opened with the session
 * the run already has goes through {@link openQseowAppWithSession} instead.
 *
 * `loginPagePrefix` names the two login screenshots. The page an app's sheets are captured from and
 * the one its overview is captured from after the update must use different prefixes - reusing
 * `loginpage` for both would have a sign-in made for the second silently overwrite the evidence
 * from the first, which is exactly the material an operator needs when diagnosing a failed run.
 *
 * @param {object} browser - Puppeteer browser instance.
 * @param {object} options - Command options.
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} params - Capture parameters.
 * @param {string} params.imgDir - Root image directory.
 * @param {number} params.pageTimeout - Page operation timeout in milliseconds.
 * @param {string} params.loginPagePrefix - Basename stem for the login screenshots.
 *
 * With `--skip-login` nothing is typed: the virtual proxy is expected to sign the browser in by
 * itself - Windows authentication, as the account running BSI - and the page is asserted to be past
 * the login form instead.
 *
 * With `--login-method session` nothing is typed either: a Qlik Sense session is made for the logon
 * user through the proxy API and its cookie set before the page opens (issue #1259). The returned
 * `qpsSession` is then the caller's to end, on every way out; if this function fails after making
 * it, it has ended it already.
 *
 * @returns {Promise<{page: object, appUrl: string, hubUrl: string, qpsUserPath: string, loginSkipped: boolean, qpsSession?: object, sessionUser?: string}>}
 *     The signed-in page, whether login was skipped so the caller can report it, and with
 *     `--login-method session` the session's handle and who the page is signed in as.
 */
export const openQseowAppOverviewPage = async (
    browser,
    options,
    appId,
    { imgDir, pageTimeout, loginPagePrefix }
) => {
    const page = await newAppPage(browser, pageTimeout);

    const { appUrl, hubUrl, qpsUserPath } = buildQseowAppUrls(options, appId);

    logger.debug(`App URL: ${appUrl}`);
    logger.debug(`Hub URL: ${hubUrl}`);

    // Before the session is made: when that fails nothing has been opened, so there is no page to
    // record, and a picture from an earlier run must not stay behind.
    const evidence = evidenceOfOpening(appId, { appUrl, imgDir, loginPagePrefix });
    const qpsSession =
        options.loginMethod === QSEOW_SESSION_LOGIN_METHOD
            ? await startQpsSessionSignIn(page, options)
            : null;

    const opening = keepEvidenceOfFailure(page, evidence, async (seen) => {
        // `skipLogin`, never `skiplogin` - see issue #890.
        const skipLogin = options.skipLogin === true;
        const { skipNamed, skipHint } = skipLoginWording(options);

        if (qpsSession) {
            const signedIn = await openWithQpsSession(page, options, {
                appUrl,
                qpsUserPath,
                pageTimeout,
                screenshotPath: `${imgDir}/qseow/${appId}/${loginPagePrefix}-1.png`,
                cookieName: qpsSession.cookieName,
                seen,
            });

            return {
                page,
                appUrl,
                hubUrl,
                qpsUserPath,
                loginSkipped: false,
                qpsSession,
                sessionUser: signedIn,
            };
        }

        try {
            seen.response = await openPage(page, appUrl, pageTimeout);
        } catch (err) {
            throw explainNavigationError(err, appUrl, options);
        }

        await sleep(options.pagewait * 1000);
        await page.screenshot({ path: `${imgDir}/qseow/${appId}/${loginPagePrefix}-1.png` });

        const httpFailure = describeHttpFailure(seen.response, {
            appUrl,
            host: options.host,
            skipLogin,
            skipNamed,
            skipHint,
        });

        if (skipLogin) {
            // Skipped, not proven - the same reasoning as the Cloud twin. The virtual proxy was
            // expected to sign the browser in by itself. An HTTP error page has no login form either,
            // so the status is checked first: "no form" must not be read as "signed in" when the page
            // is a 401 from the Windows authentication leg.
            if (httpFailure) {
                throw new QseowError(`QSEOW APP: not signed in with ${skipNamed}: ${httpFailure}`);
            }

            // If the proxy served its login form instead, BSI would otherwise photograph that form
            // once per sheet and report success.
            await assertAuthenticated(page, {
                selectors: QSEOW_LOGIN_FORM,
                logPrefix: 'QSEOW APP',
                ErrorClass: QseowError,
                logger,
                situation: `opening the app with ${skipNamed}`,
                remedy:
                    'The virtual proxy served its login form instead of signing the browser in. Its ' +
                    "Windows authentication pattern does not match this browser's User-Agent, or it " +
                    'is not set up for Windows authentication. Use --prefix with a virtual proxy that ' +
                    `signs Windows users in, or drop ${skipNamed} and supply credentials.`,
            });

            return { page, appUrl, hubUrl, qpsUserPath, loginSkipped: true };
        }

        // Not gated on the status on this path: the login form is what decides whether a form login
        // can proceed, and gating on the status as well would stake every working run on which status
        // a given Sense release gives its login page. The status only matters when the form is
        // missing, so it is handed over for that message.
        await formLogin(page, {
            selectors: QSEOW_LOGIN_FORM,
            username: `${options.logonuserdir}\\${options.logonuserid}`,
            password: options.logonpwd,
            pagewait: options.pagewait,
            pageTimeout,
            screenshotPath: `${imgDir}/qseow/${appId}/${loginPagePrefix}-2.png`,
            logPrefix: 'QSEOW APP',
            ErrorClass: QseowError,
            logger,
            seen,
            pageFailure: httpFailure,
            noFormRemedy:
                'If that page is the app itself, the browser is already signed in - a virtual proxy ' +
                `using Windows authentication does that - and ${skipHint}, without --logonuserdir, ` +
                '--logonuserid and --logonpwd, is how to run against it.',
        });

        return { page, appUrl, hubUrl, qpsUserPath, loginSkipped: false };
    });

    try {
        return await opening;
    } catch (err) {
        // The caller only learns of the session from the return value, so a failure here would strand
        // it. Ended once the page has been recorded: without its session the page is another one.
        await qpsSession?.end();
        throw err;
    }
};

/**
 * Opens an app in a new browser with the session the run already has, instead of signing in again
 * (issue #1312).
 *
 * The session is the cookies the run's sign-in left behind, set before anything is opened. Nothing
 * is typed, and no login screenshot is taken.
 *
 * A session can be gone by the time it is used: somebody signed the same user out in the hub, or the
 * proxy service was restarted. That is not a failure of the app, so it is returned rather than
 * thrown, and the caller signs in once more. Everything else that goes wrong - a timeout, a 400 or a
 * 500 - says nothing about the session and fails the app, as it always has. Only then is it recorded
 * what the browser was showing (issue #1034).
 *
 * @param {object} browser - Puppeteer browser instance, with nothing opened in it yet.
 * @param {object} options - Command options.
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} params - What to open it with.
 * @param {string} params.imgDir - Root image directory.
 * @param {string} params.loginPagePrefix - Basename stem for login screenshots. None is taken here: it
 *     tells whether the app is opened for its sheets or for the overview afterwards.
 * @param {number} params.pageTimeout - Page operation timeout in milliseconds.
 * @param {object[]} params.cookies - The run's cookies, as Puppeteer returned them.
 * @param {string} [params.expectedUser] - `DIRECTORY\userid` the session belongs to, when known. A
 *     proxy that signs browsers in by itself can put another user in its place.
 *
 * @returns {Promise<{page: object, appUrl: string, hubUrl: string, qpsUserPath: string}|{goneBecause: string}>}
 *     The page, or why the session can no longer be used.
 *
 * @throws {Error} When the app could not be opened for another reason.
 */
export const openQseowAppWithSession = async (
    browser,
    options,
    appId,
    { imgDir, loginPagePrefix, pageTimeout, cookies, expectedUser }
) => {
    await browser.setCookie(...cookies);

    const page = await newAppPage(browser, pageTimeout);
    const { appUrl, hubUrl, qpsUserPath } = buildQseowAppUrls(options, appId);

    const evidence = evidenceOfOpening(appId, { appUrl, imgDir, loginPagePrefix });

    // A session that is gone is returned, not thrown, so nothing is recorded for it: the caller signs
    // in and opens the app again.
    return keepEvidenceOfFailure(page, evidence, async (seen) => {
        try {
            seen.response = await openPage(page, appUrl, pageTimeout);
        } catch (err) {
            if (String(err?.message).includes(INVALID_AUTH_CREDENTIALS)) {
                return { goneBecause: 'the virtual proxy asked for Windows authentication' };
            }
            throw err;
        }

        await sleep(options.pagewait * 1000);

        const { response } = seen;
        const status = response && !response.ok() ? response.status() : null;
        if (status === 401 || status === 403) {
            return { goneBecause: `the virtual proxy answered HTTP ${status}` };
        }

        // Before the status is judged: a login page may come with an error status, as at the sign-in.
        if ((await page.$(QSEOW_LOGIN_FORM.username)) !== null) {
            return { goneBecause: 'the virtual proxy served its login form' };
        }

        const httpFailure = describeHttpFailure(response, {
            appUrl,
            host: options.host,
            skipLogin: options.skipLogin === true,
        });
        if (httpFailure) {
            throw new QseowError(`QSEOW APP: could not open the app: ${httpFailure}`);
        }

        // The page's own timeout when the user has to be known, as in `openWithQpsSession`: no answer
        // then counts as gone, and a slow proxy must not cost the run a sign-in.
        const mustNameUser = options.loginMethod === QSEOW_SESSION_LOGIN_METHOD;
        const answer = await askWhoIsSignedIn(
            page,
            qpsUserPath,
            mustNameUser ? pageTimeout : QSEOW_SESSION_USER_TIMEOUT_MS
        );
        if (answer?.session === 'inactive') {
            return { goneBecause: 'the virtual proxy says it is not active' };
        }

        const user = userPartsOf(answer, qpsUserPath);
        if (mustNameUser && !user) {
            return { goneBecause: 'the virtual proxy does not say who is signed in' };
        }
        if (
            user &&
            expectedUser &&
            `${user.userDirectory}\\${user.userId}`.toLowerCase() !== expectedUser.toLowerCase()
        ) {
            return { goneBecause: 'the virtual proxy signed the browser in as another user' };
        }

        return { page, appUrl, hubUrl, qpsUserPath };
    });
};

/**
 * Captures the app overview once the run's thumbnails are already in place.
 *
 * This runs in its own browser because the one the sheets were captured in has closed by the time
 * the thumbnails exist: uploading to the content library and pointing the sheets at those images
 * both happen after that browser is gone. It uses the run's session, so it costs no sign-in (issue
 * #1312).
 *
 * @param {string} appId - Qlik Sense app ID.
 * @param {object} params - Capture parameters.
 * @param {string} params.imgDir - Root image directory.
 * @param {object} params.runSession - The run's session, from `createQseowRunSession`.
 *
 * @returns {Promise<string>} Path of the written screenshot.
 */
export const captureQseowOverviewAfter = async (appId, { imgDir, runSession }) => {
    const imagePath = `${imgDir}/qseow/${appId}/overview-after.png`;

    // Cleared before the attempt, not after a failure: this capture is allowed to fail
    // without failing the run, and the run has already overwritten overview-before.png.
    // A leftover after-image from a previous run would pair a fresh before with a stale
    // after, which reads as one run's evidence and is not.
    removeStaleImage(imagePath);

    // Never waits for a free session: the thumbnails are in place already, and this picture is not
    // worth minutes of waiting.
    const opened = await runSession.openApp(appId, {
        imgDir,
        loginPagePrefix: 'loginpage-after',
        waitForSession: false,
    });

    try {
        // Before the screenshot: a picture of an error is not the app's overview (issue #1165).
        await assertNoSenseErrorDialog(opened.page, {
            insteadOf: 'the app',
            ErrorClass: QseowError,
            logger,
        });

        await opened.page.screenshot({ path: imagePath });
    } finally {
        await runSession.closeApp(opened);
    }

    return imagePath;
};

/**
 * Signs in on the hub, before the first app, to learn which account the virtual proxy signs the
 * browser in as (issue #1209).
 *
 * `--change-app-owner` makes the browser login user each app's owner while the app is processed.
 * With `--skip-login` that account is chosen by Windows authentication, not by any option, and it
 * has to be known before anything is changed: by the time an app's own page has signed in, the
 * app is already open. A browser that cannot sign in stops the run here, before any owner has
 * changed.
 *
 * The session it makes is the run's: the apps are opened with it (issue #1312).
 *
 * Strict where {@link readQseowSessionUser} is lenient: there the answer only names the account in
 * the log, here it decides who the apps are handed to, so not knowing it is a failure.
 *
 * @param {object} browser - Puppeteer browser instance, with nothing opened in it yet.
 * @param {object} options - Command options; `skipLogin` is expected to be set.
 *
 * @returns {Promise<{userDirectory: string, userId: string}>} The account the browser signs in as.
 *
 * @throws {QseowError} When the browser cannot sign in, or the proxy does not say who it signed in.
 */
export const signInOnQseowHub = async (browser, options) => {
    const pageTimeout = qseowPageTimeout(options);
    const skipLogin = options.skipLogin === true;
    const { skipNamed, skipHint } = skipLoginWording(options);

    // An app URL is not wanted here - no app has been chosen to open - so the hub is where the
    // browser signs in; the proxy asks for credentials on the hub exactly as on an app.
    const { hubUrl, qpsUserPath } = buildQseowAppUrls(options, '');

    const page = await browser.newPage();
    await page.setDefaultTimeout(pageTimeout);

    let response;
    try {
        response = await openPage(page, hubUrl, pageTimeout);
    } catch (err) {
        throw explainNavigationError(err, hubUrl, options);
    }

    const httpFailure = describeHttpFailure(response, {
        appUrl: hubUrl,
        host: options.host,
        skipLogin,
        skipNamed,
        skipHint,
    });
    if (httpFailure) {
        throw new QseowError(`QSEOW: could not sign in to find the app owner: ${httpFailure}`);
    }

    await assertAuthenticated(page, {
        selectors: QSEOW_LOGIN_FORM,
        logPrefix: 'QSEOW',
        ErrorClass: QseowError,
        logger,
        situation: `opening the hub with ${skipNamed}, to find out who should own the apps`,
        remedy:
            'The virtual proxy served its login form instead of signing the browser in, so ' +
            `${skipNamed} cannot work with it. Use --prefix with a virtual proxy that signs ` +
            `Windows users in, or drop ${skipNamed} and supply credentials.`,
    });

    const user = await readQseowSessionUserParts(page, qpsUserPath);
    if (!user) {
        throw new QseowError(
            `QSEOW: signed in, but ${qpsUserPath} did not say as whom, so --change-app-owner ` +
                'cannot tell which account should own the apps.'
        );
    }

    return user;
};
