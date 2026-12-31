import { beforeEach, describe, expect, jest, test } from '@jest/globals';

import { httpResponse, withLoginForm } from '../../browser/test-helpers/login-page.js';

const logger = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    verbose: jest.fn(),
    warn: jest.fn(),
};

jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    sleep: jest.fn().mockResolvedValue(undefined),
    bsiExecutablePath: '/opt/bsi',
    isSea: false,
}));
jest.unstable_mockModule('../../util/image-dir.js', () => ({ removeStaleImage: jest.fn() }));

const launchBrowserForApp = jest.fn();
jest.unstable_mockModule('../../browser/browser-launch.js', () => ({
    launchBrowserForApp,
    closeBrowserQuietly: jest.fn().mockResolvedValue(undefined),
}));

const { captureCloudOverviewAfter, openCloudAppOverviewPage } =
    await import('../cloud-app-session.js');

const USERNAME_SELECTOR = '[id="1-email"]';
const APP_URL = 'https://tenant.example.com/sense/app/app-1';
const OPTIONS = {
    tenanturl: 'tenant.example.com',
    pagewait: 0,
    logonuserid: 'joe@example.com',
    logonpwd: 'secret',
};
const PARAMS = { imgDir: './img', pageTimeout: 90000, loginPagePrefix: 'loginpage' };

/**
 * A page that is past the login form.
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
    url: jest.fn(() => APP_URL),
    title: jest.fn().mockResolvedValue('Sales dashboard'),
});

const browserFor = (page) => ({ newPage: jest.fn().mockResolvedValue(page) });
const open = (page, options = {}) =>
    openCloudAppOverviewPage(browserFor(page), { ...OPTIONS, ...options }, 'app-1', PARAMS);

beforeEach(() => {
    jest.clearAllMocks();
});

describe('what is reported about a Qlik Cloud app that could not be opened (issue #1034)', () => {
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
            `CLOUD APP: When the app could not be opened, the browser was on ${APP_URL} (title "Sales dashboard"). Saved a picture of it: ./img/cloud/app-1/overview-before-failed.png`,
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
        launchBrowserForApp.mockResolvedValue(browserFor(page));

        await expect(captureCloudOverviewAfter(OPTIONS, 'app-1', PARAMS)).rejects.toThrow(
            'Navigation timeout'
        );
        expect(warnings()[0]).toContain('/overview-after-failed.png');
    });

    test('--skip-login without a session names the login form', async () => {
        const page = buildPage();
        page.$.mockResolvedValue({});

        await expect(open(page, { skipLogin: true })).rejects.toThrow('not authenticated');
        expect(warnings()[0]).toContain('The login form was on the page');
    });
});
