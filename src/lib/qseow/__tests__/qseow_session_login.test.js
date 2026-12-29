import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

// The `session` strategy (issue #1259) against a fake proxy service and a fake QRS. Only the
// HTTP client and the QRS client are replaced: the session helpers, the cookie naming and the
// interrupt registry are the real ones.

const logged = [];
const record =
    (level) =>
    (...args) =>
        logged.push({ level, text: args.join(' ') });
const logger = {
    error: jest.fn(record('error')),
    warn: jest.fn(record('warn')),
    info: jest.fn(record('info')),
    verbose: jest.fn(record('verbose')),
    debug: jest.fn(record('debug')),
    silly: jest.fn(record('silly')),
};
jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    bsiExecutablePath: '/opt/bsi',
    // For the logout's hub fallback, which these tests prove is never reached.
    sleep: jest.fn().mockResolvedValue(undefined),
}));

/**
 * A proxy service that keeps its sessions, so a test can see which ones a run ended.
 *
 * `sessions` maps an id to its user. POST adds one, DELETE by id removes exactly that one.
 * `next` lets a test make the next call answer differently.
 */
const qps = {
    sessions: new Map(),
    requests: [],
    next: [],
};
const axiosMock = jest.fn(async (config) => {
    qps.requests.push(config);
    const override = qps.next.shift();
    if (override) {
        return override(config);
    }

    const { pathname } = new URL(config.url);
    if (config.method === 'post' && /\/session$/.test(pathname)) {
        qps.sessions.set(
            config.data.SessionId,
            `${config.data.UserDirectory}\\${config.data.UserId}`
        );
        return { status: 201, data: { SessionId: config.data.SessionId } };
    }

    const match = /\/session\/([^/]+)$/.exec(pathname);
    if (config.method === 'delete' && match) {
        const id = decodeURIComponent(match[1]);
        if (!qps.sessions.has(id)) {
            return { status: 404, data: 'No such session' };
        }
        qps.sessions.delete(id);
        return { status: 200, data: { LastSessionForUser: qps.sessions.size === 0 } };
    }

    return { status: 404, data: 'Not found' };
});
jest.unstable_mockModule('axios', () => ({ default: axiosMock }));

const qrsGet = jest.fn();
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: class {
        /**
         * Answers a QRS read.
         *
         * @param {string} apiPath - QRS path.
         *
         * @returns {Promise<object>} The canned response.
         */
        Get(apiPath) {
            return qrsGet(apiPath);
        }
    },
}));

const { startQpsSessionSignIn, assertQpsSessionSignedIn, resolveQpsSessionCookieName } =
    await import('../qseow-session-login.js');
const { QseowError } = await import('../../util/errors.js');
const { buildQseowLogoutOptions, qseowLogout, qseowLogoutQuietly } =
    await import('../qseow-logout.js');
const { markInterrupted, resetInterruptState } = await import('../../util/interrupt.js');

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-session-login-test-'));
const certfile = path.join(certDir, 'client.pem');
const certkeyfile = path.join(certDir, 'client_key.pem');
const CERT_KEY_CONTENT = 'PRIVATE-KEY-MATERIAL-7f3a';
fs.writeFileSync(certfile, 'test certificate');
fs.writeFileSync(certkeyfile, CERT_KEY_CONTENT);

afterAll(() => {
    fs.rmSync(certDir, { recursive: true, force: true });
});

const baseOptions = (overrides = {}) => ({
    host: 'sense.example.com',
    qpsport: 4243,
    qrsport: 4242,
    secure: true,
    prefix: 'form',
    certfile,
    certkeyfile,
    apiuserdir: 'INTERNAL',
    apiuserid: 'sa_api',
    logonuserdir: 'ACME',
    logonuserid: 'svc_thumbs',
    loginMethod: 'session',
    ...overrides,
});

const proxy = (overrides = {}) => ({
    prefix: 'form',
    description: 'Form',
    authenticationMethod: 0,
    sessionCookieHeaderName: 'X-Qlik-Session-form',
    ...overrides,
});

/**
 * A page that records the cookies it is given.
 *
 * @param {object} [overrides] - Replacements for the page's functions.
 *
 * @returns {object} The page.
 */
