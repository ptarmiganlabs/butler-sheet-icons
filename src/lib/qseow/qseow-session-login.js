import crypto from 'node:crypto';

import { logger } from '../../globals.js';
import { CertError, QseowError } from '../util/errors.js';
import { describeWithCauses } from '../util/log-error.js';
import { isInterrupted, registerInterruptAction } from '../util/interrupt.js';
import { readSenseErrorDialog } from '../util/sense-error-dialog.js';
import { normalizeVirtualProxyPrefix } from './qseow-prefix.js';
import {
    AMBIGUOUS_VIRTUAL_PROXY,
    QPS_CALL_STOPPED,
    QSEOW_DEFAULT_QPS_PORT,
    QSEOW_HEADER_AUTH_METHODS,
    createQpsSession,
    deleteQpsSession,
    describeVirtualProxyAuthMethod,
    isQpsApiUnreachable,
    qpsSessionCookieName,
    readVirtualProxySessionConfig,
} from './qseow-qps-session.js';

/**
 * The `session` browser-authentication strategy for QSEoW (issue #1259).
 *
 * The form strategy types a password into the virtual proxy's login page. This one needs no
 * password: it asks the proxy service's session API, with the client certificate BSI already
 * uses for QRS and the engine, to make a session for `--logonuserdir`/`--logonuserid`, and hands
 * the browser that session's cookie before it opens anything.
 *
 * Three steps, the way every strategy of #1087 ends:
 *
 * 1. {@link startQpsSessionSignIn} - read the virtual proxy from QRS, refuse one that
 *    authenticates by header, make the session with a fresh random id, set its cookie.
 * 2. {@link assertQpsSessionSignedIn} - once the page is open, check that it is signed in, as
 *    that user, and not on a login, error or "no access pass" page.
 * 3. The handle's `end()` - end that session, and only that one, by its id. BSI made it, so it
 *    always knows the id, and the fallback to `DELETE /qps/user` - which ends every session the
 *    user has on the virtual proxy - is never used.
 *
 * Whoever holds the client certificate can do this for any user with an access pass. That is no
 * new power: the same certificate already lets BSI make any user an app's owner through QRS. It
 * is worth knowing all the same, and the doc page says so.
 *
 * The session id is the session: anyone holding it is signed in as the user. So it is kept in a
 * closure, never on an object that could be logged or serialised, and no message names it.
 */

/** The `--login-method` value that selects this strategy. */
export const QSEOW_SESSION_LOGIN_METHOD = 'session';

/** How long ending the session may take on an interrupted run, inside the shutdown watchdog. */
const INTERRUPTED_END_TIMEOUT_MS = 5000;

/**
 * Names a virtual proxy the way an administrator finds it in the QMC.
 *
 * @param {string} prefix - Normalised prefix.
 *
 * @returns {string} E.g. `virtual proxy "form"`.
 */
const proxyLabel = (prefix) =>
    prefix ? `virtual proxy "${prefix}"` : 'the default virtual proxy (no prefix)';

/**
 * Whether the browser talks HTTPS to the proxy, read the way `buildQseowAppUrls` reads it.
 *
 * @param {object} options - Command options.
 *
 * @returns {boolean} `true` for HTTPS.
 */
const isSecure = (options) => options.secure === true || options.secure === 'true';

/**
 * The user the session is made for, as `DIRECTORY\userid`.
 *
 * @param {object} options - Command options.
 *
 * @returns {string} The user.
 */
const sessionUserLabel = (options) => `${options.logonuserdir}\\${options.logonuserid}`;

/**
 * Escapes a string for use as a literal inside a regular expression.
 *
 * @param {string} text - The literal.
 *
 * @returns {string} The escaped text.
 */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * The proxy's text for a status, with the session id taken out should the proxy echo it.
 *
 * @param {string|undefined} message - The proxy's text.
 * @param {string} sessionId - This run's session id.
 *
 * @returns {string} ` (text)`, or empty when there is none.
 */
const proxyDetail = (message, sessionId) =>
    message
        ? ` (${message.replace(new RegExp(escapeRegExp(sessionId), 'gi'), '[session id]')})`
        : '';

