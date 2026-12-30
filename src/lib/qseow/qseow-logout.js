import crypto from 'node:crypto';

import { logger, sleep } from '../../globals.js';
import { isInterrupted } from '../util/interrupt.js';
import { describeWithCauses } from '../util/log-error.js';
import { normalizeVirtualProxyPrefix } from './qseow-prefix.js';
import { CertError } from '../util/errors.js';
import {
    describeSenseRelease,
    isSenseReleaseUncertain,
    senseReleaseOf,
} from './qseow-sense-release.js';
import {
    QSEOW_DEFAULT_QPS_PORT,
    deleteQpsSession,
    findQpsSessionCookie,
    isQpsApiUnreachable,
} from './qseow-qps-session.js';

/** The stable selector for the Qlik Sense hub logout item. */
export const QSEOW_LOGOUT_BUTTON_SELECTOR =
    'xpath/.//*[@id="q-hub-menu-override"]//li[@tid="globalmenu-logout"]/span[2]';

/** Maximum time allowed for the browser-side QPS logout request. */
export const QSEOW_LOGOUT_API_TIMEOUT_MS = 30000;

const FALLBACK_SELECTOR_TIMEOUT = 15000;
const DEFAULT_PAGE_TIMEOUT = 90000;

/**
 * QPS API endpoints (`host:port`) found unreachable earlier in this run.
 *
 * A firewall that blocks 4243 blocks it for the whole run, and every session a run ends - its own,
 * and any that Qlik Sense refused or that was replaced (issue #1312) - would otherwise wait out the
 * API timeout again. So once a port is known to be unreachable, it is not tried again.
 *
 * Only an unreachable port is recorded (see `isQpsApiUnreachable`). A reset connection, a TLS
 * failure, a certificate that could not be read or an HTTP status other than 200 is about one
 * call, and skipping the rest of the run's attempts for it could sign the user out everywhere -
 * the very behaviour this step exists to avoid.
 */
const unreachableQpsApis = new Set();

/**
 * QPS API endpoints whose fallback has already been explained at `info` in this run.
 *
 * Separate from {@link unreachableQpsApis}: a failure that is retried on every logout, such as
 * a proxy answering 403, is still explained once rather than once per logout.
 */
const explainedQpsApis = new Set();

/**
 * Forgets what earlier logouts found out about the QPS API, so each test starts from a fresh
 * run.
 *
 * @returns {void}
 */
export const resetQpsSessionApiState = () => {
    unreachableQpsApis.clear();
    explainedQpsApis.clear();
};

/**
 * Says why this logout falls back to ending all of the user's sessions.
 *
 * At `info` the first time for an endpoint, so an administrator sees the reason and the cost
 * once; at `verbose` afterwards, so a run over many apps does not repeat it for every logout.
 *
 * @param {string} endpoint - QPS API `host:port`.
 * @param {string[]} lines - The explanation, one log line each, without the `QSEOW:` prefix.
 *
 * @returns {void}
 */
const explainFallback = (endpoint, lines) => {
    if (explainedQpsApis.has(endpoint)) {
        logger.verbose(`QSEOW: ${lines.join(' ')}`);
        return;
    }

    explainedQpsApis.add(endpoint);
    for (const line of lines) {
        logger.info(`QSEOW: ${line}`);
    }
};

/**
 * Collects what a logout needs from the command options.
 *
 * One builder rather than an object literal wherever a QSEoW browser session is logged out, so a
 * field the logout starts to need cannot reach one place and miss another.
 *
 * @param {object} options - Command options.
 * @param {object} session - Facts about the browser session being ended.
 * @param {string} session.hubUrl - URL of the Qlik Sense hub the session signed in to.
 * @param {number} session.pageTimeout - Navigation timeout in milliseconds.
 *
 * @returns {object} Options for {@link qseowLogout} and {@link qseowLogoutQuietly}.
 */
