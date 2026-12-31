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
}));
jest.unstable_mockModule('../../util/image-dir.js', () => ({ removeStaleImage: jest.fn() }));

const { sleep } = await import('../../../globals.js');
const { captureSheetImage, blurSheetImage } = await import('../sheet-screenshot.js');

const mockLogger = {
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
};

const APP_URL = 'https://sense.example.com/app/aaaa-bbbb';
const IMG_DIR = './img';
const APP_ID = 'aaaa-bbbb';
const SHEET = { qInfo: { qId: 'engine-sheet-1' }, qMeta: { title: 'Sales overview' } };
const PAGE_TIMEOUT = 40000;
const SHEET_URL = `${APP_URL}/sheet/engine-sheet-1`;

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
 * Runs `captureSheetImage` with defaults for everything a test does not care about.
 *
 * @param {object} page - Page stub from `createPage`.
 * @param {object} [optionOverrides] - Fields to merge over the base options.
 *
 * @returns {Promise<object>} The captured-file descriptor the function returns.
 */
const capture = (page, optionOverrides = {}) =>
    captureSheetImage(
        page,
        APP_URL,
        IMG_DIR,
        APP_ID,
        SHEET,
        1,
        { ...BASE_OPTIONS, ...optionOverrides },
        mockLogger,
        PAGE_TIMEOUT
    );

/**
 * Runs `blurSheetImage` against the file name `capture` would have produced.
 *
 * @param {object} [optionOverrides] - Fields to merge over the base options.
 *
 * @returns {Promise<object>} The blurred-file descriptor the function returns.
 */
