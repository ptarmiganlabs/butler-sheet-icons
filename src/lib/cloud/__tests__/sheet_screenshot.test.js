import path from 'path';

import { jest, describe, test, expect, beforeEach } from '@jest/globals';

import { httpResponse } from '../../browser/test-helpers/login-page.js';

const write = jest.fn().mockResolvedValue(undefined);
const blur = jest.fn(() => ({ write }));
const jimpRead = jest.fn().mockResolvedValue({ blur });

jest.unstable_mockModule('jimp', () => ({
    Jimp: { read: jimpRead },
}));

jest.unstable_mockModule('../../../globals.js', () => ({
    sleep: jest.fn().mockResolvedValue(undefined),
    logger: { debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn() },
    bsiExecutablePath: '/opt/bsi',
    isSea: false,
    setLoggingLevel: jest.fn(),
}));
jest.unstable_mockModule('../../util/image-dir.js', () => ({ removeStaleImage: jest.fn() }));

const { sleep } = await import('../../../globals.js');
const { takeSheetScreenshot } = await import('../sheet-screenshot.js');

const mockLogger = {
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
};

const APP_URL = 'https://tenant.eu.qlikcloud.com/sense/app/test-app-id';
const IMG_DIR = './img';
const APP_ID = 'test-app-id';
const PAGE_TIMEOUT = 40000;
const SHEET_URL = `${APP_URL}/sheet/engine-sheet-1/state/analysis`;
const SHEET = { qInfo: { qId: 'engine-sheet-1' } };

const BASE_OPTIONS = { pagewait: 5, includesheetpart: '1', blurFactor: 5 };

/**
 * Builds a puppeteer page stub whose element handle records its screenshot calls.
 *
 * @returns {object} A page-shaped object with mocked `goto`, `waitForSelector` and `$`.
 */
const createPage = () => {
    // Already 3:2 by default (#1246), so the tests that are not about the aspect fix see no
    // viewport change.
    const elementHandle = {
        screenshot: jest.fn().mockResolvedValue(undefined),
        boundingBox: jest.fn().mockResolvedValue({ x: 0, y: 0, width: 1230, height: 820 }),
    };

    return {
        viewport: jest.fn(() => ({ width: 1230, height: 810, deviceScaleFactor: 1 })),
        setViewport: jest.fn().mockResolvedValue(undefined),
        goto: jest.fn().mockResolvedValue(undefined),
        waitForSelector: jest.fn().mockResolvedValue(undefined),
        $: jest.fn().mockResolvedValue(elementHandle),
        // Sheet-loading detection (#1119). Defaults to "not loading", so every existing
        // test here describes a sheet that had finished rendering.
        evaluate: jest.fn().mockResolvedValue(false),
        elementHandle,
    };
};

/**
 * Runs `takeSheetScreenshot` with defaults for everything a test does not care about.
 *
 * @param {object} page - Page stub from `createPage`.
 * @param {object} [optionOverrides] - Fields to merge over the base options.
 *
 * @returns {Promise<object>} The created-file descriptor the function returns.
 */
const run = (page, optionOverrides = {}) =>
    takeSheetScreenshot(
        page,
        APP_URL,
        IMG_DIR,
        APP_ID,
        SHEET,
        1,
        {
            ...BASE_OPTIONS,
            ...optionOverrides,
        },
        mockLogger,
        PAGE_TIMEOUT
    );

beforeEach(() => {
    jest.clearAllMocks();
    write.mockResolvedValue(undefined);
    blur.mockImplementation(() => ({ write }));
    jimpRead.mockResolvedValue({ blur });
});