const fakePage = (overrides = {}) => {
    const setCookie = jest.fn().mockResolvedValue(undefined);
    return {
        setCookie,
        browserContext: () => ({ setCookie: overrides.setCookie ?? setCookie }),
        $: jest.fn().mockResolvedValue(null),
        evaluate: jest.fn().mockResolvedValue('App overview'),
        ...overrides,
    };
};

/**
 * Has the call's agent open a connection and finish its TLS handshake, as a real call does
 * before it writes the request. The fake proxy answers without it, so a call that never comes
 * here is one whose connection never opened.
 *
 * @param {object} config - The axios config of the call.
 *
 * @returns {void}
 */
const connectThrough = (config) => {
    const socket = new EventEmitter();
    const open = jest.spyOn(https.Agent.prototype, 'createConnection').mockReturnValue(socket);
    try {
        config.httpsAgent.createConnection({});
    } finally {
        open.mockRestore();
    }
    socket.emit('secureConnect');
};

/**
 * Ids of the sessions on the fake proxy.
 *
 * @returns {string[]} In the order they were made.
 */
const sessionIds = () => [...qps.sessions.keys()];

/**
 * The calls the fake proxy service received.
 *
 * @returns {string[]} As `METHOD path`.
 */
const calls = () =>
    qps.requests.map(
        (request) => `${request.method.toUpperCase()} ${new URL(request.url).pathname}`
    );

/**
 * Every id the run made a session with.
 *
 * @returns {string[]} The ids, in order.
 */
const madeIds = () =>
    qps.requests.filter((request) => request.method === 'post').map((r) => r.data.SessionId);

beforeEach(() => {
    qps.sessions.clear();
    qps.requests.length = 0;
    qps.next.length = 0;
    logged.length = 0;
    jest.clearAllMocks();
    resetInterruptState();
    qrsGet.mockResolvedValue({ statusCode: 200, body: [proxy()] });
});

