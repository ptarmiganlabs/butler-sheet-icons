import fs from 'node:fs';
import https from 'node:https';
import crypto from 'node:crypto';

import axios from 'axios';

import { getCertFilePaths } from '../util/cert.js';
import { CertError, QseowError } from '../util/errors.js';
import { normalizeVirtualProxyPrefix } from './qseow-prefix.js';
import { QSEOW_DEFAULT_QPS_PORT } from './qseow-qps-port.js';
import { setupQseowQrsConnection } from './qseow-qrs.js';
import { qrsGetList } from './qrs-response.js';
import { QrsClient } from './qrs-client.js';
import { qrsFilterValue, qrsPathWithFilter } from './qrs-filter.js';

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

/** `code` of the error a QPS API call throws when its caller's signal stopped it. */
export const QPS_CALL_STOPPED = 'BSI_QPS_CALL_STOPPED';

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
 * An https.Agent that says when one of its connections has finished the TLS handshake.
 *
 * A request is only written once the handshake is done, so a call that ends before then - a
 * firewall that drops the connection attempt, or an interrupt while it hangs - sent nothing.
 */
class ConnectionWatchingAgent extends https.Agent {
    /**
     * Makes the agent.
     *
     * @param {object} options - https.Agent options.
     * @param {Function} onSecureConnect - Called when a connection finishes its handshake.
     */
    constructor(options, onSecureConnect) {
        super(options);
        this.onSecureConnect = onSecureConnect;
    }

    /**
     * Opens a connection as https.Agent does, and watches it for the end of the handshake.
     *
     * @param {...unknown} args - As for https.Agent.
     *
     * @returns {object|undefined} The socket.
     */
    createConnection(...args) {
        const socket = super.createConnection(...args);
        socket?.once?.('secureConnect', this.onSecureConnect);
        return socket;
    }
}

/**
 * Makes one call to the QPS API with the client certificate.
 *
 * The plumbing {@link createQpsSession} and {@link deleteQpsSession} share: the xrfkey, the
 * certificate, the two timeouts and what a timeout is reported as. Never throws for an HTTP
 * status; see {@link deleteQpsSession} for what it does throw.
 *
 * @param {object} target - Where the QPS API is, and how to authenticate to it.
 * @param {string} target.host - Qlik Sense server host name.
 * @param {number|string} [target.qpsport] - QPS API port. Defaults to 4243.
 * @param {string} [target.prefix] - Virtual proxy prefix.
 * @param {string} target.certfile - Client certificate file, as given to `--certfile`.
 * @param {string} target.certkeyfile - Client certificate key file, as given to `--certkeyfile`.
 * @param {boolean|string} [target.rejectUnauthorized] - Verify the server certificate.
 * @param {number} target.timeoutMs - Abandon the call after this long.
 * @param {object} request - The call.
 * @param {string} request.method - HTTP method.
 * @param {string} request.path - Path below `/qps[/<prefix>]`, starting with a slash.
 * @param {object} [request.data] - JSON body.
 * @param {AbortSignal} [request.signal] - Stops the call early, as an interrupted run does. A
 *     call stopped this way throws an error with code `BSI_QPS_CALL_STOPPED`, not a timeout.
 *
 * @returns {Promise<{status: number, data: unknown}>} The HTTP status and the parsed body.
 *
 * A timed-out or stopped call throws with `connected` set: `false` when the TLS connection to the
 * proxy API never opened, so no request can have been written.
 */
