import fs from 'node:fs';
import https from 'node:https';
import crypto from 'node:crypto';

import axios from 'axios';

import { getCertFilePaths } from '../util/cert.js';
import { CertError } from '../util/errors.js';
import { normalizeVirtualProxyPrefix } from './qseow-prefix.js';
import { QSEOW_DEFAULT_QPS_PORT } from './qseow-qps-port.js';

export { QSEOW_DEFAULT_QPS_PORT };

/** How long a QPS API call may take before it is abandoned. */
export const QSEOW_QPS_API_TIMEOUT_MS = 10000;

/**
 * Error codes that mean the QPS API port cannot be reached from this machine at all.
 *
 * Refused, no route, no such host, or no answer within the timeout. Each of these says
 * something about the network path to the port that will be just as true on the next call.
 * A reset connection, a TLS failure or an HTTP status says something about one call and
 * is not included.
 */
const UNREACHABLE_CODES = new Set([
    'ECONNREFUSED',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ETIMEDOUT',
]);

/**
 * Tells whether an error from {@link deleteQpsSession} means the QPS API port is unreachable.
 *
 * For a caller deciding whether trying again later in the same run is worth it: an unreachable
 * port stays unreachable, and each attempt against one that drops connections costs the full
 * timeout.
 *
 * @param {unknown} err - What {@link deleteQpsSession} threw.
 *
 * @returns {boolean} `true` when the port cannot be reached; `false` for anything else.
 */
export const isQpsApiUnreachable = (err) =>
    UNREACHABLE_CODES.has(err?.code) || UNREACHABLE_CODES.has(err?.cause?.code);

/**
 * Reads the client certificate and key for a QPS API call.
 *
 * Separate from the request so that a certificate that cannot be read is reported as that,
 * rather than as a QPS API that could not be reached - the two need different fixes.
 *
 * @param {string} certfile - Client certificate file, as given to `--certfile`.
 * @param {string} certkeyfile - Client certificate key file, as given to `--certkeyfile`.
 *
 * @returns {{cert: Buffer, key: Buffer}} The certificate and key.
 *
 * @throws {CertError} When either file cannot be resolved or read.
 */
const readClientCertificate = (certfile, certkeyfile) => {
    try {
        const { fileCert, fileCertKey } = getCertFilePaths({ certfile, certkeyfile });
        return { cert: fs.readFileSync(fileCert), key: fs.readFileSync(fileCertKey) };
    } catch (err) {
        if (err instanceof CertError) {
            throw err;
        }
        throw new CertError(`Could not read the client certificate or key: ${err.message}`, {
            cause: err,
        });
    }
};

/**
 * The cookie name a virtual proxy uses for its session unless an administrator chose another.
 *
 * Every virtual proxy has its own session cookie (`sessionCookieHeaderName` in the QMC). The
 * QMC's convention, and what every proxy on a stock installation uses, is `X-Qlik-Session` for
 * the default proxy and `X-Qlik-Session-<prefix>` for the others. It is a convention, not a
 * rule: an administrator can name the cookie anything, which is why {@link findQpsSessionCookie}
 * does not depend on it alone.
 *
 * @param {string} [prefix] - Virtual proxy prefix, as given to `--prefix`.
 *
 * @returns {string} The conventional session cookie name for that virtual proxy.
 */
export const defaultQpsSessionCookieName = (prefix) => {
    const normalized = normalizeVirtualProxyPrefix(prefix);
    return normalized ? `X-Qlik-Session-${normalized}` : 'X-Qlik-Session';
};

/**
 * Picks the virtual proxy's session cookie out of a browser's cookies.
 *
 * The browser Butler Sheet Icons launches starts with an empty profile and only ever visits one
 * Qlik Sense server, so the only Qlik session cookies in it are the ones this run's sign-in
 * created. The conventional name for the prefix wins when it is there. Otherwise a single cookie
 * whose name starts with `X-Qlik-Session` is taken, which covers a proxy whose cookie name was
 * changed from the default but kept the usual stem. Anything more ambiguous returns nothing,
 * because guessing would end - or fail to end - the wrong session.
 *
 * @param {Array<{name: string, value: string}>} cookies - Cookies as Puppeteer returns them.
 * @param {string} [prefix] - Virtual proxy prefix, as given to `--prefix`.
 *
 * @returns {{name: string, value: string}|undefined} The session cookie, or `undefined` when it
 *     cannot be identified.
 */
export const findQpsSessionCookie = (cookies, prefix) => {
    const sessionCookies = (cookies ?? []).filter(
        (cookie) =>
            typeof cookie?.name === 'string' &&
            typeof cookie?.value === 'string' &&
            cookie.value !== '' &&
            cookie.name.toLowerCase().startsWith('x-qlik-session')
    );

    const expected = defaultQpsSessionCookieName(prefix).toLowerCase();
    const byConvention = sessionCookies.find((cookie) => cookie.name.toLowerCase() === expected);
    if (byConvention) {
        return byConvention;
    }

    return sessionCookies.length === 1 ? sessionCookies[0] : undefined;
};

