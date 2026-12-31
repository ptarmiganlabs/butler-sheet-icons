import { beforeEach, describe, expect, jest, test } from '@jest/globals';

import { httpResponse, withLoginForm } from '../../browser/test-helpers/login-page.js';

const logger = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    verbose: jest.fn(),
    warn: jest.fn(),
};
const sleep = jest.fn().mockResolvedValue(undefined);

jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    sleep,
    bsiExecutablePath: '/opt/bsi',
}));

const removeStaleImage = jest.fn();
jest.unstable_mockModule('../../util/image-dir.js', () => ({ removeStaleImage }));

// The session strategy (issue #1259) has its own suite, qseow_session_login.test.js. Here it is a
// seam: what matters is when the sign-in helper starts it, checks it and ends it.
const qpsSessionEnd = jest.fn().mockResolvedValue(true);
const startQpsSessionSignIn = jest.fn();
const assertQpsSessionSignedIn = jest.fn();
jest.unstable_mockModule('../qseow-session-login.js', () => ({
    QSEOW_SESSION_LOGIN_METHOD: 'session',
    startQpsSessionSignIn,
    assertQpsSessionSignedIn,
}));

// The account is the machine's; a fixed one keeps the messages assertable on any host. The helper
// itself is covered in util/__tests__/os_account.test.js.
const currentAccount = jest.fn(() => 'ACME\\svc-bsi');
jest.unstable_mockModule('../../util/os-account.js', () => ({ currentAccount }));

const {
    ambientAuthHostFor,
    buildQseowAppUrls,
    describeHttpFailure,
    openQseowAppOverviewPage,
    openQseowAppWithSession,
    qseowPageTimeout,
    readQseowSessionUser,
    readQseowSessionUserParts,
    signInOnQseowHub,
    QSEOW_SESSION_USER_TIMEOUT_MS,
} = await import('../qseow-app-session.js');
const { QseowError } = await import('../../util/errors.js');
const { checkQseowLoginMethod } = await import('../../browser/login-credentials.js');

const USERNAME_SELECTOR = '#username-input';
const APP_URL = 'https://sense.example.com/sense/app/app-1';

const OPTIONS = {
    host: 'sense.example.com',
    secure: 'true',
    prefix: '',
    pagewait: 0,
    logonuserdir: 'ACME',
    logonuserid: 'goran',
    logonpwd: 'secret',
};

const PARAMS = { imgDir: './img', pageTimeout: 90000, loginPagePrefix: 'loginpage' };

/**
 * A page that is past the login form - signed in by the virtual proxy, or after a form login.
 *
 * @param {object} [response] - What `goto` resolves to. Defaults to a 200 for the app URL.
 *
 * @returns {object} Puppeteer-shaped page mock.
 */
const buildPage = (response = httpResponse(200, APP_URL)) => ({
    setViewport: jest.fn().mockResolvedValue(undefined),
    setDefaultTimeout: jest.fn().mockResolvedValue(undefined),
    goto: jest.fn().mockResolvedValue(response),
    waitForNavigation: jest.fn().mockResolvedValue(undefined),
    screenshot: jest.fn().mockResolvedValue(undefined),
    click: jest.fn().mockResolvedValue(undefined),
    keyboard: { type: jest.fn().mockResolvedValue(undefined) },
    $: jest.fn().mockResolvedValue(null),
    evaluate: jest.fn(),
    url: jest.fn(() => APP_URL),
    title: jest.fn().mockResolvedValue('Sales dashboard'),
});

/**
 * A browser whose one page is `page`.
 *
 * @param {object} page - The page `newPage()` resolves to.
 *
 * @returns {object} Puppeteer-shaped browser mock.
 */
const browserFor = (page) => ({ newPage: jest.fn().mockResolvedValue(page) });

/**
 * Opens the app overview the way qseow-process-app.js does.
 *
 * @param {object} page - The page to use.
 * @param {object} [options] - Fields to merge over {@link OPTIONS}.
 *
 * @returns {Promise<object>} What `openQseowAppOverviewPage` resolves to.
 */
const open = (page, options = {}) =>
    openQseowAppOverviewPage(browserFor(page), { ...OPTIONS, ...options }, 'app-1', PARAMS);

/**
 * The error `open` rejects with.
 *
 * @param {object} page - The page to use.
 * @param {object} [options] - Fields to merge over {@link OPTIONS}.
 *
 * @returns {Promise<Error>} The rejection.
 */
const failureOf = async (page, options) => {
    try {
        await open(page, options);
    } catch (err) {
        return err;
    }

    throw new Error('expected openQseowAppOverviewPage to reject');
};

