import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../../../globals.js', () => ({ bsiExecutablePath: '/opt/bsi' }));

const axiosMock = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: axiosMock }));

const {
    QSEOW_DEFAULT_QPS_PORT,
    QSEOW_QPS_API_TIMEOUT_MS,
    defaultQpsSessionCookieName,
    deleteQpsSession,
    findQpsSessionCookie,
} = await import('../qseow-qps-session.js');

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-qps-test-'));
const certfile = path.join(certDir, 'client.pem');
const certkeyfile = path.join(certDir, 'client_key.pem');
fs.writeFileSync(certfile, 'test certificate');
fs.writeFileSync(certkeyfile, 'test key');

afterAll(() => {
    fs.rmSync(certDir, { recursive: true, force: true });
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
});