export const buildQseowLogoutOptions = (options, { hubUrl, pageTimeout }) => ({
    host: options.host,
    qpsport: options.qpsport,
    prefix: options.prefix,
    certfile: options.certfile,
    certkeyfile: options.certkeyfile,
    rejectUnauthorized: options.rejectUnauthorized,
    hubUrl,
    pageTimeout,
    pagewait: options.pagewait,
    senseRelease: senseReleaseOf(options),
});

/** What {@link endQseowSessionById} found out about the session it was asked to end. */
export const QSEOW_SESSION_END = Object.freeze({
    /** The proxy ended it. */
    ENDED: 'ended',
    /** The proxy has no session with that id: it had ended already. */
    GONE: 'gone',
    /** It could not be ended this way, and may still be there. */
    FAILED: 'failed',
});

/**
 * What it costs the logon user when a session is not ended by its id, but by the logout that comes
 * after it.
 *
 * The account is not named here. The run card already says who the logon user is, and an account
 * name read from the environment in this line is what CodeQL reports as clear-text logging of
 * sensitive data (PR #1260).
 */
export const QSEOW_FALLBACK_LOGOUT_CONSEQUENCE = `Logging out through the Qlik Sense proxy instead, which also signs the logon user out of their other Qlik Sense sessions on this virtual proxy.`;

/**
 * Ends one proxy session by its id, through the QPS API on 4243 (issue #1256).
 *
 * The browser-facing logout further down ends every session the logon user has on the virtual
 * proxy, so a run used to sign that person out of their own browser as well. This ends the one
 * session it is given and touches nothing else. It needs no browser, so it also works after a stop
 * has closed the browser (issue #1312).
 *
 * Never throws, and never logs the id: whoever has it can use the session.
 *
 * @param {object} options - Command options, or logout options from
 *     {@link buildQseowLogoutOptions}: where the QPS API is, and the client certificate.
 * @param {string} sessionId - The session's id, which is the value of its cookie.
 * @param {object} [how] - How to go about it.
 * @param {string} [how.consequence] - What the caller does next when this fails, for the log. With
 *     it, a failure is explained at `info` the first time in a run. Left out, the session is one
 *     the caller leaves alone after a failure, and that is only worth a `verbose` line.
 * @param {number} [how.timeoutMs] - A shorter bound for the call, where the run cannot wait.
 *
 * @returns {Promise<string>} One of {@link QSEOW_SESSION_END}.
 */
export const endQseowSessionById = async (options, sessionId, { consequence, timeoutMs } = {}) => {
    // Without these there is no way to reach the QPS API, so this step does not apply.
    if (!options.host || !options.certfile || !options.certkeyfile) {
        return QSEOW_SESSION_END.FAILED;
    }

    const qpsport = options.qpsport ?? QSEOW_DEFAULT_QPS_PORT;
    const endpoint = `${options.host}:${qpsport}`;

    /**
     * Says why the session was not ended, as loudly as the caller's next step deserves.
     *
     * @param {string} reason - What went wrong.
     * @param {string} [advice] - What an administrator can do about it.
     *
     * @returns {string} {@link QSEOW_SESSION_END}.FAILED, for the caller to return.
     */
    const failed = (reason, advice) => {
        if (consequence) {
            explainFallback(
                endpoint,
                advice ? [reason, consequence, advice] : [`${reason} ${consequence}`]
            );
        } else {
            logger.verbose(
                `QSEOW: ${reason} That session is left for Qlik Sense to time out. No other session was touched.`
            );
        }
        return QSEOW_SESSION_END.FAILED;
    };
    const reachAdvice = `To keep those sessions signed in, allow this machine to reach port ${qpsport} on the Qlik Sense server, or set --qpsport if the proxy API listens on another port.`;

    if (unreachableQpsApis.has(endpoint)) {
        return failed(
            `The Qlik Sense proxy API at ${endpoint} could not be reached earlier in this run.`,
            reachAdvice
        );
    }

    let result;
    try {
        result = await deleteQpsSession({
            host: options.host,
            qpsport,
            prefix: options.prefix,
            sessionId,
            certfile: options.certfile,
            certkeyfile: options.certkeyfile,
            rejectUnauthorized: options.rejectUnauthorized,
            ...(timeoutMs ? { timeoutMs } : {}),
        });
    } catch (err) {
        if (err instanceof CertError) {
            return failed(
                `Could not read the client certificate to end only this run's session through the Qlik Sense proxy API: ${describeWithCauses(err)}`,
                'Check that --certfile and --certkeyfile name readable files.'
            );
        }

        if (isQpsApiUnreachable(err)) {
            unreachableQpsApis.add(endpoint);
            return failed(
                `Could not reach the Qlik Sense proxy API at ${endpoint} to end only this run's session: ${describeWithCauses(err)}`,
                reachAdvice
            );
        }

        // Reached, but the call failed: a reset connection, a TLS failure. Tried again the next
        // time, since nothing says it will fail the same way.
        return failed(
            `The call to the Qlik Sense proxy API at ${endpoint} to end only this run's session failed: ${describeWithCauses(err)}`
        );
    }

    if (result.status === 200) {
        logger.verbose(
            `QSEOW: Ended this run's Qlik Sense session through the proxy API at ${endpoint}. Other sessions of the same user stay signed in.`
        );
        return QSEOW_SESSION_END.ENDED;
    }

    if (result.status === 404) {
        logger.verbose(
            `QSEOW: The Qlik Sense proxy API at ${endpoint} has no session with this run's id. It has most likely ended already.`
        );
        return QSEOW_SESSION_END.GONE;
    }

    // Not recorded as unreachable: a status is an answer about this call, and the next one asks
    // again.
    const detail = result.message
        ? ` (${result.message.replaceAll(sessionId, '[session id]')})`
        : '';
    return failed(
        `The Qlik Sense proxy API at ${endpoint} did not end this run's session: HTTP ${result.status}${detail}.`
    );
};