beforeEach(() => {
    jest.clearAllMocks();
});

describe('buildQseowAppUrls', () => {
    test('puts the session-user endpoint on the same virtual proxy as the app', () => {
        const urls = buildQseowAppUrls(
            { host: 'sense.example.com', secure: 'true', prefix: 'win', port: 8443 },
            'app-1'
        );

        expect(urls).toEqual({
            appUrl: 'https://sense.example.com:8443/win/sense/app/app-1',
            hubUrl: 'https://sense.example.com:8443/win/hub',
            qpsUserPath: '/win/qps/user',
        });
    });

    test('gives the session-user endpoint as a path, so the page resolves it against its own origin', () => {
        // The browser can end up on a host name other than --host - an IP given, the FQDN
        // reached - and only a same-origin request carries the session cookie.
        expect(
            buildQseowAppUrls({ host: '192.168.100.165', secure: true, prefix: '' }, 'a')
                .qpsUserPath
        ).toBe('/qps/user');
    });
});

describe('ambientAuthHostFor', () => {
    test('is --host with --skip-login', () => {
        expect(ambientAuthHostFor({ skipLogin: true, host: 'sense.example.com' })).toBe(
            'sense.example.com'
        );
    });

    test.each([false, undefined, 'true'])('is nothing when skipLogin is %p', (skipLogin) => {
        expect(ambientAuthHostFor({ skipLogin, host: 'sense.example.com' })).toBeUndefined();
    });
});

describe('describeHttpFailure', () => {
    const describeIt = (response, skipLogin = false) =>
        describeHttpFailure(response, { appUrl: APP_URL, host: 'sense.example.com', skipLogin });

    test.each([
        ['a 2xx response', httpResponse(200, APP_URL)],
        ['no response at all', null],
    ])('says nothing for %s', (_label, response) => {
        expect(describeIt(response)).toBeNull();
    });

    test('states the status and where the browser ended up before any cause', () => {
        const text = describeIt(
            httpResponse(
                401,
                'https://sense.example.com/internal_windows_authentication/?targetId=1',
                'Unauthorized'
            )
        );

        expect(text).toMatch(
            /^opening https:\/\/sense\.example\.com\/sense\/app\/app-1 ended on HTTP 401 Unauthorized at https:\/\/sense\.example\.com\/internal_windows_authentication\/ - not the app/
        );
    });

    test('with --skip-login, a 401 names the Windows account that was not accepted', () => {
        const text = describeIt(httpResponse(401, APP_URL), true);

        expect(text).toContain('ACME\\svc-bsi');
        expect(currentAccount).toHaveBeenCalledWith({ withDomain: true });
    });

    test('without --skip-login, a 403 points at a form-login proxy and at --skip-login', () => {
        const text = describeIt(httpResponse(403, APP_URL));

        expect(text).toContain('--prefix');
        expect(text).toContain('--skip-login');
    });

    test.each([
        [
            'asks for it',
            'https://sense.example.com/form/internal_windows_authentication/?a=1',
            true,
        ],
        ['names it in a query only', `${APP_URL}?from=/internal_windows_authentication/`, false],
    ])('a proxy that %s: Windows authentication is a fact or an if', (_label, address, proven) => {
        const text = describeIt(httpResponse(401, address));

        expect(
            text.includes(
                'The virtual proxy asked for Windows authentication instead of serving its login form. Use --prefix with'
            )
        ).toBe(proven);
        expect(text.includes('If it uses Windows authentication, use --prefix with')).toBe(!proven);
    });

    test('the same address with its default port written out is the same address', () => {
        const text = describeHttpFailure(httpResponse(500, APP_URL), {
            appUrl: APP_URL.replace('.com/', '.com:443/'),
            host: 'sense.example.com',
            skipLogin: false,
        });

        expect(text).toContain('ended on HTTP 500 - not the app');
    });

    test('a 400 names the host-allow-list cause as one possibility, with the --host value', () => {
        // The known case: a proxy answers a host name it does not list with a bare 400.
        const text = describeIt(httpResponse(400, APP_URL, 'Bad Request'));

        expect(text).toContain('One known cause');
        expect(text).toContain('"sense.example.com", from --host');
        expect(text).not.toContain('signed in');
    });

    test('any other status gets the facts and a neutral next step', () => {
        expect(describeIt(httpResponse(500, APP_URL))).toContain('Check that the app opens');
    });
});

