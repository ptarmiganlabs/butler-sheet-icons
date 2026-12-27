import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../globals.js', () => ({
    bsiExecutablePath: '/opt/bsi',
    logger: { debug: jest.fn() },
}));

const axiosMock = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: axiosMock }));

// The virtual proxy lookup goes through QRS; only its Get is used.
const qrsGet = jest.fn();
const qrsConfigs = [];
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: class {
        /**
         * Records the connection the lookup built.
         *
         * @param {object} config - QRS connection.
         */
        constructor(config) {
            qrsConfigs.push(config);
        }

        /**
         * Answers a QRS read.
         *
         * @param {string} path - QRS path.
         *
         * @returns {Promise<object>} The canned response.
         */
        Get(path) {
            return qrsGet(path);
        }
    },
}));

const {
    AMBIGUOUS_VIRTUAL_PROXY,
    QSEOW_DEFAULT_QPS_PORT,
    QSEOW_HEADER_AUTH_METHODS,
    QSEOW_QPS_API_TIMEOUT_MS,
    createQpsSession,
    defaultQpsSessionCookieName,
    deleteQpsSession,
    describeVirtualProxyAuthMethod,
    findQpsSessionCookie,
    isQpsApiUnreachable,
    qpsSessionCookieName,
    readVirtualProxySessionConfig,
} = await import('../qseow-qps-session.js');
const { CertError } = await import('../../util/errors.js');

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-qps-test-'));
const certfile = path.join(certDir, 'client.pem');
const certkeyfile = path.join(certDir, 'client_key.pem');
fs.writeFileSync(certfile, 'test certificate');
fs.writeFileSync(certkeyfile, 'test key');

afterAll(() => {
    fs.rmSync(certDir, { recursive: true, force: true });
});

beforeEach(() => {
    axiosMock.mockReset();
    qrsGet.mockReset();
    qrsConfigs.length = 0;
});

describe('defaultQpsSessionCookieName', () => {
    test.each([
        [undefined, 'X-Qlik-Session'],
        ['', 'X-Qlik-Session'],
        ['form', 'X-Qlik-Session-form'],
        // The same normalisation as every other use of --prefix.
        ['/form/', 'X-Qlik-Session-form'],
    ])('prefix %p uses %s', (prefix, expected) => {
        expect(defaultQpsSessionCookieName(prefix)).toBe(expected);
    });
});

describe('findQpsSessionCookie', () => {
    const session = { name: 'X-Qlik-Session', value: 'default-id' };
    const formSession = { name: 'X-Qlik-Session-form', value: 'form-id' };

    test('prefers the conventional name for the prefix', () => {
        expect(findQpsSessionCookie([session, formSession], 'form')).toBe(formSession);
        expect(findQpsSessionCookie([formSession, session], '')).toBe(session);
    });

    test('matches the conventional name case-insensitively', () => {
        const cookie = { name: 'x-qlik-session-FORM', value: 'id' };
        expect(findQpsSessionCookie([cookie, session], 'form')).toBe(cookie);
    });

    test('takes the only Qlik session cookie when the name was changed from the default', () => {
        const renamed = { name: 'X-Qlik-Session-Custom', value: 'custom-id' };
        expect(findQpsSessionCookie([{ name: 'other', value: 'x' }, renamed], 'form')).toBe(
            renamed
        );
    });

    test('returns nothing rather than guess between two unconventional cookies', () => {
        expect(
            findQpsSessionCookie(
                [
                    { name: 'X-Qlik-Session-a', value: 'a' },
                    { name: 'X-Qlik-Session-b', value: 'b' },
                ],
                'form'
            )
        ).toBeUndefined();
    });

    test('ignores empty values and tolerates no cookies at all', () => {
        expect(findQpsSessionCookie([{ name: 'X-Qlik-Session', value: '' }], '')).toBeUndefined();
        expect(findQpsSessionCookie([], '')).toBeUndefined();
        expect(findQpsSessionCookie(undefined, '')).toBeUndefined();
    });
});