/**
 * Ends only this run's proxy session, reading its id from the browser's cookie (issue #1256).
 *
 * Returns `false` - never throws - whenever the session could not be ended this way, and the
 * caller then falls back to the logout that ends all of them. That fallback is no worse than
 * the behaviour before this function existed, and it is harmless when the session is already
 * gone: sent with a dead cookie, `DELETE /qps/user` answers 204 and touches nothing.
 *
 * @param {object} page - Puppeteer page holding the authenticated session.
 * @param {object} options - Logout options, as built by {@link buildQseowLogoutOptions}.
 *
 * @returns {Promise<boolean>} `true` when this run's session was ended and nothing else is
 *     needed.
 */
const endOwnSession = async (page, options) => {
    // Without these there is no way to reach the QPS API, so this step does not apply.
    if (!options.host || !options.certfile || !options.certkeyfile) {
        return false;
    }

    let cookies;
    try {
        cookies = await page.browserContext().cookies();
    } catch (err) {
        // The usual cause is an interrupted run whose browser is already closed. The fallback
        // below reports that case in its own words.
        logger.verbose(`QSEOW: Could not read the browser's cookies: ${describeWithCauses(err)}`);
        return false;
    }

    const sessionCookie = findQpsSessionCookie(cookies, options.prefix);
    if (!sessionCookie) {
        explainFallback(`${options.host}:${options.qpsport ?? QSEOW_DEFAULT_QPS_PORT}`, [
            `Could not tell which browser cookie holds this run's Qlik Sense session, so it cannot be ended on its own. ${QSEOW_FALLBACK_LOGOUT_CONSEQUENCE}`,
        ]);
        return false;
    }

    // A session that is gone is not certain to be this one, so the fallback still runs then: with
    // a dead cookie it does nothing, and with a live one it releases the session.
    return (
        (await endQseowSessionById(options, sessionCookie.value, {
            consequence: QSEOW_FALLBACK_LOGOUT_CONSEQUENCE,
        })) === QSEOW_SESSION_END.ENDED
    );
};

/**
 * Builds the Qlik Proxy Service session endpoint for a virtual proxy.
 *
 * @param {string} [prefix] - Qlik Sense virtual proxy prefix.
 *
 * @returns {string} Relative QPS user-session path.
 */