describe('takeSheetScreenshot', () => {
    test('navigates to the sheet in analysis mode', async () => {
        const page = createPage();

        await run(page);

        expect(page.goto).toHaveBeenCalledWith(
            `${APP_URL}/sheet/engine-sheet-1/state/analysis`,
            expect.objectContaining({ waitUntil: 'networkidle2' })
        );
    });

    test('waits for the configured page settle time', async () => {
        const page = createPage();

        await run(page, { pagewait: 3 });

        expect(sleep).toHaveBeenCalledWith(3000);
    });

    test('screenshots the sheet element, not the whole viewport', async () => {
        const page = createPage();

        await run(page);

        expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
            path: `${IMG_DIR}/cloud/${APP_ID}/thumbnail-1.png`,
        });
    });

    describe('sheet part selection', () => {
        test('uses the grid selector for part 1', async () => {
            const page = createPage();

            await run(page, { includesheetpart: '1' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#grid-wrap');
        });

        test('uses the page container selector for part 2', async () => {
            const page = createPage();

            await run(page, { includesheetpart: '2' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#qs-page-container');
        });

        test('uses the qv page container selector for part 4', async () => {
            const page = createPage();

            await run(page, { includesheetpart: '4' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#qv-page-container');
        });
    });

    describe('blurred variant', () => {
        test('writes a blurred copy alongside the screenshot', async () => {
            const page = createPage();

            await run(page);

            expect(jimpRead).toHaveBeenCalledWith(`${IMG_DIR}/cloud/${APP_ID}/thumbnail-1.png`);
            expect(write).toHaveBeenCalledWith(
                `${IMG_DIR}/cloud/${APP_ID}/thumbnail-1-blurred.png`
            );
        });

        test('applies the configured blur factor', async () => {
            const page = createPage();

            await run(page, { blurFactor: 12 });

            expect(blur).toHaveBeenCalledWith(12);
        });

        test('clamps a blur factor below 1 up to 1', async () => {
            const page = createPage();

            await run(page, { blurFactor: 0 });

            expect(blur).toHaveBeenCalledWith(1);
        });

        test('clamps a blur factor above 100 down to 100', async () => {
            const page = createPage();

            await run(page, { blurFactor: 250 });

            expect(blur).toHaveBeenCalledWith(100);
        });

        test('accepts a blur factor supplied as a string', async () => {
            const page = createPage();

            await run(page, { blurFactor: '7' });

            expect(blur).toHaveBeenCalledWith(7);
        });
    });

    describe('return value', () => {
        test('describes both the regular and the blurred file', async () => {
            const page = createPage();

            await expect(run(page)).resolves.toEqual({
                sheetPos: 1,
                fileNameShort: 'thumbnail-1.png',
                fileNameShortBlurred: 'thumbnail-1-blurred.png',
            });
        });

        // The sheet loop hands the image transform hook (issue #1158) absolute paths built as
        // `path.resolve(<the directory createAppImageDir made>, <the short name returned here>)`,
        // where that directory is `${imagedir}/cloud/${appId}` (src/lib/util/image-dir.js). This
        // is the assertion that ties the file this module actually writes to that derivation, so
        // the two cannot drift apart without a red test - the loop's own test mocks this module
        // and so cannot see it.
        test('writes both files where the sheet loop will tell the image transform they are', async () => {
            const page = createPage();

            const created = await run(page);
            const appImageDir = `${IMG_DIR}/cloud/${APP_ID}`;

            const [{ path: written }] = page.elementHandle.screenshot.mock.calls[0];
            expect(path.resolve(written)).toBe(path.resolve(appImageDir, created.fileNameShort));

            const [blurredWritten] = write.mock.calls[0];
            expect(path.resolve(blurredWritten)).toBe(
                path.resolve(appImageDir, created.fileNameShortBlurred)
            );
        });

        test('numbers the files after the sheet position', async () => {
            const page = createPage();

            const created = await takeSheetScreenshot(
                page,
                APP_URL,
                IMG_DIR,
                APP_ID,
                SHEET,
                7,
                BASE_OPTIONS,
                mockLogger
            );

            expect(created).toMatchObject({
                sheetPos: 7,
                fileNameShort: 'thumbnail-7.png',
                fileNameShortBlurred: 'thumbnail-7-blurred.png',
            });
        });
    });

    describe('error handling', () => {
        test('rejects when the blurred image cannot be produced', async () => {
            jimpRead.mockRejectedValue(new Error('unsupported image format'));
            const page = createPage();

            await expect(run(page)).rejects.toThrow('unsupported image format');
        });

        test('logs before rethrowing a blur failure', async () => {
            jimpRead.mockRejectedValue(new Error('unsupported image format'));
            const page = createPage();

            await expect(run(page)).rejects.toThrow();

            expect(mockLogger.error).toHaveBeenCalled();
        });

        test('rejects when navigation fails', async () => {
            const page = createPage();
            page.goto.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));

            await expect(run(page)).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
        });

        test('rejects when the sheet element never appears', async () => {
            const page = createPage();
            page.waitForSelector.mockRejectedValue(new Error('Waiting for selector failed'));

            await expect(run(page)).rejects.toThrow('Waiting for selector failed');
        });
    });
});

// Issue #1119. A short --pagewait can have the shutter fall while Qlik Sense is still opening
// the sheet, and the loading screen is then uploaded as the thumbnail. The run reported that
// as a success, which is the part this makes impossible.
describe('a thumbnail captured while the sheet was still loading', () => {
    test('says so, naming the sheet and the option that fixes it', async () => {
        const page = createPage();
        page.evaluate.mockResolvedValue(true);

        await takeSheetScreenshot(
            page,
            APP_URL,
            IMG_DIR,
            APP_ID,
            { ...SHEET, qMeta: { title: 'Regional sales' } },
            4,
            { ...BASE_OPTIONS, pagewait: 1 },
            mockLogger
        );

        const warnings = mockLogger.warn.mock.calls.map((call) => String(call[0])).join('\n');
        expect(warnings).toContain('Sheet 4');
        expect(warnings).toContain('Regional sales');
        expect(warnings).toContain('--pagewait (currently 1)');
    });

    test('still captures the thumbnail rather than quietly dropping the sheet', async () => {
        const page = createPage();
        page.evaluate.mockResolvedValue(true);

        const created = await takeSheetScreenshot(
            page,
            APP_URL,
            IMG_DIR,
            APP_ID,
            SHEET,
            2,
            BASE_OPTIONS,
            mockLogger
        );

        // Detection reports; it does not change what a run does. Silently skipping the sheet
        // would trade one invisible outcome for another.
        expect(page.elementHandle.screenshot).toHaveBeenCalled();
        expect(created.fileNameShort).toBe('thumbnail-2.png');
    });

    test('stays quiet when the sheet had finished rendering', async () => {
        const page = createPage();
        page.evaluate.mockResolvedValue(false);

        await takeSheetScreenshot(
            page,
            APP_URL,
            IMG_DIR,
            APP_ID,
            SHEET,
            2,
            BASE_OPTIONS,
            mockLogger
        );

        const warnings = mockLogger.warn.mock.calls.map((call) => String(call[0])).join('\n');
        expect(warnings).not.toContain('still opening');
    });
});

describe('takeSheetScreenshot keeps the thumbnail 3:2 (#1246)', () => {
    /**
     * A page whose sheet part is 1230x681 until the viewport is made 139 px taller, when Qlik
     * replaces the element with a 1230x820 one - the shape the hub draws thumbnails in.
     *
     * @returns {object} A page stub, with both element handles exposed.
     */
    const createSquatPage = () => {
        const page = createPage();
        const squat = {
            screenshot: jest.fn().mockResolvedValue(undefined),
            boundingBox: jest.fn().mockResolvedValue({ x: 0, y: 129, width: 1230, height: 681 }),
        };
        let current = squat;
        page.$ = jest.fn(async () => current);
        page.setViewport = jest.fn(async ({ height }) => {
            if (height === 949) current = page.elementHandle;
        });
        page.squat = squat;
        return page;
    };

    test('resizes the viewport to make the element 3:2, then captures the re-laid-out element', async () => {
        const page = createSquatPage();
        await run(page);

        expect(page.setViewport).toHaveBeenCalledTimes(1);
        expect(page.setViewport).toHaveBeenCalledWith({
            width: 1230,
            height: 949,
            deviceScaleFactor: 1,
        });
        expect(page.squat.screenshot).not.toHaveBeenCalled();
        expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
            path: `${IMG_DIR}/cloud/${APP_ID}/thumbnail-1.png`,
        });
        expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    test('does not resize when the element is already 3:2', async () => {
        const page = createPage();
        await run(page);

        expect(page.setViewport).not.toHaveBeenCalled();
    });
});

// Issue #1165: the error dialog used to be waited out, or photographed and uploaded.
describe('when Qlik Sense shows its error dialog', () => {
    const DIALOG = ['An error occurred', 'Access is denied.'];
    const isDialogCheck = (arg) => String(arg).includes('alert-dialog-content');

    test('fails the sheet with what Qlik Sense said, and takes no picture', async () => {
        const page = createPage();
        page.evaluate.mockImplementation(async (_fn, arg) => (isDialogCheck(arg) ? DIALOG : false));

        const err = await run(page).catch((e) => e);

        expect(err.name).toBe('CloudError');
        expect(err.message).toContain('"An error occurred: Access is denied."');
        expect(page.elementHandle.screenshot).not.toHaveBeenCalled();
    });

    test('fails the sheet when the dialog arrived just before the picture was taken', async () => {
        const page = createPage();
        page.evaluate.mockImplementation(async (_fn, arg) => {
            if (!isDialogCheck(arg)) return false;
            return page.elementHandle.screenshot.mock.calls.length > 0 ? DIALOG : null;
        });

        await expect(run(page)).rejects.toThrow('Access is denied.');
        expect(page.elementHandle.screenshot).toHaveBeenCalledTimes(1);
    });
});

// A failed capture used to leave nothing behind but the name of a selector.
describe('what is kept when a sheet cannot be captured', () => {
    test('a picture of the page, its address without the query, and its title', async () => {
        const page = createPage();
        page.waitForSelector.mockRejectedValue(new Error('waiting failed'));
        page.url = () => 'https://sense.example.com/sense/app/x?qlikTicket=secret#state';
        page.title = jest.fn().mockResolvedValue('Qlik Analyze');
        page.screenshot = jest.fn().mockResolvedValue(undefined);

        await expect(run(page)).rejects.toThrow('waiting failed');

        const path = `${IMG_DIR}/cloud/${APP_ID}/sheet-1-failed.png`;
        expect(page.screenshot).toHaveBeenCalledWith({ path });
        const warnings = mockLogger.warn.mock.calls.map(([line]) => line).join('\n');
        expect(warnings).toContain(
            'on https://sense.example.com/sense/app/x (title "Qlik Analyze")'
        );
        expect(warnings).toContain(path);
        expect(warnings).not.toContain('secret');
    });

    test('nothing when the sheet was captured', async () => {
        const page = createPage();
        page.screenshot = jest.fn();

        await run(page);

        expect(page.screenshot).not.toHaveBeenCalled();
    });
});

/**
 * A page that fails the way a browser does, for what is reported about it (issue #1034).
 *
 * @param {object} [opts] - How it fails.
 * @param {Error} [opts.gotoError] - What the navigation rejects with.
 * @param {object} [opts.response] - What the navigation resolves with instead.
 * @param {string} [opts.address] - Where the browser ends up. Default: where it was sent.
 * @param {boolean} [opts.loginForm] - Whether both fields of the login form are there.
 *
 * @returns {object} Page-shaped object.
 */
const failingPage = ({ gotoError, response = null, address, loginForm = false } = {}) => {
    const page = createPage();
    let sentTo = 'about:blank';
    page.goto.mockImplementation(async (url) => {
        sentTo = url;
        if (gotoError) throw gotoError;
        return response;
    });
    page.waitForSelector.mockImplementation(async (selector) => {
        throw Object.assign(new Error(`Waiting for selector \`${selector}\` failed`), {
            name: 'TimeoutError',
        });
    });
    page.url = () => address ?? sentTo;
    page.title = async () => 'A title';
    page.screenshot = jest.fn().mockResolvedValue(undefined);
    page.$.mockImplementation(async (selector) =>
        loginForm && LOGIN_FIELDS.includes(selector) ? {} : null
    );
    return page;
};
const LOGIN_FIELDS = ['[id="1-email"]', '[id="1-password"]'];
const warnings = () => mockLogger.warn.mock.calls.map(([line]) => line);

describe('what is reported about a sheet that failed (issue #1034)', () => {
    test('an HTTP error is named, and is then the whole explanation', async () => {
        const response = httpResponse(500, SHEET_URL, 'Internal Server Error');

        await expect(run(failingPage({ response }))).rejects.toThrow(
            /^Waiting for selector `#grid-wrap` failed$/
        );

        expect(warnings()).toEqual([
            `CLOUD APP: When sheet 1 failed, the browser was on ${SHEET_URL} (title "A title", HTTP 500 Internal Server Error). Saved a picture of it: ./img/cloud/test-app-id/sheet-1-failed.png`,
        ]);
    });

    test('a session that ended shows as the login form, on another page than asked for', async () => {
        const page = failingPage({
            address: 'https://sense.example.com/login?targetId=secret',
            loginForm: true,
        });

        await expect(run(page)).rejects.toThrow('#grid-wrap');

        expect(warnings()).toEqual([
            `CLOUD APP: When sheet 1 failed, the browser was on https://sense.example.com/login (title "A title"), not on ${SHEET_URL}. The login form was on the page, so the browser was not signed in there. Saved a picture of it: ./img/cloud/test-app-id/sheet-1-failed.png`,
        ]);
    });

    test('with nothing conclusive, says what was waited for', async () => {
        await expect(run(failingPage(), { pagewait: 5, includesheetpart: '1' })).rejects.toThrow(
            '#grid-wrap'
        );

        expect(warnings()).toHaveLength(2);
        expect(warnings()[1]).toContain(
            'It waited 40 seconds (--browser-page-timeout) for #grid-wrap, the part of the sheet that --includesheetpart 1 captures, after the 5 seconds that --pagewait gives the page.'
        );
    });

    test('a page that loads too slowly is marked as that', async () => {
        const gotoError = Object.assign(new Error('Navigation timeout of 40000 ms exceeded'), {
            name: 'TimeoutError',
        });

        const page = failingPage({ gotoError });

        await expect(run(page)).rejects.toMatchObject({
            message: `Navigation timeout of 40000 ms exceeded while opening ${SHEET_URL}. --browser-page-timeout sets the limit.`,
            pageLoadTimeout: true,
        });
        expect(page.goto).toHaveBeenCalledWith(SHEET_URL, {
            waitUntil: 'networkidle2',
            timeout: PAGE_TIMEOUT,
        });
        expect(warnings()).toHaveLength(1);
    });
});