describe('deleteQpsSession', () => {
    const target = {
        host: 'sense.example.com',
        sessionId: 'a b/c',
        certfile,
        certkeyfile,
    };

    test('defaults to port 4243 and the API timeout, and encodes the session id', async () => {
        axiosMock.mockResolvedValueOnce({ status: 200, data: { LastSessionForUser: true } });

        await expect(deleteQpsSession(target)).resolves.toEqual({
            status: 200,
            lastSessionForUser: true,
            message: undefined,
        });

        const request = axiosMock.mock.calls[0][0];
        expect(QSEOW_DEFAULT_QPS_PORT).toBe(4243);
        expect(request.url).toMatch(
            /^https:\/\/sense\.example\.com:4243\/qps\/session\/a%20b%2Fc\?xrfkey=[a-f0-9]{16}$/
        );
        expect(request.timeout).toBe(QSEOW_QPS_API_TIMEOUT_MS);
        // Every status resolves; the caller decides what each one means.
        expect(request.validateStatus(500)).toBe(true);
        // Matches the engine and QRS connections, which do not verify the server name either.
        expect(request.httpsAgent.options.rejectUnauthorized).toBe(false);
    });

    test("returns the proxy's text for a status it did not answer with JSON", async () => {
        axiosMock.mockResolvedValueOnce({ status: 404, data: "No session with id 'x' found." });

        await expect(deleteQpsSession(target)).resolves.toEqual({
            status: 404,
            lastSessionForUser: undefined,
            message: "No session with id 'x' found.",
        });
    });

    test('lets a network failure through, since it is not about the session', async () => {
        axiosMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

        await expect(deleteQpsSession(target)).rejects.toThrow('ECONNREFUSED');
    });

    test('gives up on a call that never answers, and says it timed out', async () => {
        // What a firewall that drops the connection attempt looks like to axios: nothing,
        // until the request's own signal aborts it with a bare "canceled". A real, short
        // timeout rather than fake timers, because AbortSignal.timeout runs on Node's own clock.
        axiosMock.mockImplementationOnce(
            (config) =>
                new Promise((_resolve, reject) => {
                    config.signal.addEventListener('abort', () => {
                        reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
                    });
                })
        );

        const started = Date.now();
        const error = await deleteQpsSession({ ...target, timeoutMs: 50 }).catch((err) => err);

        expect(Date.now() - started).toBeLessThan(2000);
        expect(error.code).toBe('ETIMEDOUT');
        expect(error.message).toBe('No answer from sense.example.com:4243 within 0.05 s');
        expect(error.message).not.toContain('canceled');
        expect(isQpsApiUnreachable(error)).toBe(true);
        // No connection was opened, so nothing can have been sent.
        expect(error.connected).toBe(false);
    });

    test('says a timeout came after the TLS connection opened, when it did', async () => {
        axiosMock.mockImplementationOnce((config) => {
            const socket = new EventEmitter();
            const open = jest
                .spyOn(https.Agent.prototype, 'createConnection')
                .mockReturnValue(socket);
            try {
                expect(config.httpsAgent.createConnection({})).toBe(socket);
            } finally {
                open.mockRestore();
            }
            socket.emit('secureConnect');
            return Promise.reject(
                Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' })
            );
        });

        await expect(deleteQpsSession(target)).rejects.toMatchObject({
            code: 'ETIMEDOUT',
            connected: true,
        });
    });

    test("reports axios's own response timeout the same way", async () => {
        axiosMock.mockRejectedValueOnce(
            Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' })
        );

        await expect(deleteQpsSession(target)).rejects.toMatchObject({
            code: 'ETIMEDOUT',
            message: 'No answer from sense.example.com:4243 within 10 s',
        });
    });

    test('throws a CertError, without calling the API, when the key cannot be read', async () => {
        const error = await deleteQpsSession({
            ...target,
            certkeyfile: path.join(certDir, 'missing-key.pem'),
        }).catch((err) => err);

        expect(error).toBeInstanceOf(CertError);
        expect(error.message).toContain('missing-key.pem');
        expect(axiosMock).not.toHaveBeenCalled();
    });
});