const qpsUserPath = (prefix) => {
    const normalized = normalizeVirtualProxyPrefix(prefix);
    return normalized ? `/${normalized}/qps/user` : '/qps/user';
};

/**
 * Deletes the authenticated proxy session without depending on the Sense web client's DOM.
 *
 * @param {object} page - Puppeteer page holding the authenticated session.
 * @param {string} [prefix] - Qlik Sense virtual proxy prefix.
 * @param {number} timeoutMs - Maximum time to wait for the QPS response.
 *
 * @returns {Promise<number>} HTTP status returned by the QPS session endpoint.
 */
const logoutViaApi = async (page, prefix, timeoutMs) => {
    // QPS requires an xrfkey of exactly 16 characters, repeated in the header.
    const xrfKey = crypto.randomBytes(8).toString('hex');
    const path = qpsUserPath(prefix);

    return page.evaluate(
        async (logoutPath, key, requestTimeoutMs) => {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), requestTimeoutMs);

            try {
                const response = await fetch(`${logoutPath}?xrfkey=${key}`, {
                    method: 'DELETE',
                    credentials: 'same-origin',
                    headers: { 'X-Qlik-Xrfkey': key },
                    signal: controller.signal,
                });

                return response.status;
            } finally {
                clearTimeout(timeoutId);
            }
        },
        path,
        xrfKey,
        timeoutMs
    );
};

/**
 * Logs out through the hub UI when the proxy session API cannot do so.
 *
 * @param {object} page - Puppeteer page holding the authenticated session.
 * @param {object} logoutOptions - Logout options.
 * @param {string} logoutOptions.hubUrl - URL of the Qlik Sense hub.
 * @param {number} logoutOptions.pageTimeout - Navigation timeout in milliseconds.
 * @param {number|string} logoutOptions.pagewait - Delay between browser actions in seconds.
 * @param {string} xpathHubUserPageButton - Version-specific user-menu button selector.
 * @param {string} legacyLogoutButton - Version-specific positional logout selector.
 *
 * @returns {Promise<void>} Resolves after the hub logout action has been clicked.
 */
const logoutViaHub = async (page, logoutOptions, xpathHubUserPageButton, legacyLogoutButton) => {
    const pageTimeout =
        logoutOptions.pageTimeout > 0 ? logoutOptions.pageTimeout : DEFAULT_PAGE_TIMEOUT;
    const pagewait = Number(logoutOptions.pagewait) > 0 ? Number(logoutOptions.pagewait) * 1000 : 0;

    await page.goto(logoutOptions.hubUrl, {
        waitUntil: 'networkidle2',
        timeout: pageTimeout,
    });

    await page.waitForSelector(xpathHubUserPageButton, {
        timeout: FALLBACK_SELECTOR_TIMEOUT,
    });
    const [userMenuButton] = await page.$$(xpathHubUserPageButton);

    await sleep(pagewait);
    await userMenuButton.click();

    try {
        await page.waitForSelector(QSEOW_LOGOUT_BUTTON_SELECTOR, {
            timeout: FALLBACK_SELECTOR_TIMEOUT,
        });
        const [logoutButton] = await page.$$(QSEOW_LOGOUT_BUTTON_SELECTOR);

        await sleep(pagewait);
        await logoutButton.click();
        await sleep(pagewait);
        return;
    } catch (err) {
        logger.info(
            `QSEOW: Stable hub logout selector failed: ${err?.message ?? err}; trying the legacy selector`
        );
        logger.debug(`QSEOW: Stable hub logout selector failure: ${err?.stack ?? err}`);
    }

    await page.waitForSelector(legacyLogoutButton, {
        timeout: FALLBACK_SELECTOR_TIMEOUT,
    });
    const [legacyLogout] = await page.$$(legacyLogoutButton);

    await sleep(pagewait);
    await legacyLogout.click();
    await sleep(pagewait);
};