/**
 * Decides the session cookie's name, refusing a virtual proxy a session cannot get into.
 *
 * The name comes from the virtual proxy's `sessionCookieHeaderName` in QRS, or the
 * `X-Qlik-Session[-<prefix>]` convention when QRS has none or cannot be read - with a warning,
 * since a proxy whose cookie was renamed would then turn the browser away, which the check
 * after navigation reports.
 *
 * @param {object} options - Command options.
 *
 * @returns {Promise<string>} The cookie name, with `-HTTP` over plain HTTP.
 *
 * @throws {QseowError} When no virtual proxy has the prefix, or it authenticates by header.
 */
export const resolveQpsSessionCookieName = async (options) => {
    const prefix = normalizeVirtualProxyPrefix(options.prefix);
    const secure = isSecure(options);

    let config;
    try {
        config = await readVirtualProxySessionConfig(options);
    } catch (err) {
        if (err?.code === AMBIGUOUS_VIRTUAL_PROXY) {
            throw err;
        }

        const fallback = qpsSessionCookieName({ prefix, secure });
        logger.warn(
            `QSEOW: Could not read ${proxyLabel(prefix)} from QRS, to find its session cookie name and authentication method: ${describeWithCauses(err)}. Using the conventional cookie name ${fallback}. If the browser is turned away, check that the API user may read virtual proxies in QRS.`
        );
        return fallback;
    }

    if (!config.found) {
        throw new QseowError(
            `QSEOW: No virtual proxy in QRS has the prefix "${prefix}" (from --prefix), so there is no proxy to make a session for. Check --prefix against the virtual proxies in the QMC.`
        );
    }

    if (QSEOW_HEADER_AUTH_METHODS.includes(config.authenticationMethod)) {
        throw new QseowError(
            `QSEOW: ${proxyLabel(prefix)} authenticates with ${describeVirtualProxyAuthMethod(config.authenticationMethod)}, which wants its header on every request, so a session made through the proxy API cannot sign the browser in there. Use --prefix with a virtual proxy that uses ticket, JWT or another method, or use --login-method form.`
        );
    }

    return qpsSessionCookieName({ configuredName: config.sessionCookieHeaderName, prefix, secure });
};

/** The cookie name of each run, keyed on its options object, which every sign-in of it shares. */
const cookieNamesByRun = new WeakMap();

/**
 * {@link resolveQpsSessionCookieName}, once per run.
 *
 * The prefix and the virtual proxy cannot change during a run, and a run whose sign-in fails, or
 * whose session is lost, signs in again for the next app (issue #1312). Read once, a QRS that cannot
 * be read warns once rather than once per sign-in, and a refused virtual proxy is refused with the
 * same message for each app.
 *
 * @param {object} options - Command options, the run's own object.
 *
 * @returns {Promise<string>} The cookie name.
 */
const cookieNameForRun = (options) => {
    if (!cookieNamesByRun.has(options)) {
        cookieNamesByRun.set(options, resolveQpsSessionCookieName(options));
    }
    return cookieNamesByRun.get(options);
};

/**
 * Error codes that mean no request reached the proxy API.
 *
 * A connection that never opened, and a TLS handshake that failed to verify the server's
 * certificate: a request is only written once the handshake has succeeded. A timeout is not one
 * of them, since it can come after the request was sent, and neither is a reset; a timeout or a
 * stop says itself whether the connection had opened (`connected`).
 */