describe('startQpsSessionSignIn', () => {
    test('makes a session for the logon user and hands its cookie to the browser, host-only', async () => {
        const page = fakePage();

        const handle = await startQpsSessionSignIn(page, baseOptions());

        expect(calls()).toEqual(['POST /qps/form/session']);
        const [id] = madeIds();
        expect(qps.sessions.get(id)).toBe('ACME\\svc_thumbs');
        expect(page.setCookie).toHaveBeenCalledWith({
            name: 'X-Qlik-Session-form',
            value: id,
            // No leading dot: a host-only cookie, sent to this host and no other.
            domain: 'sense.example.com',
            path: '/',
            httpOnly: true,
            secure: true,
        });
        expect(handle).toMatchObject({
            cookieName: 'X-Qlik-Session-form',
            user: 'ACME\\svc_thumbs',
        });
        // The id is the session: it is not on the handle, where a log line could pick it up.
        expect(JSON.stringify(handle)).not.toContain(id);
    });

    test("uses the virtual proxy's own cookie name, with -HTTP over plain HTTP", async () => {
        qrsGet.mockResolvedValue({
            statusCode: 200,
            body: [proxy({ sessionCookieHeaderName: 'CorpSenseSession' })],
        });
        const page = fakePage();

        await startQpsSessionSignIn(page, baseOptions({ secure: 'false' }));

        expect(page.setCookie).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'CorpSenseSession-HTTP', secure: false })
        );
    });

    test.each([
        [1, 'HeaderStaticUserDirectory'],
        [2, 'HeaderDynamicUserDirectory'],
    ])(
        'refuses a header virtual proxy (method %i), naming %s, before making any session',
        async (method, name) => {
            qrsGet.mockResolvedValue({
                statusCode: 200,
                body: [proxy({ authenticationMethod: method })],
            });

            const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

            expect(error).toBeInstanceOf(QseowError);
            expect(error.message).toContain(`virtual proxy "form" authenticates with ${name}`);
            expect(error.message).toContain('--login-method form');
            expect(qps.requests).toHaveLength(0);
        }
    );

    test.each([
        [0, 'Ticket'],
        [4, 'JWT'],
    ])('accepts a virtual proxy using %s', async (method) => {
        qrsGet.mockResolvedValue({
            statusCode: 200,
            body: [proxy({ authenticationMethod: method })],
        });

        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).resolves.toBeDefined();
    });

    test('says so when no virtual proxy has the prefix, and makes no session', async () => {
        qrsGet.mockResolvedValue({ statusCode: 200, body: [] });

        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow(
            'No virtual proxy in QRS has the prefix "form"'
        );
        expect(qps.requests).toHaveLength(0);
    });

    test('falls back to the conventional name, with a warning, when QRS cannot be read', async () => {
        qrsGet.mockResolvedValue({ statusCode: 403, body: 'Forbidden' });
        const page = fakePage();

        await startQpsSessionSignIn(page, baseOptions());

        expect(page.setCookie).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'X-Qlik-Session-form' })
        );
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Using the conventional cookie name X-Qlik-Session-form')
        );
    });

    test('reads the virtual proxy once per run, however many sign-ins it has', async () => {
        qrsGet.mockResolvedValue({ statusCode: 403, body: 'Forbidden' });
        const options = baseOptions();

        // Two apps, each with the main and the after-capture sign-in.
        for (let i = 0; i < 4; i += 1) {
            const page = fakePage();
            const handle = await startQpsSessionSignIn(page, options);
            expect(page.setCookie).toHaveBeenCalledWith(
                expect.objectContaining({ name: 'X-Qlik-Session-form' })
            );
            await handle.end();
        }

        expect(qrsGet).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        // Another run reads it again.
        await startQpsSessionSignIn(fakePage(), baseOptions());
        expect(qrsGet).toHaveBeenCalledTimes(2);
    });

    test('a refused session is an error with the status, and nothing to end', async () => {
        qps.next.push(() => ({ status: 403, data: 'Forbidden' }));

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error.message).toContain('did not make a session for ACME\\svc_thumbs: HTTP 403');
        expect(calls()).toEqual(['POST /qps/form/session']);
    });

    test('an unreachable proxy API names the port to open', async () => {
        qps.next.push(() => {
            throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:4243'), {
                code: 'ECONNREFUSED',
            });
        });

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error.message).toContain('Could not make a Qlik Sense session');
        expect(error.message).toContain('reach port 4243');
        // No `cause`: an HTTP client error carries the request, and the request the session id.
        expect(error.cause).toBeUndefined();
    });

    test('ends the session again when its cookie cannot be set', async () => {
        const page = fakePage({
            setCookie: jest.fn().mockRejectedValue(new Error('Target closed')),
        });

        await expect(startQpsSessionSignIn(page, baseOptions())).rejects.toThrow(
            'The session has been ended again'
        );

        expect(calls()).toEqual([
            'POST /qps/form/session',
            `DELETE /qps/form/session/${madeIds()[0]}`,
        ]);
        expect(qps.sessions.size).toBe(0);
    });
});

describe("ending the session leaves the user's other sessions alone", () => {
    test('two sessions of the same user: only the one this run made is ended', async () => {
        // The user is signed in elsewhere - their own browser - with a session of their own.
        qps.sessions.set('their-own-browser-session', 'ACME\\svc_thumbs');

        const handle = await startQpsSessionSignIn(fakePage(), baseOptions());
        const [ours] = madeIds();
        expect(sessionIds()).toEqual(['their-own-browser-session', ours]);

        await expect(handle.end()).resolves.toBe(true);

        expect(sessionIds()).toEqual(['their-own-browser-session']);
        // Ended by id, and by nothing that ends every session of the user (`DELETE /qps/user`).
        expect(calls()).toEqual(['POST /qps/form/session', `DELETE /qps/form/session/${ours}`]);
    });

    test('end() is safe to call from both a catch and a finally: one DELETE', async () => {
        const handle = await startQpsSessionSignIn(fakePage(), baseOptions());

        await Promise.all([handle.end(), handle.end()]);
        await handle.end();

        expect(calls().filter((call) => call.startsWith('DELETE'))).toHaveLength(1);
    });

    test('a session already gone counts as ended', async () => {
        const handle = await startQpsSessionSignIn(fakePage(), baseOptions());
        qps.sessions.clear();

        await expect(handle.end()).resolves.toBe(true);
    });

    test('a failed end warns, never throws, and falls back to nothing', async () => {
        qps.sessions.set('their-own-browser-session', 'ACME\\svc_thumbs');
        const handle = await startQpsSessionSignIn(fakePage(), baseOptions());
        qps.next.push(() => {
            throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        });

        await expect(handle.end()).resolves.toBe(false);

        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining("Could not end this run's Qlik Sense session")
        );
        expect(calls()).toEqual([
            'POST /qps/form/session',
            `DELETE /qps/form/session/${madeIds()[0]}`,
        ]);
        expect(qps.sessions.has('their-own-browser-session')).toBe(true);
    });

    test('an interrupt ends the session at once, before the run unwinds to its finally', async () => {
        await startQpsSessionSignIn(fakePage(), baseOptions());

        markInterrupted('SIGINT');
        // The signal handler runs the registered actions; markInterrupted only sets the flag.
        const { runInterruptActions } = await import('../../util/interrupt.js');
        runInterruptActions();
        await new Promise((resolve) => setImmediate(resolve));

        expect(qps.sessions.size).toBe(0);
        // Inside the shutdown watchdog's eight seconds.
        expect(qps.requests.at(-1).timeout).toBe(5000);
    });

    test('a session made after the interrupt arrived is ended straight away too', async () => {
        markInterrupted('SIGINT');

        // The fake proxy makes the session even though the create was stopped, as a proxy that
        // had the request before the stop would.
        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow(
            'The run was interrupted while a Qlik Sense session was being made'
        );

        expect(calls()).toEqual([
            'POST /qps/form/session',
            `DELETE /qps/form/session/${madeIds()[0]}`,
        ]);
        expect(qps.sessions.size).toBe(0);
    });
});