/**
 * Ends the authenticated QSEoW browser session.
 *
 * Three ways, tried in order, each a fallback for the one before:
 *
 * 1. End only this run's session by id, through the QPS API on `--qpsport` (4243) with the
 *    client certificate. The logon user's other sessions - their own browser, typically - stay
 *    signed in (issue #1256).
 * 2. `DELETE /qps/user` from the page, on the hub's port. Independent of Sense web-client markup,
 *    but it ends every session the user has on this virtual proxy, which is what the hub's own
 *    Log out does too.
 * 3. The hub's user menu, for virtual proxies or authentication modes where the browser-side
 *    DELETE is not accepted.
 *
 * Never used for a session BSI made itself (`--login-method session`, issue #1259). BSI always knows
 * that session's id, so neither fallback - each of which can end the user's other sessions too - is
 * ever needed for it: see `qseow-run-session.js`.
 *
 * @param {object} page - Puppeteer page holding the authenticated session.
 * @param {object} options - Logout options, as built by {@link buildQseowLogoutOptions}.
 * @param {string} [options.host] - Qlik Sense server host name, for the QPS API.
 * @param {number|string} [options.qpsport] - QPS API port. Defaults to 4243.
 * @param {string} [options.certfile] - Client certificate file, for the QPS API.
 * @param {string} [options.certkeyfile] - Client certificate key file, for the QPS API.
 * @param {string} [options.prefix] - Qlik Sense virtual proxy prefix.
 * @param {string} options.hubUrl - URL of the Qlik Sense hub.
 * @param {number} options.pageTimeout - Navigation timeout in milliseconds.
 * @param {number|string} options.pagewait - Delay between browser actions in seconds.
 * @param {object} options.senseRelease - The Qlik Sense release the selectors are for, and where it
 *     came from: see `qseow-sense-release.js`.
 * @param {string} xpathHubUserPageButton - Version-specific user-menu button selector.
 * @param {string} legacyLogoutButton - Version-specific positional logout selector.
 *
 * @returns {Promise<boolean>} `true` when either logout path succeeds, otherwise `false`. Logout
 *     failure is nonfatal: it comes after the last app (issue #1312), and what the run did to the
 *     apps stands whether or not the session could be ended.
 */
export const qseowLogout = async (page, options, xpathHubUserPageButton, legacyLogoutButton) => {
    if (await endOwnSession(page, options)) {
        return true;
    }

    let apiStatus;

    try {
        apiStatus = await logoutViaApi(page, options.prefix, QSEOW_LOGOUT_API_TIMEOUT_MS);
        if (apiStatus === 204) {
            logger.verbose(
                `QSEOW: Logged out through the proxy's /qps/user, which ends every session of this user on this virtual proxy`
            );
            return true;
        }

        logger.info(`QSEOW: QPS logout returned HTTP ${apiStatus}, falling back to hub UI`);
    } catch (err) {
        if (err?.message?.includes('Execution context was destroyed')) {
            // Deleting the QPS session can cause the authenticated Sense page to redirect or unload
            // before the browser-side fetch promise can return its 204 status. At this point the
            // page navigation is the result of the logout, not a reason to try the now-invalid
            // hub session again.
            logger.verbose(`QSEOW: QPS logout triggered a browser navigation`);
            return true;
        }

        logger.info(`QSEOW: QPS logout failed: ${err?.message ?? err}; falling back to hub UI`);
        logger.debug(`QSEOW: QPS logout failure: ${err?.stack ?? err}`);
    }

    try {
        await logoutViaHub(page, options, xpathHubUserPageButton, legacyLogoutButton);
        logger.verbose(`QSEOW: Logged out through the hub user menu`);
        return true;
    } catch (hubError) {
        logger.info(`QSEOW: Legacy hub logout fallback failed: ${hubError?.message ?? hubError}`);
        logger.debug(`QSEOW: Legacy hub logout fallback failure: ${hubError?.stack ?? hubError}`);

        // On an interrupted run both paths were always going to fail, and none
        // of the advice below applies (issue #1107). Shutdown closes the
        // browser to unblock the run, and this runs from the `finally` just
        // after - so `page.evaluate` and `page.goto` are driving a browser that
        // is already gone, and the page waits reject as well. Saying the Sense
        // web client has changed, and asking the operator to open a support
        // ticket, is wrong on every count for a Ctrl-C they pressed
        // deliberately.
        //
        // The session is genuinely left behind, which is worth one line rather
        // than five: it is released when Qlik Sense times it out.
        if (isInterrupted()) {
            logger.info(
                `QSEOW: The run was interrupted before the browser session could be logged out. Qlik Sense will release it when it times out.`
            );
            return false;
        }

        logger.error(
            `QSEOW: Could not log out of Qlik Sense - both the proxy session API and the hub's user menu failed.`
        );
        // Not `options.senseRelease`: the options scan in commands.test.js would read that as an
        // option.
        const { senseRelease } = options;
        logger.error(
            `QSEOW: This usually means the Qlik Sense web client or proxy has changed and Butler Sheet Icons needs updating. This run was made for Qlik Sense ${senseRelease.label} (${describeSenseRelease(senseRelease)}).`
        );
        // Only then: for a release the server named, or the user did, the flag would change nothing.
        if (isSenseReleaseUncertain(senseRelease)) {
            logger.error(
                `QSEOW: Butler Sheet Icons is not sure of that release. If the server runs another one, name it with --sense-version.`
            );
        }
        logger.error(
            `QSEOW: This does not affect what the run did to the apps. The session stays until Qlik Sense times it out.`
        );
        logger.error(
            `QSEOW: Please report this to support@ptarmiganlabs.com or https://github.com/ptarmiganlabs/butler-sheet-icons/issues/new, including the Qlik Sense version of the server and the release named above.`
        );
        return false;
    }
};