const blurIt = (optionOverrides = {}) =>
    blurSheetImage(
        `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
        IMG_DIR,
        APP_ID,
        1,
        { ...BASE_OPTIONS, ...optionOverrides },
        mockLogger
    );

beforeEach(() => {
    jest.clearAllMocks();
    write.mockResolvedValue(undefined);
    blur.mockImplementation(() => ({ write }));
    jimpRead.mockResolvedValue({ blur });
});

describe('captureSheetImage', () => {
    test('navigates to the sheet, using the configured page timeout', async () => {
        const page = createPage();
        await capture(page);

        expect(page.goto).toHaveBeenCalledWith(`${APP_URL}/sheet/engine-sheet-1`, {
            waitUntil: 'networkidle2',
            timeout: PAGE_TIMEOUT,
        });
    });

    test('waits for the configured page settle time', async () => {
        const page = createPage();
        await capture(page, { pagewait: 7 });

        expect(sleep).toHaveBeenCalledWith(7000);
    });

    test('screenshots the sheet element, not the whole viewport', async () => {
        const page = createPage();
        await capture(page);

        expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
            path: `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
        });
        expect(page.screenshot).toBeUndefined();
    });

    describe('sheet part selection', () => {
        test('uses the grid selector for part 1', async () => {
            const page = createPage();
            await capture(page, { includesheetpart: '1' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#grid-wrap');
        });

        test('uses the selection-bar selector for part 3', async () => {
            const page = createPage();
            await capture(page, { includesheetpart: '3' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#qv-stage-container > div');
        });

        test('uses the page container selector for part 4', async () => {
            const page = createPage();
            await capture(page, { includesheetpart: '4' });

            expect(page.waitForSelector).toHaveBeenCalledWith('#qv-page-container');
        });
    });

    describe('the selection bar in part 3 (#1333)', () => {
        /**
         * A page as May 2026 lays it out: the menu bar, the selection bar, and then the rest.
         *
         * @returns {object} The page stub, already as tall as part 3 needs it.
         */
        const createMay2026Page = () => {
            const page = createPage();
            const menuBar = {
                boundingBox: jest.fn().mockResolvedValue({ x: 0, y: 0, width: 1230, height: 48 }),
            };
            page.elementHandle.boundingBox.mockResolvedValue({
                x: 0,
                y: 89,
                width: 1230,
                height: 779,
            });
            page.$.mockImplementation(async (selector) =>
                selector === '#qs-toolbar-container' ? menuBar : page.elementHandle
            );
            return page;
        };

        test('is captured although it is above the element', async () => {
            const page = createMay2026Page();
            await capture(page, { includesheetpart: '3' });

            expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
                path: `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
                clip: { x: 0, y: -41, width: 1230, height: 820 },
            });
        });

        test.each(['1', '2', '4'])('part %s is its element and nothing more', async (part) => {
            const page = createMay2026Page();
            await capture(page, { includesheetpart: part });

            expect(page.$).not.toHaveBeenCalledWith('#qs-toolbar-container');
            expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
                path: `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
            });
        });
    });

    describe('return value', () => {
        test('names the file after the app and the sheet position', async () => {
            const page = createPage();
            const result = await capture(page);

            expect(result).toEqual({
                fileName: `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
                fileNameShort: `thumbnail-${APP_ID}-1.png`,
            });
        });
    });

    describe('error handling', () => {
        test('rejects when navigation fails', async () => {
            const page = createPage();
            page.goto.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));

            await expect(capture(page)).rejects.toThrow('net::ERR_CONNECTION_REFUSED');
        });

        test('rejects when the sheet element never appears', async () => {
            const page = createPage();
            page.waitForSelector.mockRejectedValue(new Error('waiting for selector failed'));

            await expect(capture(page)).rejects.toThrow('waiting for selector failed');
        });
    });

    describe('a thumbnail captured while the sheet was still loading', () => {
        test('says so, naming the sheet and the option that fixes it', async () => {
            const page = createPage();
            page.evaluate.mockResolvedValue(true);

            await capture(page, { pagewait: 5 });

            expect(mockLogger.warn).toHaveBeenCalledTimes(1);
            const warning = mockLogger.warn.mock.calls[0][0];
            expect(warning).toContain('Sales overview');
            expect(warning).toContain('pagewait');
        });

        test('still captures the thumbnail rather than quietly dropping the sheet', async () => {
            const page = createPage();
            page.evaluate.mockResolvedValue(true);

            await capture(page);

            expect(page.elementHandle.screenshot).toHaveBeenCalledTimes(1);
        });
    });
});

describe('blurSheetImage', () => {
    test('writes a blurred copy alongside the screenshot', async () => {
        await blurIt();

        expect(jimpRead).toHaveBeenCalledWith(
            `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`
        );
        expect(write).toHaveBeenCalledWith(
            `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1-blurred.png`
        );
    });

    test('applies the configured blur factor', async () => {
        await blurIt({ blurFactor: 12 });

        expect(blur).toHaveBeenCalledWith(12);
    });

    test('clamps a blur factor below 1 up to 1', async () => {
        await blurIt({ blurFactor: 0 });

        expect(blur).toHaveBeenCalledWith(1);
    });

    test('clamps a blur factor above 100 down to 100', async () => {
        await blurIt({ blurFactor: 250 });

        expect(blur).toHaveBeenCalledWith(100);
    });

    test('accepts a blur factor supplied as a string', async () => {
        await blurIt({ blurFactor: '8' });

        expect(blur).toHaveBeenCalledWith(8);
    });

    test('returns the blurred file basename', async () => {
        const result = await blurIt();

        expect(result).toEqual({ fileNameShortBlurred: `thumbnail-${APP_ID}-1-blurred.png` });
    });

    test('rejects when the blurred image cannot be produced', async () => {
        write.mockRejectedValue(new Error('disk full'));

        await expect(blurIt()).rejects.toThrow('disk full');
    });
});

describe('captureSheetImage keeps the thumbnail 3:2 (#1246)', () => {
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
        await capture(page);

        expect(page.setViewport).toHaveBeenCalledTimes(1);
        expect(page.setViewport).toHaveBeenCalledWith({
            width: 1230,
            height: 949,
            deviceScaleFactor: 1,
        });
        expect(page.squat.screenshot).not.toHaveBeenCalled();
        expect(page.elementHandle.screenshot).toHaveBeenCalledWith({
            path: `${IMG_DIR}/qseow/${APP_ID}/thumbnail-${APP_ID}-1.png`,
        });
        expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    test('does not resize when the element is already 3:2', async () => {
        const page = createPage();
        await capture(page);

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

        const err = await capture(page).catch((e) => e);

        expect(err.name).toBe('QseowError');
        expect(err.message).toContain('"An error occurred: Access is denied."');
        expect(page.elementHandle.screenshot).not.toHaveBeenCalled();
    });

    test('fails the sheet when the dialog arrived just before the picture was taken', async () => {
        const page = createPage();
        page.evaluate.mockImplementation(async (_fn, arg) => {
            if (!isDialogCheck(arg)) return false;
            return page.elementHandle.screenshot.mock.calls.length > 0 ? DIALOG : null;
        });

        await expect(capture(page)).rejects.toThrow('Access is denied.');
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

        await expect(capture(page)).rejects.toThrow('waiting failed');

        const path = `${IMG_DIR}/qseow/${APP_ID}/sheet-1-failed.png`;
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

        await capture(page);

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
const LOGIN_FIELDS = ['#username-input', '#password-input'];
const warnings = () => mockLogger.warn.mock.calls.map(([line]) => line);

describe('what is reported about a sheet that failed (issue #1034)', () => {
    test('an HTTP error is named, and is then the whole explanation', async () => {
        const response = httpResponse(500, SHEET_URL, 'Internal Server Error');

        await expect(capture(failingPage({ response }))).rejects.toThrow(
            /^Waiting for selector `#grid-wrap` failed$/
        );

        expect(warnings()).toEqual([
            `QSEOW APP: When sheet 1 failed, the browser was on ${SHEET_URL} (title "A title", HTTP 500 Internal Server Error). Saved a picture of it: ./img/qseow/aaaa-bbbb/sheet-1-failed.png`,
        ]);
    });

    test('a session that ended shows as the login form, on another page than asked for', async () => {
        const page = failingPage({
            address: 'https://sense.example.com/login?targetId=secret',
            loginForm: true,
        });

        await expect(capture(page)).rejects.toThrow('#grid-wrap');

        expect(warnings()).toEqual([
            `QSEOW APP: When sheet 1 failed, the browser was on https://sense.example.com/login (title "A title"), not on ${SHEET_URL}. The login form was on the page, so the browser was not signed in there. Saved a picture of it: ./img/qseow/aaaa-bbbb/sheet-1-failed.png`,
        ]);
    });

    test('with nothing conclusive, says what was waited for', async () => {
        await expect(
            capture(failingPage(), { pagewait: 5, includesheetpart: '1' })
        ).rejects.toThrow('#grid-wrap');

        expect(warnings()).toHaveLength(2);
        expect(warnings()[1]).toContain(
            'It waited 40 seconds (--browser-page-timeout) for #grid-wrap, the part of the sheet that --includesheetpart 1 captures, after the 5 seconds that --pagewait gives the page.'
        );
    });

    test('a page that loads too slowly is marked as that', async () => {
        const gotoError = Object.assign(new Error('Navigation timeout of 40000 ms exceeded'), {
            name: 'TimeoutError',
        });

        await expect(capture(failingPage({ gotoError }))).rejects.toMatchObject({
            message: `Navigation timeout of 40000 ms exceeded while opening ${SHEET_URL}. --browser-page-timeout sets the limit.`,
            pageLoadTimeout: true,
        });
        expect(warnings()).toHaveLength(1);
    });
});