describe('openQseowAppOverviewPage with --skip-login', () => {
    test('types nothing into the page', async () => {
        const page = buildPage();

        await open(page, { skipLogin: true });

        expect(page.keyboard.type).not.toHaveBeenCalled();
        expect(page.click).not.toHaveBeenCalled();
    });

    test('says login was skipped, and where to ask who the browser is', async () => {
        const result = await open(buildPage(), { skipLogin: true });

        expect(result.loginSkipped).toBe(true);
        expect(result.qpsUserPath).toBe('/qps/user');
    });

    test('fails on an HTTP error page rather than taking "no form" for "signed in"', async () => {
        // A 401 from the Windows authentication leg has no login form either. Read as signed
        // in, it would be photographed as the overview and once per sheet.
        const err = await failureOf(buildPage(httpResponse(401, APP_URL, 'Unauthorized')), {
            skipLogin: true,
        });

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('not signed in with --skip-login');
        expect(err.message).toContain('HTTP 401');
        expect(err.message).toContain('ACME\\svc-bsi');
    });

    test('fails when the proxy served its login form instead of signing the browser in', async () => {
        // The pattern did not match, or the proxy is not set up for Windows authentication.
        // Without this check BSI would photograph the login form once per sheet.
        const err = await failureOf(withLoginForm(buildPage(), USERNAME_SELECTOR), {
            skipLogin: true,
        });

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('--skip-login');
        expect(err.message).toContain('Windows authentication pattern');
    });

    test('a string "true" is not --skip-login - only the parsed boolean is', async () => {
        // Commander's parser produces a boolean; anything else reaching here is a caller bug,
        // and treating it as true would skip a login nobody asked to skip.
        const page = withLoginForm(buildPage(), USERNAME_SELECTOR);

        const result = await open(page, { skipLogin: 'true' });

        expect(result.loginSkipped).toBe(false);
        expect(page.keyboard.type).toHaveBeenCalledWith('ACME\\goran');
    });
});

describe('openQseowAppOverviewPage without --skip-login', () => {
    test('signs in through the login form', async () => {
        const page = withLoginForm(buildPage(), USERNAME_SELECTOR);

        const result = await open(page);

        expect(result.loginSkipped).toBe(false);
        expect(page.keyboard.type).toHaveBeenCalledWith('ACME\\goran');
        expect(page.keyboard.type).toHaveBeenCalledWith('secret');
    });

    test('still signs in when the login page came with an error status', async () => {
        // The form decides whether a form login can proceed. Gating on the status as well would
        // stake every working run on which status a Sense release gives its login page.
        const page = withLoginForm(buildPage(httpResponse(401, APP_URL)), USERNAME_SELECTOR);

        await open(page);

        expect(page.keyboard.type).toHaveBeenCalledWith('secret');
    });

    test('with no login form, says what the page was and offers --skip-login as one possibility', async () => {
        // The scenario behind --skip-login: on a Windows authentication proxy the browser goes
        // straight to the app. Puppeteer's own message named only the selector.
        const err = await failureOf(buildPage());

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain(`no login form on the page`);
        expect(err.message).toContain(`${APP_URL} (title "Sales dashboard")`);
        expect(err.message).toContain('If that page is the app itself');
        expect(err.message).toContain('--skip-login');
    });

    test('with no login form on an HTTP error page, gives the status and not the signed-in remedy', async () => {
        // A proxy that does not list --host answers with a bare 400. Telling that operator the
        // browser "may already be signed in" sent them to --skip-login, which cannot help.
        const err = await failureOf(buildPage(httpResponse(400, APP_URL, 'Bad Request')));

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('HTTP 400 Bad Request');
        expect(err.message).toContain('host allow list');
        expect(err.message).not.toContain('If that page is the app itself');
    });
});

describe('a browser refused with ERR_INVALID_AUTH_CREDENTIALS', () => {
    const refused = () => {
        const page = buildPage();
        page.goto.mockRejectedValue(
            new Error(
                'net::ERR_INVALID_AUTH_CREDENTIALS at https://sense.example.com/sense/app/app-1'
            )
        );
        return page;
    };

    test('with --skip-login, names the Windows account that was refused', async () => {
        // A scheduled task runs as its own account, not as the administrator who created it.
        const err = await failureOf(refused(), { skipLogin: true });

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('ACME\\svc-bsi');
        expect(err.message).toContain('ERR_INVALID_AUTH_CREDENTIALS');
    });

    test('without it, points at a form-login proxy and at --skip-login', async () => {
        const err = await failureOf(refused());

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('--prefix');
        expect(err.message).toContain('--skip-login');
        expect(err.message).toContain("'Form'");
    });

    test('keeps the browser error as the cause', async () => {
        const err = await failureOf(refused());

        expect(err.cause.message).toContain('net::ERR_INVALID_AUTH_CREDENTIALS');
    });

    test('leaves every other navigation failure as it was', async () => {
        const page = buildPage();
        const original = new Error('net::ERR_NAME_NOT_RESOLVED at https://sense.example.com/');
        page.goto.mockRejectedValue(original);

        await expect(open(page, { skipLogin: true })).rejects.toBe(original);
    });
});