/**
 * Logs out without letting the attempt fail the caller.
 *
 * Mirrors `closeBrowserQuietly`. Two jobs, only one of which is load-bearing today.
 *
 * The load-bearing one is the `!page` guard: this is called from a `finally` that also runs
 * when the sign-in itself failed, and there is then no session to release.
 *
 * The `catch` is a guard on a contract, not a live bug. `qseowLogout` above reports both of
 * its failure paths and returns `false` rather than throwing, so today nothing reaches it.
 * It stays because this runs in a `finally`, where anything thrown replaces whatever the
 * block was already failing with - a logout error would bury the sheet-render error that
 * actually explains the run - and because that contract is a property of the function below,
 * not of the language.
 *
 * Logging out is what ends the Qlik Sense proxy session; closing the browser does not. A session
 * that is not ended stays signed in on the server until it times out.
 *
 * It does not give back the user's place among the parallel sessions Qlik Sense allows. That is
 * taken for about six minutes, whether or not the session is ended in the meantime (measured on Qlik
 * Sense May 2026).
 *
 * @param {object|undefined} page - Puppeteer page holding the session, if one was ever opened.
 * @param {object} logoutOptions - Options forwarded to `qseowLogout`.
 * @param {string} xpathHubUserPageButton - Hub user-menu selector for the fallback path.
 * @param {string} legacyLogoutButton - Legacy logout selector for the fallback path.
 *
 * @returns {Promise<void>} Always resolves.
 */
export const qseowLogoutQuietly = async (
    page,
    logoutOptions,
    xpathHubUserPageButton,
    legacyLogoutButton
) => {
    // No page means the run never got as far as signing in, so there is no session to release.
    if (!page) {
        return;
    }

    try {
        await qseowLogout(page, logoutOptions, xpathHubUserPageButton, legacyLogoutButton);
    } catch (err) {
        // Same reasoning as the block above: on an interrupted run this is the
        // expected outcome, not a fault, and `qseowLogout` has already said so
        // at `info`. Warning about the parallel-session limit here would put a
        // second, more alarming account of one Ctrl-C on the operator's screen.
        if (isInterrupted()) {
            logger.verbose(
                `QSEOW: Logout skipped because the run was interrupted: ${describeWithCauses(err)}`
            );
            return;
        }

        logger.warn(
            `QSEOW: Could not log the browser session out. It will stay active on the server until Qlik Sense times it out, which counts against the parallel-session limit for this user. ${describeWithCauses(err)}`
        );
    }
};