describe('isQpsApiUnreachable', () => {
    test.each([
        ['ECONNREFUSED', true],
        ['EHOSTUNREACH', true],
        ['ENETUNREACH', true],
        ['ENOTFOUND', true],
        ['EAI_AGAIN', true],
        ['ETIMEDOUT', true],
        // Reached, but this one call failed.
        ['ECONNRESET', false],
        ['ERR_TLS_CERT_ALTNAME_INVALID', false],
        [undefined, false],
    ])('code %p is unreachable: %p', (code, expected) => {
        expect(isQpsApiUnreachable(Object.assign(new Error('x'), { code }))).toBe(expected);
    });

    test('looks at the cause too, and tolerates non-errors', () => {
        expect(isQpsApiUnreachable(new Error('x', { cause: { code: 'ECONNREFUSED' } }))).toBe(true);
        expect(isQpsApiUnreachable(undefined)).toBe(false);
        expect(isQpsApiUnreachable('ECONNREFUSED')).toBe(false);
    });
});

describe('createQpsSession (issue #1259)', () => {
    const target = {
        host: 'sense.example.com',
        prefix: '/form/',
        userDirectory: 'ACME',
        userId: 'svc thumbnails',
        certfile,
        certkeyfile,
    };

    test('posts the user with a fresh random id, and returns that id', async () => {
        axiosMock.mockResolvedValue({ status: 201, data: { SessionId: 'echo' } });

        const first = await createQpsSession(target);
        const second = await createQpsSession(target);

        expect(first.status).toBe(201);
        expect(first.sessionId).toMatch(/^[0-9a-f-]{36}$/);
        // Never one the user already has: a new id every time.
        expect(second.sessionId).not.toBe(first.sessionId);

        const request = axiosMock.mock.calls[0][0];
        expect(request.method).toBe('post');
        expect(request.url).toMatch(
            /^https:\/\/sense\.example\.com:4243\/qps\/form\/session\?xrfkey=[a-f0-9]{16}$/
        );
        expect(request.data).toEqual({
            UserDirectory: 'ACME',
            UserId: 'svc thumbnails',
            Attributes: [],
            SessionId: first.sessionId,
        });
        expect(request.headers['Content-Type']).toBe('application/json');
        expect(request.headers['X-Qlik-Xrfkey']).toBe(request.url.split('xrfkey=')[1]);
        expect(request.validateStatus(403)).toBe(true);
    });

    test("returns a refusal's status and text rather than throwing", async () => {
        axiosMock.mockResolvedValueOnce({ status: 403, data: 'Forbidden' });

        await expect(createQpsSession(target)).resolves.toMatchObject({
            status: 403,
            message: 'Forbidden',
        });
    });

    test('lets a network failure through, and times out like the delete', async () => {
        axiosMock.mockRejectedValueOnce(
            Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
        );
        const error = await createQpsSession(target).catch((err) => err);
        expect(isQpsApiUnreachable(error)).toBe(true);

        axiosMock.mockRejectedValueOnce(
            Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' })
        );
        await expect(createQpsSession(target)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    });
});

describe('qpsSessionCookieName (issue #1259)', () => {
    test.each([
        [
            { configuredName: 'X-Qlik-Session-form', prefix: 'form', secure: true },
            'X-Qlik-Session-form',
        ],
        [{ configuredName: 'MySenseCookie', prefix: 'form', secure: true }, 'MySenseCookie'],
        // Nothing usable from QRS: the convention for the prefix.
        [{ configuredName: '', prefix: 'form', secure: true }, 'X-Qlik-Session-form'],
        [{ configuredName: undefined, prefix: '', secure: true }, 'X-Qlik-Session'],
        // Over plain HTTP the proxy reads the name with -HTTP added.
        [{ configuredName: 'X-Qlik-Session', prefix: '', secure: false }, 'X-Qlik-Session-HTTP'],
        [{ prefix: 'form', secure: false }, 'X-Qlik-Session-form-HTTP'],
    ])('%p gives %s', (params, expected) => {
        expect(qpsSessionCookieName(params)).toBe(expected);
    });
});

describe('describeVirtualProxyAuthMethod', () => {
    test('names the QRS enum values, and an unknown one by its number', () => {
        expect(describeVirtualProxyAuthMethod(0)).toBe('Ticket');
        expect(describeVirtualProxyAuthMethod(1)).toBe('HeaderStaticUserDirectory');
        expect(describeVirtualProxyAuthMethod(2)).toBe('HeaderDynamicUserDirectory');
        expect(describeVirtualProxyAuthMethod(4)).toBe('JWT');
        expect(describeVirtualProxyAuthMethod(9)).toBe('unknown (9)');
        expect(QSEOW_HEADER_AUTH_METHODS).toEqual([1, 2]);
    });
});

describe('readVirtualProxySessionConfig (issue #1259)', () => {
    const options = {
        host: 'sense.example.com',
        qrsport: 4242,
        certfile,
        certkeyfile,
        apiuserdir: 'INTERNAL',
        apiuserid: 'sa_api',
        prefix: '/Form/',
    };

    test('filters on the normalised prefix, as the API user, and reads the two facts', async () => {
        qrsGet.mockResolvedValueOnce({
            statusCode: 200,
            body: [
                {
                    prefix: 'form',
                    description: 'Form login',
                    authenticationMethod: 0,
                    sessionCookieHeaderName: 'X-Qlik-Session-form',
                },
            ],
        });

        await expect(readVirtualProxySessionConfig(options)).resolves.toEqual({
            found: true,
            sessionCookieHeaderName: 'X-Qlik-Session-form',
            authenticationMethod: 0,
            description: 'Form login',
        });

        expect(decodeURIComponent(qrsGet.mock.calls[0][0])).toBe(
            "virtualproxyconfig/full?filter=prefix eq 'Form'"
        );
        expect(qrsConfigs[0].headers['X-Qlik-User']).toBe('UserDirectory=INTERNAL;UserId=sa_api');
    });

    test('the default virtual proxy is the one with an empty prefix', async () => {
        qrsGet.mockResolvedValueOnce({ statusCode: 200, body: [] });

        await expect(readVirtualProxySessionConfig({ ...options, prefix: '' })).resolves.toEqual({
            found: false,
        });
        expect(decodeURIComponent(qrsGet.mock.calls[0][0])).toBe(
            "virtualproxyconfig/full?filter=prefix eq ''"
        );
    });

    test('accepts several proxies with the prefix when they agree, and refuses when not', async () => {
        const proxy = { prefix: 'form', authenticationMethod: 0, sessionCookieHeaderName: 'A' };
        qrsGet.mockResolvedValueOnce({ statusCode: 200, body: [proxy, { ...proxy }] });
        await expect(readVirtualProxySessionConfig(options)).resolves.toMatchObject({
            found: true,
            sessionCookieHeaderName: 'A',
        });

        qrsGet.mockResolvedValueOnce({
            statusCode: 200,
            body: [proxy, { ...proxy, authenticationMethod: 1 }],
        });
        await expect(readVirtualProxySessionConfig(options)).rejects.toMatchObject({
            code: AMBIGUOUS_VIRTUAL_PROXY,
        });
    });

    test('a QRS error is an error, not "no such proxy"', async () => {
        qrsGet.mockResolvedValueOnce({ statusCode: 403, body: 'Forbidden' });

        await expect(readVirtualProxySessionConfig(options)).rejects.toThrow('status 403');
    });
});