/**
 * Builds the QPS API URL for a virtual proxy.
 *
 * @param {object} target - Where the QPS API is.
 * @param {string} target.host - Qlik Sense server host name.
 * @param {number|string} [target.qpsport] - QPS API port. Defaults to 4243.
 * @param {string} [target.prefix] - Virtual proxy prefix.
 * @param {string} path - Path below `/qps[/<prefix>]`, starting with a slash.
 *
 * @returns {string} Absolute URL without query string.
 */
const qpsApiUrl = ({ host, qpsport, prefix }, path) => {
    const normalized = normalizeVirtualProxyPrefix(prefix);
    const port = qpsport ?? QSEOW_DEFAULT_QPS_PORT;
    const proxyPath = normalized ? `/${normalized}` : '';
    return `https://${host}:${port}/qps${proxyPath}${path}`;
};

/**
 * Ends exactly one Qlik Sense proxy session, leaving the user's other sessions alone.
 *
 * This is the difference from the browser-facing logout, `DELETE /qps/user` on the hub's port,
 * which ends *every* session the user has on that virtual proxy - including the ones the person
 * has open in their own browser (issue #1256). The QPS API on 4243 can end a session by id
 * instead. It needs the client certificate, so it is called from Node rather than from the page.
 *
 * Shared on purpose: any code path that knows a session id - one read from the browser after a
 * form login, or one Butler Sheet Icons created itself through the QPS session API - ends it the
 * same way.
 *
 * Never throws for an HTTP status; the caller decides what a 404 or a 403 means for it. It does
 * throw when the call cannot be made or gets no HTTP answer:
 *
 * - a `CertError` when the client certificate or key cannot be read;
 * - an error with code `ETIMEDOUT` when there is no answer within the timeout, including a
 *   firewall that silently drops the connection attempt;
 * - the network error otherwise (refused, unreachable, reset, TLS failure).
 *
 * {@link isQpsApiUnreachable} tells which of those mean the port cannot be reached at all.
 *
 * @param {object} target - The session to end and where its proxy is.
 * @param {string} target.host - Qlik Sense server host name.
 * @param {number|string} [target.qpsport] - QPS API port. Defaults to 4243.
 * @param {string} [target.prefix] - Virtual proxy prefix the session belongs to.
 * @param {string} target.sessionId - The proxy session id, i.e. the session cookie's value.
 * @param {string} target.certfile - Client certificate file, as given to `--certfile`.
 * @param {string} target.certkeyfile - Client certificate key file, as given to `--certkeyfile`.
 * @param {boolean|string} [target.rejectUnauthorized] - Verify the server certificate. Defaults
 *     to `false`, matching the engine and QRS connections.
 * @param {number} [target.timeoutMs] - Abandon the call after this long.
 *
 * @returns {Promise<{status: number, lastSessionForUser: boolean|undefined, message: string|undefined}>}
 *     The HTTP status (200 when the session was ended, 404 when there was no such session),
 *     whether it was the user's last session on that proxy, and the proxy's text for any other
 *     status.
 */
export const deleteQpsSession = async ({
    host,
    qpsport,
    prefix,
    sessionId,
    certfile,
    certkeyfile,
    rejectUnauthorized,
    timeoutMs = QSEOW_QPS_API_TIMEOUT_MS,
}) => {
    const { cert, key } = readClientCertificate(certfile, certkeyfile);

    // QPS requires an xrfkey of exactly 16 characters, repeated in the header.
    const xrfKey = crypto.randomBytes(8).toString('hex');
    const url = qpsApiUrl({ host, qpsport, prefix }, `/session/${encodeURIComponent(sessionId)}`);

    // `timeout` only covers waiting for a response. A firewall that drops the connection
    // attempt silently would otherwise hold the run for the operating system's connect timeout
    // (over a minute on macOS), once per logout, so the signal bounds the connection as well.
    const signal = AbortSignal.timeout(timeoutMs);

    let response;
    try {
        response = await axios({
            method: 'delete',
            url: `${url}?xrfkey=${xrfKey}`,
            headers: { 'X-Qlik-Xrfkey': xrfKey },
            httpsAgent: new https.Agent({
                cert,
                key,
                rejectUnauthorized: rejectUnauthorized === true || rejectUnauthorized === 'true',
            }),
            timeout: timeoutMs,
            signal,
            validateStatus: () => true,
        });
    } catch (err) {
        // Either bound can end the call: the signal surfaces as axios's bare "canceled", the
        // response timeout as ECONNABORTED. Both mean the same thing to an administrator. No
        // `cause`: the original says nothing more, and the log would append its "canceled".
        if (signal.aborted || err?.code === 'ECONNABORTED') {
            throw Object.assign(
                new Error(`No answer from ${new URL(url).host} within ${timeoutMs / 1000} s`),
                { code: 'ETIMEDOUT' }
            );
        }
        throw err;
    }

    const body = response.data;
    return {
        status: response.status,
        lastSessionForUser:
            typeof body?.LastSessionForUser === 'boolean' ? body.LastSessionForUser : undefined,
        message: typeof body === 'string' ? body : undefined,
    };
};