const qpsApiRequest = async (
    { host, qpsport, prefix, certfile, certkeyfile, rejectUnauthorized, timeoutMs },
    { method, path, data, signal: stopSignal }
) => {
    const { cert, key } = readClientCertificate(certfile, certkeyfile);

    // QPS requires an xrfkey of exactly 16 characters, repeated in the header.
    const xrfKey = crypto.randomBytes(8).toString('hex');
    const url = qpsApiUrl({ host, qpsport, prefix }, path);

    // axios's `timeout` only covers waiting for a response. A firewall that drops the connection
    // attempt silently would otherwise hold the run for the operating system's connect timeout
    // (over a minute on macOS), once per call, so the signal bounds the connection as well.
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = stopSignal ? AbortSignal.any([deadline, stopSignal]) : deadline;

    let connected = false;
    const httpsAgent = new ConnectionWatchingAgent(
        {
            cert,
            key,
            rejectUnauthorized: rejectUnauthorized === true || rejectUnauthorized === 'true',
        },
        () => {
            connected = true;
        }
    );

    let response;
    try {
        response = await axios({
            method,
            url: `${url}?xrfkey=${xrfKey}`,
            headers: {
                'X-Qlik-Xrfkey': xrfKey,
                ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(data === undefined ? {} : { data }),
            httpsAgent,
            timeout: timeoutMs,
            signal,
            validateStatus: () => true,
        });
    } catch (err) {
        // Either bound can end the call: the deadline surfaces as axios's bare "canceled", the
        // response timeout as ECONNABORTED. Both mean the same thing to an administrator. A
        // caller's own stop is told apart: it is not the proxy being slow. No `cause`: the
        // original says nothing more, and the log would append its "canceled".
        if (stopSignal?.aborted) {
            throw Object.assign(new Error('Stopped before the proxy answered'), {
                code: QPS_CALL_STOPPED,
                connected,
            });
        }
        if (deadline.aborted || err?.code === 'ECONNABORTED') {
            throw Object.assign(
                new Error(`No answer from ${new URL(url).host} within ${timeoutMs / 1000} s`),
                { code: 'ETIMEDOUT', connected }
            );
        }
        throw err;
    }

    return { status: response.status, data: response.data };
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
 *   firewall that silently drops the connection attempt; its `connected` is `false` when the
 *   TLS connection never opened, so nothing was sent;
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
    const { status, data: body } = await qpsApiRequest(
        { host, qpsport, prefix, certfile, certkeyfile, rejectUnauthorized, timeoutMs },
        { method: 'delete', path: `/session/${encodeURIComponent(sessionId)}` }
    );

    return {
        status,
        lastSessionForUser:
            typeof body?.LastSessionForUser === 'boolean' ? body.LastSessionForUser : undefined,
        message: typeof body === 'string' ? body : undefined,
    };
};

/**
 * Makes a Qlik Sense proxy session for a named user, with a session id chosen here (issue #1259).
 *
 * `POST /qps[/<prefix>]/session` on the QPS API, authenticated by the client certificate. The
 * proxy accepts any id it is given; a fresh random one is made for every call, so a session
 * made here can never be one the user already has, and ending it by that id cannot touch
 * another.
 *
 * The session lives only in the proxy service this call reaches. On a multi-node site that has
 * to be the node the browser goes through, which is why the call goes to `--host`.
 *
 * Throws like {@link deleteQpsSession}, and never for an HTTP status. The returned id is a
 * secret - with it, anyone can use the session - so neither this function nor its callers log it.
 *
 * @param {object} target - The user and where the proxy is.
 * @param {string} target.host - Qlik Sense server host name.
 * @param {number|string} [target.qpsport] - QPS API port. Defaults to 4243.
 * @param {string} [target.prefix] - Virtual proxy prefix the session is for.
 * @param {string} target.userDirectory - The user's directory, as given to `--logonuserdir`.
 * @param {string} target.userId - The user's id, as given to `--logonuserid`.
 * @param {string} target.certfile - Client certificate file, as given to `--certfile`.
 * @param {string} target.certkeyfile - Client certificate key file, as given to `--certkeyfile`.
 * @param {boolean|string} [target.rejectUnauthorized] - Verify the server certificate.
 * @param {number} [target.timeoutMs] - Abandon the call after this long.
 * @param {string} [target.sessionId] - The id to make the session with. A caller that has to be
 *     able to end the session even when this call fails - times out, or is stopped - makes the
 *     id itself and passes it here; otherwise a fresh random one is made.
 * @param {AbortSignal} [target.signal] - Stops the call early.
 *
 * @returns {Promise<{status: number, sessionId: string, message: string|undefined}>} The HTTP
 *     status (2xx when the session was made), the id it was made with, and the proxy's text for
 *     an answer that was not JSON.
 */
export const createQpsSession = async ({
    host,
    qpsport,
    prefix,
    userDirectory,
    userId,
    certfile,
    certkeyfile,
    rejectUnauthorized,
    timeoutMs = QSEOW_QPS_API_TIMEOUT_MS,
    sessionId = crypto.randomUUID(),
    signal,
}) => {
    const { status, data: body } = await qpsApiRequest(
        { host, qpsport, prefix, certfile, certkeyfile, rejectUnauthorized, timeoutMs },
        {
            method: 'post',
            path: '/session',
            data: {
                UserDirectory: userDirectory,
                UserId: userId,
                Attributes: [],
                SessionId: sessionId,
            },
            signal,
        }
    );

    return { status, sessionId, message: typeof body === 'string' ? body : undefined };
};

/**
 * The name of the cookie a browser must carry for a virtual proxy to find its session.
 *
 * The virtual proxy's own setting (`sessionCookieHeaderName`) when there is one, else the
 * conventional name from {@link defaultQpsSessionCookieName}. Over plain HTTP the proxy adds
 * `-HTTP` to the name, so a cookie set under the bare name would never be read there.
 *
 * @param {object} params - What decides the name.
 * @param {string} [params.configuredName] - `sessionCookieHeaderName` from QRS, if it was read.
 * @param {string} [params.prefix] - Virtual proxy prefix, as given to `--prefix`.
 * @param {boolean} params.secure - Whether the browser talks HTTPS to the proxy.
 *
 * @returns {string} The cookie name.
 */
export const qpsSessionCookieName = ({ configuredName, prefix, secure }) => {
    const name =
        typeof configuredName === 'string' && configuredName.trim() !== ''
            ? configuredName.trim()
            : defaultQpsSessionCookieName(prefix);

    return secure ? name : `${name}-HTTP`;
};

/**
 * Names of `VirtualProxyConfig.AuthenticationMethod`, as QRS lists `AuthenticationMethodEnum`
 * (`GET /qrs/about/api/enums`, Qlik Sense 31.62).
 */
export const QSEOW_VIRTUAL_PROXY_AUTH_METHODS = Object.freeze({
    0: 'Ticket',
    1: 'HeaderStaticUserDirectory',
    2: 'HeaderDynamicUserDirectory',
    3: 'SAML',
    4: 'JWT',
    5: 'OIDC',
});

/**
 * Authentication methods whose virtual proxy wants its header on every request, so a session
 * made through the QPS API is not enough to get in (verified on Qlik Sense 2026-Nov: 401, and
 * `/qps/user` answers `inactive`).
 */
export const QSEOW_HEADER_AUTH_METHODS = Object.freeze([1, 2]);

/**
 * Names a virtual proxy's authentication method for a message.
 *
 * @param {unknown} method - `authenticationMethod` from QRS.
 *
 * @returns {string} E.g. `HeaderStaticUserDirectory`, or `unknown (7)`.
 */
export const describeVirtualProxyAuthMethod = (method) =>
    QSEOW_VIRTUAL_PROXY_AUTH_METHODS[method] ?? `unknown (${JSON.stringify(method)})`;

/** `code` of the error {@link readVirtualProxySessionConfig} throws for an ambiguous prefix. */
export const AMBIGUOUS_VIRTUAL_PROXY = 'BSI_AMBIGUOUS_VIRTUAL_PROXY';

/**
 * Reads what the session sign-in needs to know about a virtual proxy from QRS.
 *
 * `GET /qrs/virtualproxyconfig/full`, filtered on the prefix, as the API user. Two facts are
 * taken from it: the session cookie's name, and the authentication method, which decides
 * whether a session alone gets a browser in at all.
 *
 * A prefix can belong to more than one virtual proxy on a site with several proxy services.
 * When those agree on both facts the answer is the same either way; when they do not, the
 * proxy the browser goes through cannot be told from here, and that is an error rather than a
 * guess.
 *
 * @param {object} options - Command options: QRS connection, and `prefix`.
 *
 * @returns {Promise<{found: boolean, sessionCookieHeaderName?: string, authenticationMethod?: number, description?: string}>}
 *     `found: false` when no virtual proxy has the prefix.
 *
 * @throws {QseowError} When QRS cannot be read, or the virtual proxies with this prefix disagree.
 */
export const readVirtualProxySessionConfig = async (options) => {
    const prefix = normalizeVirtualProxyPrefix(options.prefix);
    const qrs = new QrsClient(setupQseowQrsConnection(options));
    const proxies = await qrsGetList(
        qrs,
        qrsPathWithFilter('virtualproxyconfig/full', `prefix eq '${qrsFilterValue(prefix)}'`)
    );

    // QRS compares case-insensitively; the proxy does too, but say so here rather than rely on it.
    const matching = proxies.filter(
        (proxy) => String(proxy?.prefix ?? '').toLowerCase() === prefix.toLowerCase()
    );

    if (matching.length === 0) {
        return { found: false };
    }

    const [first] = matching;
    const disagree = matching.some(
        (proxy) =>
            proxy.sessionCookieHeaderName !== first.sessionCookieHeaderName ||
            proxy.authenticationMethod !== first.authenticationMethod
    );

    if (disagree) {
        throw Object.assign(
            new QseowError(
                `QSEOW: ${matching.length} virtual proxies have the prefix "${prefix}", with different session cookie names or authentication methods, so Butler Sheet Icons cannot tell which one the browser will go through. Give the virtual proxy BSI uses a prefix of its own.`
            ),
            { code: AMBIGUOUS_VIRTUAL_PROXY }
        );
    }

    return {
        found: true,
        sessionCookieHeaderName: first.sessionCookieHeaderName,
        authenticationMethod: first.authenticationMethod,
        description: first.description,
    };
};
