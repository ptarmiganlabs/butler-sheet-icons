import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

const logger = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    verbose: jest.fn(),
    warn: jest.fn(),
};
const sleep = jest.fn().mockResolvedValue(undefined);

// `bsiExecutablePath` because the QPS session module resolves certificate paths against it.
jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    sleep,
    bsiExecutablePath: '/opt/bsi',
}));

// The HTTP client is the only thing mocked on the QPS API path, so the cookie selection, the
// URL and the certificate handling below are the real ones.
const axiosMock = jest.fn();
jest.unstable_mockModule('axios', () => ({ default: axiosMock }));

const {
    QSEOW_LOGOUT_API_TIMEOUT_MS,
    QSEOW_LOGOUT_BUTTON_SELECTOR,
    buildQseowLogoutOptions,
    endQseowSessionById,
    qseowLogout,
    qseowLogoutQuietly,
    resetQpsSessionApiState,
} = await import('../qseow-logout.js');

// Real files, because the module reads them; the HTTP client is mocked, so their content is
// never offered to a server.
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-logout-test-'));
const certfile = path.join(certDir, 'client.pem');
const certkeyfile = path.join(certDir, 'client_key.pem');
fs.writeFileSync(certfile, 'test certificate');
fs.writeFileSync(certkeyfile, 'test key');

afterAll(() => {
    fs.rmSync(certDir, { recursive: true, force: true });
});

beforeEach(() => {
    resetQpsSessionApiState();
});

/**
 * Builds a page mock for the API and hub logout paths.
 *
 * @param {Array<{name: string, value: string}>} [cookies] - What the browser context holds.
 *
 * @returns {object} Puppeteer-shaped page mock.
 */
const buildPage = (cookies = [{ name: 'X-Qlik-Session', value: 'session-a' }]) => {
    const userMenuButton = { click: jest.fn().mockResolvedValue(undefined) };
    const logoutButton = { click: jest.fn().mockResolvedValue(undefined) };
    const readCookies = jest.fn().mockResolvedValue(cookies);

    return {
        browserContext: jest.fn(() => ({ cookies: readCookies })),
        readCookies,
        evaluate: jest.fn().mockResolvedValue(204),
        goto: jest.fn().mockResolvedValue(undefined),
        waitForSelector: jest.fn().mockResolvedValue(undefined),
        $$: jest.fn().mockResolvedValueOnce([userMenuButton]).mockResolvedValueOnce([logoutButton]),
        userMenuButton,
        logoutButton,
    };
};

const logoutOptions = {
    prefix: '',
    hubUrl: 'https://sense.example.com/form/hub',
    pageTimeout: 90000,
    pagewait: 0,
    senseRelease: { label: '2026-May', source: 'detected', buildVersion: '31.62.3.0' },
};
const hubUserPageButton =
    'xpath/.//*[@id="q-hub-toolbar"]/div[2]/div[5]/div/div/div/button/span/span';
const legacyLogoutButton = 'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[4]/span[2]';