describe('a create that fails without an answer still ends the session it may have made', () => {
    /**
     * A proxy that makes the session, then loses the answer.
     *
     * @param {Function} lose - Called after the session is made; throws or answers.
     *
     * @returns {Function} An override for the fake proxy's next call.
     */
    const makesItThen = (lose) => async (config) => {
        connectThrough(config);
        qps.sessions.set(config.data.SessionId, 'ACME\\svc_thumbs');
        return lose(config);
    };

    beforeEach(() => {
        qps.sessions.set('their-own-browser-session', 'ACME\\svc_thumbs');
    });

    /**
     * Checks that only the session made with the create's own id was deleted, once.
     *
     * @returns {void}
     */
    const expectOnlyOurDelete = () => {
        const [id] = madeIds();
        expect(calls()).toEqual(['POST /qps/form/session', `DELETE /qps/form/session/${id}`]);
        expect(qps.requests[1].timeout).toBe(5000);
        expect([...qps.sessions.keys()]).toEqual(['their-own-browser-session']);
    };

    test('a timed-out create is followed by one delete of its id, and never /qps/user', async () => {
        qps.next.push(
            makesItThen(() => {
                throw Object.assign(new Error('timeout of 10000ms exceeded'), {
                    code: 'ECONNABORTED',
                });
            })
        );

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error).toBeInstanceOf(QseowError);
        expect(error.message).toContain('The proxy API did not answer in time.');
        expectOnlyOurDelete();
    });

    test('an interrupt during the create stops it, and the session is ended by its id', async () => {
        const { runInterruptActions } = await import('../../util/interrupt.js');
        qps.next.push(
            makesItThen((config) => {
                markInterrupted('SIGINT');
                runInterruptActions();
                // The action stops the call rather than racing it with a delete of its own.
                expect(config.signal.aborted).toBe(true);
                expect(qps.requests).toHaveLength(1);
                throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });
            })
        );

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error.message).toContain('The run was interrupted.');
        expect(error.message).not.toContain('reach port');
        expectOnlyOurDelete();
    });

    test('a reset after the request was sent is followed by one delete of its id', async () => {
        qps.next.push(
            makesItThen(() => {
                throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            })
        );

        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow(
            'Could not make a Qlik Sense session'
        );
        expectOnlyOurDelete();
    });

    test('a server error is followed by one delete of its id', async () => {
        qps.next.push(makesItThen(() => ({ status: 500, data: 'Internal error' })));

        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow('HTTP 500');
        expectOnlyOurDelete();
    });

    test('a connection that never opens times out having sent nothing: no delete, no warning', async () => {
        // A firewall that drops the connection attempt: no handshake, then the timeout.
        qps.next.push(() => {
            throw Object.assign(new Error('timeout of 10000ms exceeded'), {
                code: 'ECONNABORTED',
            });
        });

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error).toBeInstanceOf(QseowError);
        expect(error.message).toContain('reach port 4243');
        expect(error.message).not.toContain('did not answer in time');
        expect(calls()).toEqual(['POST /qps/form/session']);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('an interrupt while the connection hangs sent nothing: no delete, no warning', async () => {
        const { runInterruptActions } = await import('../../util/interrupt.js');
        qps.next.push((config) => {
            markInterrupted('SIGINT');
            runInterruptActions();
            expect(config.signal.aborted).toBe(true);
            throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });
        });

        const error = await startQpsSessionSignIn(fakePage(), baseOptions()).catch((e) => e);

        expect(error.message).toContain('The run was interrupted.');
        expect(calls()).toEqual(['POST /qps/form/session']);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('a refused connection sent nothing, so nothing is deleted or warned about', async () => {
        qps.next.push(() => {
            throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:4243'), {
                code: 'ECONNREFUSED',
            });
        });

        await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow(
            'reach port 4243'
        );
        expect(calls()).toEqual(['POST /qps/form/session']);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test.each([
        ['on the error', (code) => Object.assign(new Error('self-signed certificate'), { code })],
        [
            'on its cause',
            (code) =>
                new Error('request failed', {
                    cause: Object.assign(new Error('self-signed certificate'), { code }),
                }),
        ],
    ])(
        'a server certificate that fails verification sent nothing (TLS code %s), so nothing is deleted',
        async (_where, failure) => {
            qps.next.push(() => {
                throw failure('DEPTH_ZERO_SELF_SIGNED_CERT');
            });

            await expect(startQpsSessionSignIn(fakePage(), baseOptions())).rejects.toThrow(
                'Could not make a Qlik Sense session'
            );
            expect(calls()).toEqual(['POST /qps/form/session']);
            expect(logger.warn).not.toHaveBeenCalled();
        }
    );

    test('an unreadable certificate sent nothing, so nothing is deleted', async () => {
        await expect(
            startQpsSessionSignIn(fakePage(), baseOptions({ certkeyfile: '/no/such/key.pem' }))
        ).rejects.toThrow('Could not make a Qlik Sense session');
        expect(calls()).toEqual([]);
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

describe('assertQpsSessionSignedIn', () => {
    const loginSelectors = { username: '#username-input' };
    const params = (overrides = {}) => ({
        options: baseOptions(),
        cookieName: 'X-Qlik-Session-form',
        httpFailure: null,
        loginSelectors,
        readSessionUser: async () => ({ userDirectory: 'ACME', userId: 'svc_thumbs' }),
        logPrefix: 'QSEOW APP',
        ...overrides,
    });

    test('returns who the page is signed in as, compared case-insensitively', async () => {
        await expect(
            assertQpsSessionSignedIn(
                fakePage(),
                params({
                    readSessionUser: async () => ({ userDirectory: 'acme', userId: 'SVC_THUMBS' }),
                })
            )
        ).resolves.toBe('acme\\SVC_THUMBS');
    });

    test('the access-pass page fails authentication with that message, not a sheet failure', async () => {
        const page = fakePage({
            // Where Qlik Sense sends a user without an access pass: away from the app.
            url: () => 'https://sense.example.com/form/hub/',
            evaluate: jest
                .fn()
                .mockResolvedValue('You cannot access Qlik Sense because you have no access pass.'),
        });

        const error = await assertQpsSessionSignedIn(page, params()).catch((e) => e);

        expect(error).toBeInstanceOf(QseowError);
        expect(error.message).toBe(
            'QSEOW APP: not signed in with --login-method session: the proxy accepted the session, ' +
                'but Qlik Sense says ACME\\svc_thumbs has no access pass. Give ACME\\svc_thumbs an ' +
                'access pass under License management in the QMC, or use a user who has one, then ' +
                'run again.'
        );
    });

    test('the access-pass page wins over the HTTP status it came with', async () => {
        const page = fakePage({
            evaluate: jest.fn().mockResolvedValue('Sorry - you have no access pass.'),
        });

        await expect(
            assertQpsSessionSignedIn(page, params({ httpFailure: 'opening x ended on HTTP 403' }))
        ).rejects.toThrow('no access pass');
    });

    describe('on an app page', () => {
        // An app page with this text of its own, and with Qlik Sense's error dialog over it if
        // `dialog` has lines. Only the dialog's reader asks the page with selectors.
        const appPage = ({ text = 'Sales overview', dialog = null }) =>
            fakePage({
                url: () => 'https://sense.example.com/form/sense/app/app-1/overview',
                evaluate: jest.fn(async (_inPage, ...selectors) =>
                    selectors.length > 0 ? dialog : text
                ),
            });

        test('the error dialog about the access pass gets the same message, with the advice', async () => {
            // The lines May 2026 shows, over the app the browser asked for.
            const page = appPage({
                dialog: [
                    'An error occurred',
                    'You cannot access Qlik Sense because you have no access pass.',
                ],
            });
            const readSessionUser = jest.fn();

            const error = await assertQpsSessionSignedIn(page, params({ readSessionUser })).catch(
                (e) => e
            );

            expect(error).toBeInstanceOf(QseowError);
            expect(error.message).toContain(
                'Qlik Sense says ACME\\svc_thumbs has no access pass. Give ACME\\svc_thumbs an ' +
                    'access pass under License management in the QMC'
            );
            expect(readSessionUser).not.toHaveBeenCalled();
        });

        test("the app's own text is never taken for that message", async () => {
            // The app's description is part of the overview's text.
            const page = appPage({ text: 'If you have no access pass, contact IT.' });

            await expect(assertQpsSessionSignedIn(page, params())).resolves.toBe(
                'ACME\\svc_thumbs'
            );
        });

        test('an error dialog about something else is left to the check of the app', async () => {
            const page = appPage({ dialog: ['An error occurred', 'Access is denied.'] });

            await expect(assertQpsSessionSignedIn(page, params())).resolves.toBe(
                'ACME\\svc_thumbs'
            );
        });
    });

    test('a hub address that carries an app URL in its query is still checked', async () => {
        const page = fakePage({
            url: () =>
                'https://sense.example.com/form/hub/?returnTo=%2Fform%2Fsense%2Fapp%2Fapp-1#/sense/app/app-1',
            evaluate: jest
                .fn()
                .mockResolvedValue('You cannot access Qlik Sense because you have no access pass.'),
        });

        await expect(assertQpsSessionSignedIn(page, params())).rejects.toThrow('no access pass');
    });

    test('an app that only talks about access passes is not taken for the access-pass page', async () => {
        const page = fakePage({
            evaluate: jest.fn().mockResolvedValue('Licences\nUsers with no access pass\nUsage'),
        });

        await expect(assertQpsSessionSignedIn(page, params())).resolves.toBe('ACME\\svc_thumbs');
    });

    test('an HTTP error page is reported as such', async () => {
        await expect(
            assertQpsSessionSignedIn(
                fakePage(),
                params({ httpFailure: 'opening x ended on HTTP 401' })
            )
        ).rejects.toThrow('not signed in with --login-method session: opening x ended on HTTP 401');
    });

    test('the login form means the proxy did not find the session cookie', async () => {
        const page = fakePage({ $: jest.fn().mockResolvedValue({}) });

        await expect(assertQpsSessionSignedIn(page, params())).rejects.toThrow(
            'did not find the session in the X-Qlik-Session-form cookie'
        );
    });

    test('no user from /qps/user, or another user, is not signed in', async () => {
        await expect(
            assertQpsSessionSignedIn(fakePage(), params({ readSessionUser: async () => null }))
        ).rejects.toThrow('did not name a signed-in user');

        await expect(
            assertQpsSessionSignedIn(
                fakePage(),
                params({ readSessionUser: async () => ({ userDirectory: 'ACME', userId: 'bob' }) })
            )
        ).rejects.toThrow('signed in as ACME\\bob, not as ACME\\svc_thumbs');
    });
});

describe('resolveQpsSessionCookieName', () => {
    test('passes an ambiguous prefix on as an error rather than guessing', async () => {
        qrsGet.mockResolvedValue({
            statusCode: 200,
            body: [proxy(), proxy({ sessionCookieHeaderName: 'Other' })],
        });

        await expect(resolveQpsSessionCookieName(baseOptions())).rejects.toThrow(
            '2 virtual proxies have the prefix "form"'
        );
    });
});

describe('no secret reaches a log line or a message', () => {
    test('the session id and the key never appear, at any level, on any path', async () => {
        const messages = [];
        const capture = async (fn) => {
            try {
                await fn();
            } catch (err) {
                messages.push(err.message, String(err.stack));
            }
        };

        // Success, then end.
        const handle = await startQpsSessionSignIn(fakePage(), baseOptions());
        await handle.end();
        // A proxy that echoes the id in its refusal, on create and on end.
        qps.next.push((config) => ({ status: 400, data: `Bad session ${config.data.SessionId}` }));
        await capture(() => startQpsSessionSignIn(fakePage(), baseOptions()));
        // The same echo in upper case, as a .NET service may format a GUID.
        qps.next.push((config) => ({
            status: 400,
            data: `Bad session ${config.data.SessionId.toUpperCase()}`,
        }));
        await capture(() => startQpsSessionSignIn(fakePage(), baseOptions()));
        const second = await startQpsSessionSignIn(fakePage(), baseOptions());
        qps.next.push((config) => ({ status: 500, data: `Failed for ${config.url}` }));
        await second.end();
        // A cookie that cannot be set, and a network failure on create.
        await capture(() =>
            startQpsSessionSignIn(
                fakePage({ setCookie: jest.fn().mockRejectedValue(new Error('closed')) }),
                baseOptions()
            )
        );
        qps.next.push(() => {
            throw new Error('socket hang up');
        });
        await capture(() => startQpsSessionSignIn(fakePage(), baseOptions()));

        const ids = madeIds();
        expect(ids.length).toBeGreaterThanOrEqual(4);
        const everything = [...logged.map((entry) => entry.text), ...messages].join('\n');
        for (const id of ids) {
            expect(everything.toLowerCase()).not.toContain(id.toLowerCase());
        }
        expect(everything).not.toContain(CERT_KEY_CONTENT);
        // And the echo was turned into something an administrator can still read.
        expect(everything).toContain('Bad session [session id]');
    });
});

describe('a failed delete by id never becomes a delete-all', () => {
    // `DELETE /qps/user` ends every session the user has on the virtual proxy. For a session BSI
    // made it must stay out of reach on every outcome of the delete by id: refused, unreachable,
    // or too slow. The real handle, through the real logout, against the fake proxy.
    const failures = [
        ['an HTTP 500', () => ({ status: 500, data: 'Internal error' })],
        [
            'a network error',
            () => {
                throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            },
        ],
        [
            'a timeout',
            () => {
                throw Object.assign(new Error('timeout of 10000ms exceeded'), {
                    code: 'ECONNABORTED',
                });
            },
        ],
    ];

    /**
     * A signed-in page whose every way of reaching the proxy is watched.
     *
     * @returns {object} The page.
     */
    const signedInPage = () =>
        fakePage({
            goto: jest.fn().mockResolvedValue(null),
            $: jest.fn().mockResolvedValue(null),
            $$: jest.fn().mockResolvedValue([]),
            waitForSelector: jest.fn().mockResolvedValue(null),
            click: jest.fn().mockResolvedValue(undefined),
        });

    describe.each([
        ['qseowLogout', (page, options) => qseowLogout(page, options, '#menu', '#legacy')],
        [
            'qseowLogoutQuietly',
            (page, options) => qseowLogoutQuietly(page, options, '#menu', '#legacy'),
        ],
    ])('%s', (_name, logout) => {
        test.each(failures)('%s is logged and left there', async (_label, fail) => {
            qps.sessions.set('their-own-browser-session', 'ACME\\svc_thumbs');
            const page = signedInPage();
            const handle = await startQpsSessionSignIn(page, baseOptions());
            const [id] = madeIds();
            qps.next.push(fail);

            const outcome = await logout(
                page,
                buildQseowLogoutOptions(baseOptions(), {
                    hubUrl: 'https://sense.example.com/form/hub',
                    pageTimeout: 1000,
                    qpsSession: handle,
                })
            );

            if (outcome !== undefined) {
                expect(outcome).toBe(false);
            }
            // One delete, by id, and no other call: not /qps/user from Node, not from the page,
            // not through the hub's menu, and not a second try.
            expect(calls()).toEqual(['POST /qps/form/session', `DELETE /qps/form/session/${id}`]);
            expect(page.evaluate).not.toHaveBeenCalled();
            expect(page.goto).not.toHaveBeenCalled();
            expect(page.click).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('It stays until Qlik Sense times it out')
            );
            expect(qps.sessions.has('their-own-browser-session')).toBe(true);
        });
    });
});