const NOTHING_SENT_CODES = new Set([
    'ECONNREFUSED',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/**
 * Tells whether a failed create provably sent nothing, so the proxy cannot have made a session.
 *
 * @param {unknown} err - What the create threw.
 *
 * @returns {boolean} `true` for an unreadable certificate, a connection that never opened -
 *     refused, or timed out or stopped before the handshake finished - or a server certificate
 *     that failed verification.
 */
const nothingWasSent = (err) =>
    err instanceof CertError ||
    err?.connected === false ||
    NOTHING_SENT_CODES.has(err?.code) ||
    NOTHING_SENT_CODES.has(err?.cause?.code);

/**
 * What to tell the operator when the create call failed without an answer.
 *
 * A port that refuses connections or has no route to it is a network fix. A proxy that took the
 * request and did not answer in time is not: sending the operator to the firewall then costs
 * them time for nothing.
 *
 * @param {unknown} err - What the create threw.
 * @param {number|string} qpsport - The QPS API port.
 *
 * @returns {string} The remedy, with a leading space, or empty.
 */
const createFailureRemedy = (err, qpsport) => {
    const code = err?.code ?? err?.cause?.code;
    if (code === QPS_CALL_STOPPED) {
        return ' The run was interrupted.';
    }
    if (code === 'ETIMEDOUT' && err?.connected !== false) {
        return ` The proxy API did not answer in time. If the Qlik Sense server is busy, run again; if port ${qpsport} is blocked rather than slow, allow this machine to reach it, or set --qpsport if the proxy API listens on another port.`;
    }
    if (isQpsApiUnreachable(err)) {
        return ` Allow this machine to reach port ${qpsport} on the Qlik Sense server, or set --qpsport if the proxy API listens on another port.`;
    }
    return '';
};

/**
 * Makes the session, sets its cookie in the browser, and returns a handle that ends it.
 *
 * Call before the first navigation. Once this returns, the caller owns the session and must end
 * it on every way out - success, failure, interrupt - with the handle's `end()`, which never
 * throws and is safe to call more than once. If anything fails after the session was made but
 * before this returns, it ends the session itself before rethrowing, so no path strands one.
 *
 * On an interrupted run the session is ended as soon as the signal arrives, not only when the
 * unwinding reaches the caller's `finally`: the shutdown watchdog can exit the process first.
 *
 * @param {object} page - Puppeteer page, not yet navigated.
 * @param {object} options - Command options.
 *
 * @returns {Promise<{cookieName: string, user: string, end: () => Promise<boolean>}>} The
 *     handle. `end()` resolves `true` when the session is known to be gone.
 *
 * @throws {QseowError} When the virtual proxy is refused, the session cannot be made, or its
 *     cookie cannot be set.
 */
export const startQpsSessionSignIn = async (page, options) => {
    const prefix = normalizeVirtualProxyPrefix(options.prefix);
    const qpsport = options.qpsport ?? QSEOW_DEFAULT_QPS_PORT;
    const endpoint = `${options.host}:${qpsport}`;
    const user = sessionUserLabel(options);
    const target = {
        host: options.host,
        qpsport,
        prefix,
        certfile: options.certfile,
        certkeyfile: options.certkeyfile,
        rejectUnauthorized: options.rejectUnauthorized,
    };

    const cookieName = await cookieNameForRun(options);

    // The id is made here, before the proxy is asked, so that a create which times out, is
    // reset after it was sent, or is stopped by an interrupt can still be ended by that id: the
    // proxy may have made the session even though no answer came back.
    const sessionId = crypto.randomUUID();
    let ending = null;
    let unregisterInterrupt = () => {};

    /**
     * Ends the session by its id, once. Never throws.
     *
     * @param {number} [timeoutMs] - A shorter bound for the call, where the run cannot wait.
     *
     * @returns {Promise<boolean>} `true` when the session is known to be gone.
     */
    const endSession = (timeoutMs) => {
        if (ending) {
            return ending;
        }

        unregisterInterrupt();

        ending = (async () => {
            try {
                const result = await deleteQpsSession({
                    ...target,
                    sessionId,
                    ...(timeoutMs ? { timeoutMs } : {}),
                });

                if (result.status === 200) {
                    logger.verbose(
                        `QSEOW: Ended this run's Qlik Sense session for ${user} through the proxy API at ${endpoint}. Other sessions of the same user stay signed in.`
                    );
                    return true;
                }

                if (result.status === 404) {
                    logger.verbose(
                        `QSEOW: The Qlik Sense proxy API at ${endpoint} has no session with this run's id, so there was nothing to end.`
                    );
                    return true;
                }

                const detail = proxyDetail(result.message, sessionId);
                logger.warn(
                    `QSEOW: The Qlik Sense proxy API at ${endpoint} did not end this run's session for ${user}: HTTP ${result.status}${detail}. It stays until Qlik Sense times it out, which counts against the user's parallel-session limit. The user's other sessions were not touched.`
                );
            } catch (err) {
                logger.warn(
                    `QSEOW: Could not end this run's Qlik Sense session for ${user} through the proxy API at ${endpoint}: ${describeWithCauses(err)}. It stays until Qlik Sense times it out, which counts against the user's parallel-session limit. The user's other sessions were not touched.`
                );
            }

            return false;
        })();

        return ending;
    };

    const end = () => endSession(isInterrupted() ? INTERRUPTED_END_TIMEOUT_MS : undefined);

    // An interrupt while the create is in flight stops the create; its failure path below then
    // ends the session. Ending it from here as well would race the create: a delete that
    // reaches the proxy first finds nothing, and the session made after it would be left.
    const stopCreate = new AbortController();
    let creating = true;
    unregisterInterrupt = registerInterruptAction(() => {
        if (creating) {
            stopCreate.abort();
            return;
        }
        // Not awaited: the signal handler cannot wait, and `end()` never rejects.
        void end();
    });

    let created;
    try {
        created = await createQpsSession({
            ...target,
            userDirectory: options.logonuserdir,
            userId: options.logonuserid,
            sessionId,
            signal: stopCreate.signal,
        });
    } catch (err) {
        creating = false;
        if (nothingWasSent(err)) {
            // There is no session, and a delete would only fail the same way and warn about one.
            unregisterInterrupt();
        } else {
            // The request may have reached the proxy before the answer was lost, so the session
            // may exist. Ended by its id, which touches nothing else; a 404 means it was never
            // made.
            await endSession(INTERRUPTED_END_TIMEOUT_MS);
        }

        // No `cause`: an HTTP client error carries the request, and the request carries the id.
        throw new QseowError(
            `QSEOW APP: Could not make a Qlik Sense session for ${user} through the proxy API at ${endpoint}: ${describeWithCauses(err)}.${createFailureRemedy(err, qpsport)}`
        );
    }
    creating = false;

    if (created.status < 200 || created.status > 299) {
        const detail = proxyDetail(created.message, sessionId);
        if (created.status >= 500) {
            // A server error says nothing about whether the session was made before it failed.
            await endSession(INTERRUPTED_END_TIMEOUT_MS);
        } else {
            // Refused: no session was made, so there is nothing to end.
            unregisterInterrupt();
        }
        throw new QseowError(
            `QSEOW APP: The Qlik Sense proxy API at ${endpoint} did not make a session for ${user}: HTTP ${created.status}${detail}. Check that the client certificate is the one this Qlik Sense site trusts, and that ${proxyLabel(prefix)} is linked to the proxy on ${options.host}.`
        );
    }

    if (stopCreate.signal.aborted) {
        // The interrupt came while the create was in flight, and the proxy answered anyway. Its
        // action only stopped the call, so the session is ended here.
        await endSession(INTERRUPTED_END_TIMEOUT_MS);
        throw new QseowError(
            `QSEOW APP: The run was interrupted while a Qlik Sense session was being made for ${user}. The session has been ended again.`
        );
    }

    // From here on the session exists, and every path ends it: an interrupt through `end()`
    // above, everything else through the handle this returns.

    // Host-only (a domain without a leading dot), on `/`, so it reaches every path of every
    // virtual proxy on this host and nothing else. Secure over HTTPS, as the proxy's own is.
    try {
        await page.browserContext().setCookie({
            name: cookieName,
            value: sessionId,
            domain: options.host,
            path: '/',
            httpOnly: true,
            secure: isSecure(options),
        });
    } catch (err) {
        await end();
        throw new QseowError(
            `QSEOW APP: Made a Qlik Sense session for ${user}, but could not hand its cookie to the browser: ${describeWithCauses(err)}. The session has been ended again.`
        );
    }

    logger.verbose(
        `QSEOW: Made a Qlik Sense session for ${user} through the proxy API at ${endpoint}, cookie ${cookieName}.`
    );

    return { cookieName, user, end };
};

/**
 * The words Qlik Sense shows a user without an access pass.
 *
 * The hub's own message is "You cannot access Qlik Sense because you have no access pass." The
 * page is English in the browser BSI launches. Matched on "you have no access pass", not on
 * "no access pass" alone: the check reads the whole page, and an app that reports on licences
 * can well have a sheet called "Users with no access pass". On the app, only Qlik Sense's error
 * dialog is read: see {@link saysNoAccessPass}.
 */
const NO_ACCESS_PASS_PATTERN = /you have no access pass/i;

/**
 * Reads the visible text of the page, for the access-pass check.
 *
 * @param {object} page - Puppeteer page.
 *
 * @returns {Promise<string>} The text, or empty when it cannot be read.
 */
const pageText = async (page) => {
    try {
        // `globalThis.document`, as in `sheet-loading.js`: this runs inside the page.
        return String(await page.evaluate(() => globalThis.document.body?.innerText ?? ''));
    } catch {
        return '';
    }
};

/**
 * Whether the browser is still on an app, rather than sent somewhere else.
 *
 * @param {object} page - Puppeteer page.
 *
 * @returns {boolean} `true` when the page's URL path is an app's.
 */
const isOnApp = (page) => {
    try {
        // The path only: a hub address can carry the app's URL in its query or hash.
        return /\/sense\/app\//i.test(new URL(String(page.url?.() ?? '')).pathname);
    } catch {
        return false;
    }
};

/**
 * Whether Qlik Sense says that the user has no access pass.
 *
 * It says so in one of two places. Either it sends the browser away from the app, to a page with
 * the message, or it stays on the app and shows the message in its error dialog, as May 2026 does.
 * On the app only the dialog is read: the app's own text - the description, sheet titles - may
 * well mention access passes.
 *
 * @param {object} page - Puppeteer page, navigated.
 *
 * @returns {Promise<boolean>} `true` when the message is showing.
 */
const saysNoAccessPass = async (page) => {
    const text = isOnApp(page) ? await readSenseErrorDialog(page, logger) : await pageText(page);

    return NO_ACCESS_PASS_PATTERN.test(text ?? '');
};

/**
 * Checks, once the browser has opened the app or hub, that the session signed it in.
 *
 * In this order, each a different fix for the administrator:
 *
 * 1. The "no access pass" message: the session was accepted, but the user may not use Qlik Sense.
 *    Said as that, not left to surface later as a sheet that never rendered.
 * 2. An HTTP error page: the proxy turned the browser away.
 * 3. The login form: the proxy did not find the session in the cookie.
 * 4. `/qps/user` naming someone else, or no one: the session is not the one BSI made.
 *
 * @param {object} page - Puppeteer page, navigated.
 * @param {object} params - What the caller found out about the page.
 * @param {object} params.options - Command options.
 * @param {string} params.cookieName - The cookie the session was handed to the browser under.
 * @param {string|null} params.httpFailure - `describeHttpFailure`'s account of the navigation.
 * @param {object} params.loginSelectors - `{ username }` of the login form.
 * @param {Function} params.readSessionUser - `() => Promise<{userDirectory, userId}|null>`, the
 *     page's `/qps/user`.
 * @param {string} params.logPrefix - Log prefix, e.g. `'QSEOW APP'`.
 *
 * @returns {Promise<string>} `DIRECTORY\userid` the page is signed in as.
 *
 * @throws {QseowError} Naming which of the four it was.
 */
export const assertQpsSessionSignedIn = async (
    page,
    { options, cookieName, httpFailure, loginSelectors, readSessionUser, logPrefix }
) => {
    const user = sessionUserLabel(options);
    const prefix = normalizeVirtualProxyPrefix(options.prefix);
    const notSignedIn = `${logPrefix}: not signed in with --login-method session`;

    if (await saysNoAccessPass(page)) {
        throw new QseowError(
            `${notSignedIn}: the proxy accepted the session, but Qlik Sense says ${user} has no access pass. Give ${user} an access pass under License management in the QMC, or use a user who has one, then run again.`
        );
    }

    if (httpFailure) {
        throw new QseowError(`${notSignedIn}: ${httpFailure}`);
    }

    if ((await page.$(loginSelectors.username)) !== null) {
        throw new QseowError(
            `${notSignedIn}: the browser is on the login page, so ${proxyLabel(prefix)} did not find the session in the ${cookieName} cookie. Check that ${proxyLabel(prefix)} is linked to the proxy on ${options.host}, and that its session cookie name in the QMC is ${cookieName}.`
        );
    }

    const sessionUser = await readSessionUser();
    if (!sessionUser) {
        throw new QseowError(
            `${notSignedIn}: the page opened, but the proxy's /qps/user did not name a signed-in user, so the session was not accepted.`
        );
    }

    const signedInAs = `${sessionUser.userDirectory}\\${sessionUser.userId}`;
    if (signedInAs.toLowerCase() !== user.toLowerCase()) {
        throw new QseowError(
            `${notSignedIn}: the browser is signed in as ${signedInAs}, not as ${user}, the user the session was made for.`
        );
    }

    return signedInAs;
};