describe('readQseowSessionUser', () => {
    const PATH = '/qps/user';

    test('names the proxy session user as DIRECTORY\\userid', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue({ userDirectory: 'ACME', userId: 'goran' });

        await expect(readQseowSessionUser(page, PATH)).resolves.toBe('ACME\\goran');
    });

    test('asks from inside the page, with a time limit', async () => {
        // Without a limit a proxy that holds the request open stalls every app until
        // Puppeteer's protocol timeout, three minutes, for a fact the run does not need.
        const page = buildPage();
        page.evaluate.mockResolvedValue(null);

        await readQseowSessionUser(page, PATH);
        await readQseowSessionUser(page, PATH, 250);

        expect(page.evaluate).toHaveBeenNthCalledWith(
            1,
            expect.any(Function),
            PATH,
            QSEOW_SESSION_USER_TIMEOUT_MS
        );
        expect(page.evaluate).toHaveBeenNthCalledWith(2, expect.any(Function), PATH, 250);
        expect(QSEOW_SESSION_USER_TIMEOUT_MS).toBeLessThanOrEqual(10000);
    });

    test('the in-page request aborts itself when the limit passes', async () => {
        // The function handed to page.evaluate, run here against a fetch that never answers on
        // its own: only the signal can end it.
        const page = buildPage();
        page.evaluate.mockImplementation((fn, ...args) => fn(...args));
        const realFetch = globalThis.fetch;
        globalThis.fetch = (_url, { signal }) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason));
            });

        try {
            await expect(readQseowSessionUser(page, PATH, 20)).resolves.toBeNull();
        } finally {
            globalThis.fetch = realFetch;
        }

        expect(logger.debug.mock.calls.join('\n')).toContain('could not read the session user');
    });

    test('returns null rather than failing the run when the proxy does not answer', async () => {
        const page = buildPage();
        page.evaluate.mockRejectedValue(new Error('Failed to fetch'));

        await expect(readQseowSessionUser(page, PATH)).resolves.toBeNull();
        expect(logger.debug.mock.calls.join('\n')).toContain('Failed to fetch');
    });

    test('returns null for an answer that names no user, without logging its values', async () => {
        // The body carries the session id, which is a credential for as long as it lives.
        const page = buildPage();
        page.evaluate.mockResolvedValue({ session: 'inactive', sessionId: 'abc123-secret' });

        await expect(readQseowSessionUser(page, PATH)).resolves.toBeNull();

        const logged = logger.debug.mock.calls.join('\n');
        expect(logged).toContain('sessionId');
        expect(logged).not.toContain('abc123-secret');
    });

    test('returns null when the endpoint answers with an error status', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue(null);

        await expect(readQseowSessionUser(page, PATH)).resolves.toBeNull();
    });
});

describe('readQseowSessionUserParts', () => {
    test('answers the directory and the id separately', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue({ userDirectory: 'ACME', userId: 'goran', session: 'x' });

        await expect(readQseowSessionUserParts(page, '/qps/user')).resolves.toEqual({
            userDirectory: 'ACME',
            userId: 'goran',
        });
    });

    test('is null when the proxy names no one', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue({ session: 'inactive' });

        await expect(readQseowSessionUserParts(page, '/qps/user')).resolves.toBeNull();
    });
});

describe('signInOnQseowHub (issue #1209)', () => {
    const HUB_URL = 'https://sense.example.com/windows/hub';
    const SKIP = { ...OPTIONS, skipLogin: true, prefix: 'windows' };

    test('signs in on the hub and returns who the proxy signed in', async () => {
        const page = buildPage(httpResponse(200, HUB_URL));
        page.evaluate.mockResolvedValue({ userDirectory: 'ACME', userId: 'goran' });

        await expect(signInOnQseowHub(browserFor(page), SKIP)).resolves.toEqual({
            userDirectory: 'ACME',
            userId: 'goran',
        });

        expect(page.goto.mock.calls[0][0]).toBe(HUB_URL);
        expect(page.keyboard.type).not.toHaveBeenCalled();
    });

    test('refuses when the proxy does not say who it signed in', async () => {
        const page = buildPage(httpResponse(200, HUB_URL));
        page.evaluate.mockResolvedValue(null);

        const err = await signInOnQseowHub(browserFor(page), SKIP).catch((e) => e);

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('cannot tell which account should own the apps');
    });

    test('refuses an HTTP error page rather than reading it as signed in', async () => {
        const page = buildPage(httpResponse(401, HUB_URL, 'Unauthorized'));

        const err = await signInOnQseowHub(browserFor(page), SKIP).catch((e) => e);

        expect(err.message).toContain('could not sign in to find the app owner');
        expect(err.message).toContain('HTTP 401');
    });

    test('refuses when the proxy served its login form instead', async () => {
        const page = withLoginForm(buildPage(httpResponse(200, HUB_URL)), USERNAME_SELECTOR);

        await expect(signInOnQseowHub(browserFor(page), SKIP)).rejects.toBeInstanceOf(QseowError);
    });
});