describe('qseowLogout', () => {
    test('uses the QPS API and does not open the hub when it returns 204', async () => {
        const page = buildPage();

        await expect(qseowLogout(page, logoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(page.evaluate).toHaveBeenCalledTimes(1);
        const [evaluateFn, path, xrfKey, timeoutMs] = page.evaluate.mock.calls[0];
        expect(path).toBe('/qps/user');
        expect(xrfKey).toMatch(/^[a-f0-9]{16}$/);
        expect(timeoutMs).toBe(QSEOW_LOGOUT_API_TIMEOUT_MS);
        expect(page.goto).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();

        const fetchMock = jest.fn().mockResolvedValue({ status: 204 });
        const previousFetch = globalThis.fetch;
        globalThis.fetch = fetchMock;

        try {
            await evaluateFn(path, xrfKey, timeoutMs);
        } finally {
            globalThis.fetch = previousFetch;
        }

        expect(fetchMock).toHaveBeenCalledWith(`${path}?xrfkey=${xrfKey}`, {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { 'X-Qlik-Xrfkey': xrfKey },
            signal: expect.any(Object),
        });
    });

    test('includes the virtual proxy prefix in the QPS API path', async () => {
        const page = buildPage();

        await qseowLogout(page, { ...logoutOptions, prefix: 'form' }, hubUserPageButton);

        expect(page.evaluate.mock.calls[0][1]).toBe('/form/qps/user');
    });

    test('aborts a hung API request at the configured timeout and reaches the DOM fallback', async () => {
        const page = buildPage();
        const fetchMock = jest.fn().mockImplementation(
            (_url, requestOptions) =>
                new Promise((_resolve, reject) => {
                    requestOptions.signal.addEventListener('abort', () => {
                        const error = new Error('The operation was aborted');
                        error.name = 'AbortError';
                        reject(error);
                    });
                })
        );
        const previousFetch = globalThis.fetch;
        globalThis.fetch = fetchMock;
        page.evaluate.mockImplementation((evaluateFn, ...args) => evaluateFn(...args));
        jest.useFakeTimers();

        try {
            const logoutPromise = qseowLogout(page, logoutOptions, hubUserPageButton);
            await Promise.resolve();
            jest.advanceTimersByTime(QSEOW_LOGOUT_API_TIMEOUT_MS);

            await expect(logoutPromise).resolves.toBe(true);
            expect(page.goto).toHaveBeenCalledWith(logoutOptions.hubUrl, {
                waitUntil: 'networkidle2',
                timeout: logoutOptions.pageTimeout,
            });
            expect(logger.info).toHaveBeenCalledWith(
                expect.stringContaining('operation was aborted')
            );
        } finally {
            jest.useRealTimers();
            globalThis.fetch = previousFetch;
        }
    });

    test('treats a navigation during the API request as a successful logout', async () => {
        const page = buildPage();
        page.evaluate.mockRejectedValue(
            new Error('Execution context was destroyed, most likely because of a navigation.')
        );

        await expect(qseowLogout(page, logoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(page.goto).not.toHaveBeenCalled();
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('falls back to the stable hub logout selector after a non-204 API response', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue(400);

        await expect(qseowLogout(page, logoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(page.goto).toHaveBeenCalledWith(logoutOptions.hubUrl, {
            waitUntil: 'networkidle2',
            timeout: logoutOptions.pageTimeout,
        });
        expect(page.waitForSelector).toHaveBeenNthCalledWith(1, hubUserPageButton, {
            timeout: 15000,
        });
        expect(page.waitForSelector).toHaveBeenNthCalledWith(2, QSEOW_LOGOUT_BUTTON_SELECTOR, {
            timeout: 15000,
        });
        expect(page.logoutButton.click).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('HTTP 400'));
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('tries the legacy positional selector when the stable selector is unavailable', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue(400);
        page.waitForSelector
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('stable selector missing'))
            .mockResolvedValueOnce(undefined);

        await expect(
            qseowLogout(page, logoutOptions, hubUserPageButton, legacyLogoutButton)
        ).resolves.toBe(true);

        expect(page.waitForSelector).toHaveBeenNthCalledWith(3, legacyLogoutButton, {
            timeout: 15000,
        });
        expect(page.logoutButton.click).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(
            expect.stringContaining('Stable hub logout selector failed')
        );
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('reports both logout paths without throwing when the fallback also fails', async () => {
        const page = buildPage();
        page.evaluate.mockRejectedValue(new Error('QPS unavailable'));
        page.goto.mockRejectedValue(new Error('hub unavailable'));

        await expect(qseowLogout(page, logoutOptions, hubUserPageButton)).resolves.toBe(false);

        const loggedErrors = logger.error.mock.calls.map(([message]) => String(message)).join('\n');
        expect(loggedErrors).toContain("both the proxy session API and the hub's user menu failed");
        expect(loggedErrors).toContain(
            'made for Qlik Sense 2026-May (detected from repository build 31.62.3.0)'
        );
        // The user never set the flag, and it would change nothing: don't send them looking for it.
        expect(loggedErrors).not.toContain('--sense-version');
        expect(loggedErrors).toContain('support@ptarmiganlabs.com');
        expect(logger.debug).toHaveBeenCalled();
    });

    test.each([
        ['given', { source: 'given' }, 'given with --sense-version', false],
        ['assumed', { source: 'assumed' }, 'assumed', true],
        ['newer', { source: 'detected', buildVersion: '40.1.0.0', newer: true }, '40.1', true],
        ['one of several', { buildVersion: '31.20', candidates: ['x', 'y'] }, 'newest of 2', true],
    ])(
        'says where a release that was %s came from, and when naming it can help',
        async (_name, release, origin, canHelp) => {
            const page = buildPage();
            page.evaluate.mockRejectedValue(new Error('QPS unavailable'));
            page.goto.mockRejectedValue(new Error('hub unavailable'));

            await qseowLogout(
                page,
                { ...logoutOptions, senseRelease: { label: '2023-May', ...release } },
                hubUserPageButton
            );

            const lines = logger.error.mock.calls.map(([message]) => String(message));
            expect(lines.join('\n')).toContain(origin);
            expect(lines.some((line) => line.includes('name it with --sense-version'))).toBe(
                canHelp
            );
        }
    );
});

describe('qseowLogoutQuietly', () => {
    test('does nothing when the run never signed in', async () => {
        // Called from a finally that also runs when the sign-in itself failed. There is no
        // session to release then, and warning about it would be noise on top of the real
        // error the run is already reporting.
        await expect(
            qseowLogoutQuietly(undefined, logoutOptions, hubUserPageButton)
        ).resolves.toBeUndefined();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('releases the session when there is a page to release it from', async () => {
        const page = buildPage();

        await qseowLogoutQuietly(page, logoutOptions, hubUserPageButton);

        expect(page.evaluate).toHaveBeenCalled();
    });

    test('returns quietly when logout fails, rather than failing the caller', async () => {
        // The caller is a finally. Whatever happens here must not replace the error the block
        // is already unwinding with.
        const page = buildPage();
        page.evaluate.mockRejectedValue(new Error('QPS unavailable'));
        page.goto.mockRejectedValue(new Error('hub unavailable'));

        await expect(
            qseowLogoutQuietly(page, logoutOptions, hubUserPageButton)
        ).resolves.toBeUndefined();
    });

    test('qseowLogout reports failure by returning false, never by throwing', async () => {
        // The reason the wrapper's catch is a contract guard rather than a live bug fix.
        // If this ever starts throwing, the catch stops being theoretical - which is exactly
        // why it is there.
        const page = buildPage();
        page.evaluate.mockRejectedValue(new Error('QPS unavailable'));
        page.goto.mockRejectedValue(new Error('hub unavailable'));

        await expect(qseowLogout(page, logoutOptions, hubUserPageButton)).resolves.toBe(false);
    });
});

describe('qseowLogout ends only its own session through the QPS API (#1256)', () => {
    // What the caller passes: the connection details the QPS API needs, on top of the
    // fields the older paths use.
    const qpsLogoutOptions = {
        ...logoutOptions,
        host: 'sense.example.com',
        qpsport: '4243',
        certfile,
        certkeyfile,
        rejectUnauthorized: false,
    };

    /**
     * The one request the QPS API path made.
     *
     * @returns {object} The axios request config.
     */
    const onlyQpsRequest = () => {
        expect(axiosMock).toHaveBeenCalledTimes(1);
        return axiosMock.mock.calls[0][0];
    };

    test('ends the session named by the browser cookie and does not log out the user', async () => {
        axiosMock.mockResolvedValue({
            status: 200,
            data: { Session: { SessionId: 'session-a' }, LastSessionForUser: false },
        });
        const page = buildPage();

        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        const request = onlyQpsRequest();
        expect(request.method).toBe('delete');
        const url = new URL(request.url);
        expect(`${url.origin}${url.pathname}`).toBe(
            'https://sense.example.com:4243/qps/session/session-a'
        );
        const xrfKey = url.searchParams.get('xrfkey');
        expect(xrfKey).toMatch(/^[a-f0-9]{16}$/);
        expect(request.headers).toEqual({ 'X-Qlik-Xrfkey': xrfKey });
        expect(request.httpsAgent.options.cert.toString()).toBe('test certificate');
        expect(request.httpsAgent.options.key.toString()).toBe('test key');
        expect(request.httpsAgent.options.rejectUnauthorized).toBe(false);
        // Bounded both ways: a silently dropped connection must not hold the run.
        expect(request.timeout).toBeGreaterThan(0);
        expect(request.signal).toBeInstanceOf(AbortSignal);

        // The point of the change: the logout that ends every session of the user never ran.
        expect(page.evaluate).not.toHaveBeenCalled();
        expect(page.goto).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('uses the virtual proxy prefix and --qpsport, and finds the prefixed cookie', async () => {
        axiosMock.mockResolvedValue({ status: 200, data: { LastSessionForUser: true } });
        const page = buildPage([
            { name: 'X-Qlik-Session-form', value: 'session-form' },
            { name: 'unrelated', value: 'x' },
        ]);

        await expect(
            qseowLogout(
                page,
                { ...qpsLogoutOptions, prefix: '/form/', qpsport: '14243' },
                hubUserPageButton
            )
        ).resolves.toBe(true);

        const url = new URL(onlyQpsRequest().url);
        expect(`${url.origin}${url.pathname}`).toBe(
            'https://sense.example.com:14243/qps/form/session/session-form'
        );
    });

    test('passes --rejectUnauthorized through to the certificate check', async () => {
        axiosMock.mockResolvedValue({ status: 200, data: {} });

        await qseowLogout(
            buildPage(),
            { ...qpsLogoutOptions, rejectUnauthorized: 'true' },
            hubUserPageButton
        );

        expect(onlyQpsRequest().httpsAgent.options.rejectUnauthorized).toBe(true);
    });

    test('falls back to the full logout when the QPS API cannot be reached, and says what that costs', async () => {
        axiosMock.mockRejectedValue(
            Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:4243'), {
                code: 'ECONNREFUSED',
            })
        );
        const page = buildPage();

        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(page.evaluate).toHaveBeenCalledTimes(1);
        expect(page.evaluate.mock.calls[0][1]).toBe('/qps/user');
        const info = logger.info.mock.calls.map(([message]) => String(message)).join('\n');
        expect(info).toContain('sense.example.com:4243');
        expect(info).toContain('ECONNREFUSED');
        expect(info).toContain('signs the logon user out of their other Qlik Sense sessions');
        expect(info).toContain('--qpsport');
    });

    test('does not retry an unreachable QPS API for every later logout in the run', async () => {
        // Two logouts per app with the after-overview capture: a port that drops connections
        // would otherwise cost the full timeout and the same three lines each time. The code is
        // what deleteQpsSession throws for a call that got no answer in time.
        axiosMock.mockRejectedValue(
            Object.assign(new Error('No answer from sense.example.com:4243 within 10 s'), {
                code: 'ETIMEDOUT',
            })
        );

        await qseowLogout(buildPage(), qpsLogoutOptions, hubUserPageButton);
        const infoAfterFirst = logger.info.mock.calls.length;
        const page = buildPage();
        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(axiosMock).toHaveBeenCalledTimes(1);
        expect(page.evaluate).toHaveBeenCalledTimes(1);
        expect(logger.info.mock.calls.length).toBe(infoAfterFirst);
        expect(logger.verbose).toHaveBeenCalledWith(
            expect.stringContaining('could not be reached earlier in this run')
        );
    });

    test('tries the QPS API again after a one-off failure, and explains it only once', async () => {
        // A reset connection says nothing about the next call. Remembering it would sign the
        // user out everywhere on every later app of the run - the behaviour #1256 removes.
        axiosMock
            .mockRejectedValueOnce(
                Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
            )
            .mockResolvedValueOnce({ status: 200, data: { LastSessionForUser: false } });

        const first = buildPage();
        await expect(qseowLogout(first, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);
        const second = buildPage();
        await expect(qseowLogout(second, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(axiosMock).toHaveBeenCalledTimes(2);
        expect(first.evaluate).toHaveBeenCalledTimes(1);
        // The retry succeeded, so the second logout left the user's other sessions alone.
        expect(second.evaluate).not.toHaveBeenCalled();
        const info = logger.info.mock.calls.map(([message]) => String(message)).join('\n');
        expect(info).toContain('socket hang up');
        // Reached, so the firewall advice would send the administrator the wrong way.
        expect(info).not.toContain('--qpsport');
    });

    test('falls back without blaming the endpoint when the session is already gone (404)', async () => {
        axiosMock.mockResolvedValue({
            status: 404,
            data: "No session with id 'session-a' found.",
        });

        const first = buildPage();
        await expect(qseowLogout(first, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);
        await qseowLogout(buildPage(), qpsLogoutOptions, hubUserPageButton);

        // Harmless when the session is gone (a dead cookie makes the proxy's DELETE a no-op),
        // and it still releases the session if the 404 was about some other id.
        expect(first.evaluate).toHaveBeenCalledTimes(1);
        // About one session, not the endpoint: the next logout tries the API again.
        expect(axiosMock).toHaveBeenCalledTimes(2);
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('falls back and reports the status when the QPS API refuses the call', async () => {
        axiosMock.mockResolvedValue({ status: 403, data: 'Forbidden' });
        const page = buildPage();

        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(page.evaluate).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('HTTP 403 (Forbidden)'));
    });

    test('asks again on the next logout after a refusal, but explains it once', async () => {
        axiosMock.mockResolvedValue({ status: 403, data: 'Forbidden' });

        await qseowLogout(buildPage(), qpsLogoutOptions, hubUserPageButton);
        await qseowLogout(buildPage(), qpsLogoutOptions, hubUserPageButton);

        expect(axiosMock).toHaveBeenCalledTimes(2);
        expect(logger.info).toHaveBeenCalledTimes(1);
        expect(logger.verbose).toHaveBeenCalledWith(expect.stringContaining('HTTP 403'));
    });

    test('reports an unreadable client certificate as that, not as an unreachable port', async () => {
        const page = buildPage();
        const missing = path.join(certDir, 'no-such-key.pem');

        await expect(
            qseowLogout(page, { ...qpsLogoutOptions, certkeyfile: missing }, hubUserPageButton)
        ).resolves.toBe(true);
        await qseowLogout(
            buildPage(),
            { ...qpsLogoutOptions, certkeyfile: missing },
            hubUserPageButton
        );

        expect(axiosMock).not.toHaveBeenCalled();
        expect(page.evaluate).toHaveBeenCalledTimes(1);
        const info = logger.info.mock.calls.map(([message]) => String(message)).join('\n');
        expect(info).toContain('Could not read the client certificate');
        expect(info).toContain('no-such-key.pem');
        expect(info).toContain('--certfile and --certkeyfile');
        expect(info).not.toContain('Could not reach');
        expect(info).not.toContain('--qpsport');
    });

    test('does not guess between session cookies it cannot tell apart', async () => {
        const page = buildPage([
            { name: 'X-Qlik-Session-a', value: 'one' },
            { name: 'X-Qlik-Session-b', value: 'two' },
        ]);

        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(axiosMock).not.toHaveBeenCalled();
        expect(page.evaluate).toHaveBeenCalledTimes(1);
        expect(logger.info).toHaveBeenCalledWith(
            expect.stringContaining('Could not tell which browser cookie')
        );
    });

    test('falls back quietly when the browser cookies cannot be read', async () => {
        // An interrupted run has already closed the browser; the fallback reports that case.
        const page = buildPage();
        page.readCookies.mockRejectedValue(new Error('Target closed'));

        await expect(qseowLogout(page, qpsLogoutOptions, hubUserPageButton)).resolves.toBe(true);

        expect(axiosMock).not.toHaveBeenCalled();
        expect(page.evaluate).toHaveBeenCalledTimes(1);
        expect(logger.info).not.toHaveBeenCalled();
    });

    test('never names the logon account in what it logs', async () => {
        // The run card already says who the logon user is. An account name read from the
        // environment in these lines is what CodeQL reports as clear-text logging (PR #1260).
        axiosMock.mockRejectedValue(
            Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' })
        );

        await qseowLogout(
            buildPage(),
            { ...qpsLogoutOptions, logonuserdir: 'ACME', logonuserid: 'jane' },
            hubUserPageButton
        );

        const logged = [...logger.info.mock.calls, ...logger.verbose.mock.calls]
            .map(([message]) => String(message))
            .join('\n');
        expect(logged).toContain('the logon user');
        expect(logged).not.toContain('jane');
        expect(logged).not.toContain('ACME');
    });
});

describe('buildQseowLogoutOptions', () => {
    test('carries what all three logout paths need, and nothing secret', () => {
        const built = buildQseowLogoutOptions(
            {
                host: 'sense.example.com',
                qpsport: '4243',
                prefix: 'form',
                certfile: './cert/client.pem',
                certkeyfile: './cert/client_key.pem',
                rejectUnauthorized: false,
                logonuserdir: 'ACME',
                logonuserid: 'jane',
                logonpwd: 'secret',
                pagewait: 2,
                senseVersion: '2026-May',
                appid: ['x'],
            },
            { hubUrl: 'https://sense.example.com/form/hub', pageTimeout: 90000 }
        );

        // Neither the password nor the account: the logout needs neither.
        expect(built).toEqual({
            host: 'sense.example.com',
            qpsport: '4243',
            prefix: 'form',
            certfile: './cert/client.pem',
            certkeyfile: './cert/client_key.pem',
            rejectUnauthorized: false,
            hubUrl: 'https://sense.example.com/form/hub',
            pageTimeout: 90000,
            pagewait: 2,
            senseRelease: { label: '2026-May', source: 'given' },
        });
    });
});

describe('endQseowSessionById (issue #1312)', () => {
    const options = {
        host: 'sense.example.com',
        qpsport: '4243',
        prefix: '',
        certfile,
        certkeyfile,
    };
    const unreachable = () =>
        Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:4243'), { code: 'ECONNREFUSED' });
    const said = (level) => logger[level].mock.calls.map(([message]) => String(message)).join('\n');

    beforeEach(() => {
        axiosMock.mockReset();
    });

    test.each([
        [200, 'ended'],
        [404, 'gone'],
        [403, 'failed'],
        [500, 'failed'],
    ])('HTTP %i: the session is %s', async (status, outcome) => {
        axiosMock.mockResolvedValue({ status, data: {} });

        await expect(endQseowSessionById(options, 'session-a')).resolves.toBe(outcome);
        expect(new URL(axiosMock.mock.calls[0][0].url).pathname).toBe('/qps/session/session-a');
    });

    test('has no way to end a session without a client certificate', async () => {
        await expect(
            endQseowSessionById({ ...options, certfile: undefined }, 'session-a')
        ).resolves.toBe('failed');
        expect(axiosMock).not.toHaveBeenCalled();
    });

    test('a session that is left alone is worth a verbose line, and no more', async () => {
        axiosMock.mockRejectedValue(unreachable());

        await endQseowSessionById(options, 'session-a');

        expect(said('verbose')).toContain('left for Qlik Sense to time out');
        for (const level of ['info', 'warn', 'error']) {
            expect(logger[level]).not.toHaveBeenCalled();
        }
    });

    test('says what is done instead at info, also when the port was found unreachable before', async () => {
        axiosMock.mockRejectedValue(unreachable());
        await endQseowSessionById(options, 'session-a');

        await endQseowSessionById(options, 'session-b', { consequence: 'Doing it another way.' });

        // Not tried again, and still explained: nobody has been told yet.
        expect(axiosMock).toHaveBeenCalledTimes(1);
        expect(said('info')).toContain('could not be reached earlier in this run');
        expect(said('info')).toContain('Doing it another way.');
        expect(said('info')).toContain('--qpsport');
    });

    test('never logs the session id, not even when the proxy echoes it', async () => {
        axiosMock.mockResolvedValue({ status: 500, data: "Cannot end 'session-a' now" });

        await endQseowSessionById(options, 'session-a', { consequence: 'Next.' });

        expect(said('info')).toContain("Cannot end '[session id]' now");
        for (const level of ['info', 'verbose', 'debug', 'warn', 'error']) {
            expect(said(level)).not.toContain('session-a');
        }
    });
});