describe('qseowPageTimeout', () => {
    test.each([
        [undefined, 90000],
        [0, 90000],
        [30, 30000],
    ])('--browser-page-timeout %p gives %i ms', (browserPageTimeout, expected) => {
        expect(qseowPageTimeout({ browserPageTimeout })).toBe(expected);
    });
});

describe('openQseowAppWithSession (issue #1312)', () => {
    const COOKIES = [{ name: 'X-Qlik-Session', value: 'session-a', domain: 'sense.example.com' }];
    const GORAN = { userDirectory: 'ACME', userId: 'goran' };

    /**
     * Opens an app with the run's session.
     *
     * @param {object} page - The page to use.
     * @param {object} [more] - Options for the run.
     * @param {string} [more.expectedUser] - Who the session belongs to.
     *
     * @returns {Promise<{result: object, setCookie: jest.Mock}>} The outcome, and the cookie setter.
     */
    const openWith = async (page, { expectedUser, ...options } = {}) => {
        const setCookie = jest.fn().mockResolvedValue(undefined);
        const result = await openQseowAppWithSession(
            { ...browserFor(page), setCookie },
            { ...OPTIONS, ...options },
            'app-1',
            { ...PARAMS, cookies: COOKIES, expectedUser }
        );
        return { result, setCookie };
    };

    test('sets the cookies before it opens the app, types nothing and takes no login picture', async () => {
        const page = buildPage();
        page.evaluate.mockResolvedValue({ session: 'active', ...GORAN });

        const { result, setCookie } = await openWith(page);

        expect(setCookie).toHaveBeenCalledWith(...COOKIES);
        expect(setCookie.mock.invocationCallOrder[0]).toBeLessThan(
            page.goto.mock.invocationCallOrder[0]
        );
        expect(result).toEqual({
            page,
            appUrl: APP_URL,
            hubUrl: 'https://sense.example.com/hub',
            qpsUserPath: '/qps/user',
        });
        expect(page.keyboard.type).not.toHaveBeenCalled();
        expect(page.screenshot).not.toHaveBeenCalled();
    });

    test('is not put off by a proxy that does not answer who is signed in', async () => {
        const page = buildPage();
        page.evaluate.mockRejectedValue(new Error('timed out'));

        expect((await openWith(page)).result.page).toBe(page);
    });

    const answering = (answer) => {
        const page = buildPage();
        page.evaluate.mockResolvedValue(answer);
        return page;
    };

    test.each([
        ['HTTP 401', () => buildPage(httpResponse(401, APP_URL)), {}, 'HTTP 401'],
        ['HTTP 403', () => buildPage(httpResponse(403, APP_URL)), {}, 'HTTP 403'],
        [
            'the login form',
            () => withLoginForm(buildPage(), USERNAME_SELECTOR),
            {},
            'served its login form',
        ],
        [
            'the login form with an error status',
            () => withLoginForm(buildPage(httpResponse(500, APP_URL)), USERNAME_SELECTOR),
            {},
            'served its login form',
        ],
        ['an inactive session', () => answering({ session: 'inactive' }), {}, 'not active'],
        [
            'another user, put in its place by Windows authentication',
            () => answering({ userDirectory: 'CORP', userId: 'svc' }),
            { expectedUser: 'ACME\\goran' },
            'another user',
        ],
        [
            'no user, for a session BSI made',
            () => answering(null),
            { loginMethod: 'session' },
            'does not say who is signed in',
        ],
    ])('says that the session is gone on %s', async (_name, makePage, more, reason) => {
        const page = makePage();
        const { result } = await openWith(page, more);

        expect(result).toEqual({ goneBecause: expect.stringContaining(reason) });
        // The run signs in and opens the app again, so this is not a failure to record.
        expect(page.screenshot).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('says that the session is gone when the proxy asks for Windows authentication', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(new Error(`net::ERR_INVALID_AUTH_CREDENTIALS at ${APP_URL}`));

        expect((await openWith(page)).result.goneBecause).toContain('Windows authentication');
        expect(page.screenshot).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('the same user in other letter case is the same user', async () => {
        const { result } = await openWith(answering(GORAN), { expectedUser: 'acme\\GORAN' });

        expect(result.goneBecause).toBeUndefined();
    });

    // None of these says anything about the session, and a new sign-in would not help.
    test.each([400, 500, 503])('fails the app on HTTP %i', async (status) => {
        await expect(openWith(buildPage(httpResponse(status, APP_URL)))).rejects.toThrow(
            `HTTP ${status}`
        );
    });

    test('fails the app when it does not load in time', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(new Error('Navigation timeout of 90000 ms exceeded'));

        await expect(openWith(page)).rejects.toThrow('Navigation timeout');
    });
});

describe('openQseowAppOverviewPage with --login-method session (issue #1259)', () => {
    const SESSION = { loginMethod: 'session', logonpwd: undefined };

    beforeEach(() => {
        startQpsSessionSignIn.mockImplementation(async () => ({
            cookieName: 'X-Qlik-Session',
            user: 'ACME\\goran',
            end: qpsSessionEnd,
        }));
        assertQpsSessionSignedIn.mockResolvedValue('ACME\\goran');
    });

    test('makes the session before opening anything, types nothing, and hands the session back', async () => {
        const page = withLoginForm(buildPage(), USERNAME_SELECTOR);
        const order = [];
        startQpsSessionSignIn.mockImplementation(async () => {
            order.push('session');
            return { cookieName: 'X-Qlik-Session', user: 'ACME\\goran', end: qpsSessionEnd };
        });
        page.goto.mockImplementation(async () => {
            order.push('goto');
            return httpResponse(200, APP_URL);
        });

        const result = await open(page, SESSION);

        expect(order).toEqual(['session', 'goto']);
        expect(page.keyboard.type).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            loginSkipped: false,
            sessionUser: 'ACME\\goran',
            qpsSession: { end: qpsSessionEnd },
        });
        // Ending it is the caller's job once it has the handle.
        expect(qpsSessionEnd).not.toHaveBeenCalled();
    });

    test('checks the page with the cookie name, the HTTP outcome and the /qps/user reader', async () => {
        const page = buildPage(httpResponse(401, APP_URL));
        page.evaluate.mockResolvedValue({ userDirectory: 'ACME', userId: 'goran' });

        await open(page, SESSION);

        const [checkedPage, params] = assertQpsSessionSignedIn.mock.calls[0];
        expect(checkedPage).toBe(page);
        expect(params.cookieName).toBe('X-Qlik-Session');
        expect(params.httpFailure).toContain('did not accept the session');
        await expect(params.readSessionUser()).resolves.toEqual({
            userDirectory: 'ACME',
            userId: 'goran',
        });
        // Bounded by the navigation timeout, not the 5 s of the best-effort lookup: this answer
        // decides whether the app is processed at all.
        expect(page.evaluate.mock.calls.at(-1)[2]).toBe(PARAMS.pageTimeout);
    });

    test('ends the session when the page is not signed in, and fails with that reason', async () => {
        assertQpsSessionSignedIn.mockRejectedValue(new QseowError('no access pass'));

        await expect(open(buildPage(), SESSION)).rejects.toThrow('no access pass');
        expect(qpsSessionEnd).toHaveBeenCalledTimes(1);
    });

    test('ends the session when the navigation itself fails, as on an interrupted run', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(new Error('Target closed'));

        await expect(open(page, SESSION)).rejects.toThrow('Target closed');
        expect(qpsSessionEnd).toHaveBeenCalledTimes(1);
    });

    test('a proxy that asks for Windows authentication did not take the session cookie', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(
            new Error(
                'net::ERR_INVALID_AUTH_CREDENTIALS at https://sense.example.com/sense/app/app-1'
            )
        );

        const err = await open(page, SESSION).catch((e) => e);

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain('did not take the session');
        expect(err.message).toContain('X-Qlik-Session cookie');
        // Not the form-login advice, which does not apply to a session.
        expect(err.message).not.toContain('--skip-login');
        expect(err.message).not.toContain("'Form'");
        expect(qpsSessionEnd).toHaveBeenCalledTimes(1);
    });

    test('has nothing to end when the session could not be made', async () => {
        startQpsSessionSignIn.mockRejectedValue(new QseowError('header virtual proxy'));
        const page = buildPage();

        await expect(open(page, SESSION)).rejects.toThrow('header virtual proxy');
        expect(page.goto).not.toHaveBeenCalled();
        expect(qpsSessionEnd).not.toHaveBeenCalled();
    });

    test('the other methods never start a session', async () => {
        await open(buildPage(), { skipLogin: true });
        await open(withLoginForm(buildPage(), USERNAME_SELECTOR));

        expect(startQpsSessionSignIn).not.toHaveBeenCalled();
    });
});

describe('describeHttpFailure with --login-method session', () => {
    test.each([401, 403])('a %i says the proxy did not accept the session', (status) => {
        const text = describeHttpFailure(httpResponse(status, APP_URL), {
            appUrl: APP_URL,
            host: 'sense.example.com',
            skipLogin: false,
            session: true,
        });

        expect(text).toContain(`ended on HTTP ${status}`);
        expect(text).toContain('did not accept the session Butler Sheet Icons made');
        expect(text).not.toContain('--skip-login');
    });
});

// Issue #1289: by the time the browser opens anything, skipLogin is set for --login-method skip as
// well. Every message that names the option has to name the one the operator gave.
describe('sign-in failures name the skipping option the operator gave (issue #1289)', () => {
    /**
     * Options as the run has them once its pre-flight has checked the sign-in options.
     *
     * @param {object} given - The sign-in options the operator gave.
     *
     * @returns {object} The options, normalised by the real check.
     */
    const checked = (given) => {
        const options = { ...OPTIONS, senseVersion: '2026-May', ...given };
        checkQseowLoginMethod(options, { logPrefix: 'QSEOW', ErrorClass: QseowError });
        return options;
    };

    const NO_CREDENTIALS = { logonuserdir: '', logonuserid: '', logonpwd: '' };

    const refused = () => {
        const page = buildPage();
        page.goto.mockRejectedValue(new Error('net::ERR_INVALID_AUTH_CREDENTIALS at the proxy'));
        return page;
    };
    const unauthorized = () => buildPage(httpResponse(401, APP_URL, 'Unauthorized'));
    const servedLoginForm = () => withLoginForm(buildPage(), USERNAME_SELECTOR);

    /**
     * The error the hub sign-in for `--change-app-owner` rejects with.
     *
     * @param {object} page - The page to use.
     * @param {object} options - The options.
     *
     * @returns {Promise<Error>} The rejection.
     */
    const hubFailureOf = async (page, options) => {
        try {
            await signInOnQseowHub(browserFor(page), options);
        } catch (err) {
            return err;
        }
        throw new Error('expected signInOnQseowHub to reject');
    };

    describe.each([
        ['--skip-login', { skipLogin: true }, /--login-method/],
        ['--login-method skip', { loginMethod: 'skip' }, /--skip-login/],
        ['--skip-login and --login-method skip', { skipLogin: true, loginMethod: 'skip' }, null],
    ])('a run with %s', (named, given, other) => {
        const options = () => checked({ ...NO_CREDENTIALS, ...given });

        const WITH = `With ${named} the virtual proxy signs the browser in with Windows authentication`;
        const DROP = `or drop ${named} and supply credentials.`;

        test.each([
            ['the app, Windows authentication refused', failureOf, refused, [WITH]],
            [
                'the app, an HTTP 401',
                failureOf,
                unauthorized,
                [`QSEOW APP: not signed in with ${named}: opening ${APP_URL}`, WITH],
            ],
            [
                'the app, a login form',
                failureOf,
                servedLoginForm,
                [`not authenticated after opening the app with ${named}.`, DROP],
            ],
            ['the hub, Windows authentication refused', hubFailureOf, refused, [WITH]],
            ['the hub, an HTTP 401', hubFailureOf, unauthorized, [WITH]],
            [
                'the hub, a login form',
                hubFailureOf,
                servedLoginForm,
                [
                    `after opening the hub with ${named}, to find out who should own the apps.`,
                    `so ${named} cannot work with it.`,
                    DROP,
                ],
            ],
        ])('%s', async (_label, fail, page, expected) => {
            const { message } = await fail(page(), options());

            for (const part of expected) {
                expect(message).toContain(part);
            }
            if (other) {
                expect(message).not.toMatch(other);
            }
        });
    });

    describe.each([
        ['no sign-in option', {}, '--skip-login or --login-method skip'],
        // Where --skip-login is refused as a contradiction, so it is not offered.
        ['an explicit --login-method form', { loginMethod: 'form' }, '--login-method skip'],
    ])('a run with %s is pointed at what it can use', (_label, given, hint) => {
        test.each([
            [
                'Windows authentication refused',
                refused,
                `can open the app in Qlik Sense, use ${hint}.`,
            ],
            ['an HTTP 401', unauthorized, `or ${hint} if the Windows account running`],
            [
                'no login form',
                buildPage,
                `does that - and ${hint}, without --logonuserdir, --logonuserid and --logonpwd, is how to run against it.`,
            ],
        ])('%s', async (_case, page, expected) => {
            // The HTTP 401 is only put into words when there is no login form either.
            const { message } = await failureOf(page(), checked(given));

            expect(message).toContain(expected);
            if (given.loginMethod === 'form') {
                expect(message).not.toContain('--skip-login');
            }
        });
    });
});

describe('what is reported about an app that could not be opened (issue #1034)', () => {
    const tooSlow = () =>
        Object.assign(new Error('Navigation timeout of 90000 ms exceeded'), {
            name: 'TimeoutError',
        });
    const warnings = () => logger.warn.mock.calls.map(([line]) => line);

    test('a timeout says what was opened, and keeps a picture', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(tooSlow());

        await expect(open(page)).rejects.toThrow(
            `Navigation timeout of 90000 ms exceeded while opening ${APP_URL}. --browser-page-timeout sets the limit.`
        );
        expect(warnings()).toEqual([
            `QSEOW APP: When the app could not be opened, the browser was on ${APP_URL} (title "Sales dashboard"). Saved a picture of it: ./img/qseow/app-1/overview-before-failed.png`,
        ]);
    });

    test('an HTTP error is named, for a page without a login form', async () => {
        const page = buildPage(httpResponse(500, APP_URL, 'Internal Server Error'));

        await expect(open(page)).rejects.toThrow('no login form on the page');
        expect(warnings()[0]).toContain('HTTP 500 Internal Server Error)');
    });

    test('an HTTP error that the sign-in ended on is named', async () => {
        const page = buildPage();
        page.$.mockResolvedValue({});
        page.waitForNavigation.mockResolvedValue(httpResponse(500, APP_URL, 'Server Error'));

        await expect(open(page)).rejects.toThrow('not authenticated');
        expect(warnings()[0]).toContain('HTTP 500 Server Error)');
    });

    test('the login form that is still there after signing in is named', async () => {
        const page = buildPage();
        page.$.mockResolvedValue({});

        await expect(open(page)).rejects.toThrow('not authenticated');
        expect(warnings()[0]).toContain('The login form was on the page');
    });

    test('an app that opens leaves no picture and no line', async () => {
        await open(withLoginForm(buildPage(), USERNAME_SELECTOR));

        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('the overview afterwards has a picture of its own', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(tooSlow());

        await expect(
            openQseowAppOverviewPage(browserFor(page), OPTIONS, 'app-1', {
                ...PARAMS,
                loginPagePrefix: 'loginpage-after',
            })
        ).rejects.toThrow('Navigation timeout');
        expect(warnings()[0]).toContain('/overview-after-failed.png');
    });

    test('with --login-method session, a page that failed is recorded', async () => {
        startQpsSessionSignIn.mockResolvedValue({
            cookieName: 'X-Qlik-Session',
            end: qpsSessionEnd,
        });
        const page = buildPage(httpResponse(500, APP_URL));
        assertQpsSessionSignedIn.mockRejectedValue(new Error('not signed in'));

        await expect(open(page, { loginMethod: 'session' })).rejects.toThrow('not signed in');
        expect(warnings()[0]).toContain('HTTP 500)');
        // Without its session the page is another one, so it is recorded first.
        expect(qpsSessionEnd).toHaveBeenCalledTimes(1);
        expect(qpsSessionEnd.mock.invocationCallOrder[0]).toBeGreaterThan(
            logger.warn.mock.invocationCallOrder[0]
        );
    });

    test('a session that could not be made has no page to record', async () => {
        startQpsSessionSignIn.mockRejectedValue(new Error('no such prefix'));
        const page = buildPage();

        await expect(open(page, { loginMethod: 'session' })).rejects.toThrow('no such prefix');
        expect(page.screenshot).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
        expect(removeStaleImage).toHaveBeenCalledWith(
            './img/qseow/app-1/overview-before-failed.png'
        );
    });

    test('a timeout on the hub says that the hub was opened', async () => {
        const page = buildPage();
        page.goto.mockRejectedValue(tooSlow());

        await expect(signInOnQseowHub(browserFor(page), OPTIONS)).rejects.toThrow(
            'while opening https://sense.example.com/hub. --browser-page-timeout sets the limit.'
        );
    });
});
