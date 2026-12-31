import { describe, test, expect, jest, beforeEach, afterEach } from '@jest/globals';

const isInterrupted = jest.fn(() => false);
const removeStaleImage = jest.fn();

jest.unstable_mockModule('../interrupt.js', () => ({ isInterrupted }));
jest.unstable_mockModule('../image-dir.js', () => ({ removeStaleImage }));

const {
    EVIDENCE_TIMEOUT_MS,
    explainPageLoadTimeout,
    isPuppeteerError,
    keepEvidenceOfFailure,
    openPage,
    prepareOpeningEvidence,
    printableAddress,
    printableTitle,
} = await import('../sheet-failure-evidence.js');
const { isAbortArtifact } = await import('../abort-artifact.js');
const { httpResponse } = await import('../../browser/test-helpers/login-page.js');

const boom = new Error('capture failed');
const logger = { warn: jest.fn(), debug: jest.fn() };
const HUB = 'https://sense.example.com/hub';
const SHEET = 'https://sense.example.com/sense/app/1/sheet/abc';
const CTX = {
    imagePath: './img/sheet-3-failed.png',
    failure: 'sheet 3 failed',
    askedFor: HUB,
    loginSelectors: { username: '#user', password: '#password' },
    logPrefix: 'TEST',
    logger,
};

/**
 * A page that answers.
 *
 * @param {object} [overrides] - Methods to replace.
 *
 * @returns {object} Page-shaped object.
 */
const createPage = (overrides = {}) => ({
    url: () => 'https://user:pw@sense.example.com/hub?ticket=secret',
    title: jest.fn().mockResolvedValue('A\n title'),
    screenshot: jest.fn().mockResolvedValue(undefined),
    $: jest.fn().mockResolvedValue(null),
    ...overrides,
});

const failing = async () => {
    throw boom;
};
const warning = () => logger.warn.mock.calls.map(([line]) => line).join('\n');

beforeEach(() => {
    jest.clearAllMocks();
    isInterrupted.mockReturnValue(false);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('keepEvidenceOfFailure', () => {
    test('passes the result through, and only clears an old picture', async () => {
        const page = createPage();

        await expect(keepEvidenceOfFailure(page, CTX, async () => 'done')).resolves.toBe('done');

        expect(removeStaleImage).toHaveBeenCalledWith(CTX.imagePath);
        expect(page.screenshot).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('rethrows the failure itself, after recording the page', async () => {
        await expect(keepEvidenceOfFailure(createPage(), CTX, failing)).rejects.toBe(boom);

        expect(warning()).toBe(
            'TEST: When sheet 3 failed, the browser was on https://sense.example.com/hub (title "A title"). Saved a picture of it: ./img/sheet-3-failed.png'
        );
    });

    test.each([
        ['about:blank', 'on about:... ('],
        ['not an address', 'on an unknown address ('],
    ])('copes with the address %s', async (address, expected) => {
        const page = createPage({ url: () => address });

        await expect(keepEvidenceOfFailure(page, CTX, failing)).rejects.toBe(boom);
        expect(warning()).toContain(expected);
    });

    test('says so when the page gives no title and no picture', async () => {
        const gone = jest.fn().mockRejectedValue(new Error('Page crashed'));
        const page = createPage({ title: gone, screenshot: gone });

        await expect(keepEvidenceOfFailure(page, CTX, failing)).rejects.toBe(boom);

        expect(warning()).toContain('title could not be read');
        expect(warning()).toContain('No picture of it could be saved: Page crashed');
    });

    test('does not wait for a page that has stopped answering', async () => {
        jest.useFakeTimers();
        const never = jest.fn(() => new Promise(() => {}));
        const page = createPage({ title: never, screenshot: never, $: never });

        const outcome = keepEvidenceOfFailure(page, CTX, failing).catch((err) => err);
        await jest.advanceTimersByTimeAsync(EVIDENCE_TIMEOUT_MS);

        await expect(outcome).resolves.toBe(boom);
        expect(warning()).toContain('no answer within 15 seconds');
    });

    test('a page that cannot be asked at all does not replace the failure', async () => {
        await expect(keepEvidenceOfFailure({}, CTX, failing)).rejects.toBe(boom);
        expect(logger.debug).toHaveBeenCalled();
    });

    test('records nothing when the run was interrupted', async () => {
        isInterrupted.mockReturnValue(true);
        const page = createPage();

        await expect(keepEvidenceOfFailure(page, CTX, failing)).rejects.toBe(boom);
        expect(page.screenshot).not.toHaveBeenCalled();
    });
});

describe('what is said about the page (issue #1034)', () => {
    const line = async ({ page = {}, ctx = {}, response } = {}) => {
        const attempt = async (seen) => {
            seen.response = response;
            throw boom;
        };
        await expect(
            keepEvidenceOfFailure(createPage(page), { ...CTX, ...ctx }, attempt)
        ).rejects.toBe(boom);

        return warning();
    };

    test('names the page asked for when the browser is on another one', async () => {
        expect(await line({ ctx: { askedFor: `${SHEET}?ticket=secret` } })).toContain(
            `on ${HUB} (title "A title"), not on ${SHEET}. Saved`
        );
    });

    test.each([
        ['the same page', SHEET, SHEET],
        ['what the client adds to it', `${SHEET}/state/analysis`, SHEET],
        ['another state of it', `${SHEET}/state/edit`, `${SHEET}/state/analysis`],
        ['the sheet without its state', SHEET, `${SHEET}/state/analysis`],
    ])('says nothing about %s', async (_label, address, askedFor) => {
        const text = await line({ page: { url: () => address }, ctx: { askedFor } });

        expect(text).toContain(`on ${address} (title "A title"). Saved`);
    });

    test('a sheet whose address only starts alike is another page', async () => {
        const text = await line({ page: { url: () => `${SHEET}d` }, ctx: { askedFor: SHEET } });

        expect(text).toContain(`not on ${SHEET}.`);
    });

    test('names the HTTP error the page came with', async () => {
        expect(await line({ response: httpResponse(503, `${HUB}?a=b`, 'Unavailable') })).toContain(
            '(title "A title", HTTP 503 Unavailable)'
        );
    });

    test('copes with a status that has no text', async () => {
        expect(await line({ response: httpResponse(500, HUB) })).toContain('HTTP 500)');
    });

    test.each([
        ['a page that went well', httpResponse(200, HUB)],
        ['a page that had not changed', httpResponse(304, HUB, 'Not Modified')],
        ['a page the browser has left', httpResponse(500, SHEET)],
        ['no response', null],
    ])('names no status for %s', async (_label, response) => {
        expect(await line({ response })).not.toContain('HTTP');
    });

    test.each([
        ['both fields', ['#user', '#password'], true],
        ['only a user name field', ['#user'], false],
        ['only a password field', ['#password'], false],
    ])('recognises the login form by both its fields: %s', async (_label, present, expected) => {
        const text = await line({
            page: { $: async (selector) => (present.includes(selector) ? {} : null) },
        });

        expect(
            text.includes('The login form was on the page, so the browser was not signed in')
        ).toBe(expected);
    });

    test('a page that cannot be searched still gives the rest', async () => {
        const text = await line({ page: { $: jest.fn().mockRejectedValue(new Error('gone')) } });

        expect(text).toContain('Saved a picture of it');
        expect(text).not.toContain('login form');
    });
});

describe('how to look further, when nothing conclusive was found (issue #1034)', () => {
    const missing = Object.assign(new Error('Waiting for selector `#grid-wrap` failed'), {
        missingSheetPart: '#grid-wrap',
    });
    const OPTIONS = { includesheetpart: '2', pagewait: '5', headless: true };
    const failWith = async (err, { page = {}, ctx = {}, response } = {}) => {
        const attempt = async (seen) => {
            seen.response = response;
            throw err;
        };
        const context = { ...CTX, options: { ...OPTIONS }, pageTimeout: 90000, ...ctx };
        await expect(keepEvidenceOfFailure(createPage(page), context, attempt)).rejects.toBe(err);

        return logger.warn.mock.calls.map(([line]) => line);
    };

    test('says what was waited for, for how long, and which options change it', async () => {
        const lines = await failWith(missing);

        expect(lines).toHaveLength(2);
        expect(lines[1]).toBe(
            'TEST: What Butler Sheet Icons could check does not show why the sheet did not appear. It waited 90 seconds (--browser-page-timeout) for #grid-wrap, the part of the sheet that --includesheetpart 2 captures, after the 5 seconds that --pagewait gives the page. On a computer with a screen, --headless false shows the browser. If you report the problem, include the line above.'
        );
    });

    test('once per run, however many sheets and apps', async () => {
        const options = { ...OPTIONS };
        await failWith(missing, { ctx: { options } });
        await failWith(missing, { ctx: { options, imagePath: './img/other-app.png' } });

        expect(logger.warn).toHaveBeenCalledTimes(3);

        await failWith(missing, { ctx: { options: { ...options } } });
        expect(logger.warn).toHaveBeenCalledTimes(5);
    });

    test('counts one second as one, and leaves out a --pagewait of none', async () => {
        const [, one] = await failWith(missing, {
            ctx: { options: { ...OPTIONS, pagewait: 1 }, pageTimeout: 1000 },
        });
        expect(one).toContain('It waited 1 second (');
        expect(one).toContain('after the 1 second that --pagewait');

        logger.warn.mockClear();
        const [, none] = await failWith(missing, {
            ctx: { options: { ...OPTIONS, pagewait: 0 } },
        });
        expect(none).toContain('captures. On a computer');
        expect(none).not.toContain('--pagewait');
    });

    test('does not suggest showing a browser that is shown already', async () => {
        const [, line] = await failWith(missing, {
            ctx: { options: { ...OPTIONS, headless: 'false' } },
        });

        expect(line).toContain('gives the page. If you report');
    });

    test.each([
        ['an HTTP error', missing, { response: httpResponse(500, HUB) }],
        ['the login form', missing, { page: { $: async () => ({}) } }],
        ['a failure that was not a missing sheet part', boom, {}],
    ])('is not said for %s', async (_label, err, how) => {
        expect(await failWith(err, how)).toHaveLength(1);
    });
});

test('a run stopped while the page is being recorded says nothing', async () => {
    const page = createPage({
        title: async () => {
            isInterrupted.mockReturnValue(true);
            throw new Error('Target closed');
        },
    });
    const missing = Object.assign(new Error('failed'), { missingSheetPart: '#grid-wrap' });

    await expect(
        keepEvidenceOfFailure(page, { ...CTX, options: {}, pageTimeout: 1000 }, async () => {
            throw missing;
        })
    ).rejects.toBe(missing);
    expect(logger.warn).not.toHaveBeenCalled();
});

describe('a page that took too long to load (issue #1034)', () => {
    /** Puppeteer's class, by the name its instances carry. */
    class TimeoutError extends Error {
        name = 'TimeoutError';
    }
    const tooSlow = () => new TimeoutError('Navigation timeout of 90000 ms exceeded');

    test('keeps the first words and the class, and says what was opened', async () => {
        const err = tooSlow();
        const page = { goto: jest.fn().mockRejectedValue(err) };

        await expect(openPage(page, `${SHEET}?ticket=secret`, 90000)).rejects.toBe(err);

        expect(err).toBeInstanceOf(TimeoutError);
        expect(err.message).toBe(
            `Navigation timeout of 90000 ms exceeded while opening ${SHEET}. --browser-page-timeout sets the limit.`
        );
        expect(err.pageLoadTimeout).toBe(true);
        expect(isAbortArtifact(err)).toBe(false);
    });

    test('is recognised when the packaged program numbered the class', async () => {
        const err = Object.assign(tooSlow(), { name: 'TimeoutError2' });

        await expect(
            openPage({ goto: jest.fn().mockRejectedValue(err) }, SHEET, 90000)
        ).rejects.toMatchObject({ pageLoadTimeout: true });
        expect(err.message).toContain('--browser-page-timeout sets the limit.');
    });

    test.each([
        ['TimeoutError', true],
        ['TimeoutError2', true],
        ['TargetCloseError2', true],
        ['MyTimeoutError', false],
        ['TimeoutErrorX', false],
        ['Error', false],
        [undefined, false],
    ])('an error named %s: %p', (name, expected) => {
        expect(isPuppeteerError({ name }, 'TimeoutError', 'TargetCloseError')).toBe(expected);
        expect(isPuppeteerError(undefined, 'TimeoutError')).toBe(false);
    });

    test('another failure passes through as it is', async () => {
        const err = new Error('net::ERR_EMPTY_RESPONSE at https://sense.example.com');

        await expect(
            openPage({ goto: jest.fn().mockRejectedValue(err) }, SHEET, 90000)
        ).rejects.toBe(err);
        expect(err.message).toBe('net::ERR_EMPTY_RESPONSE at https://sense.example.com');
        expect(err.pageLoadTimeout).toBeUndefined();
        expect(explainPageLoadTimeout(undefined, 'while waiting')).toBeUndefined();
    });

    test('waits for a quiet page within the limit, and gives its response', async () => {
        const goto = jest.fn().mockResolvedValue('response');

        await expect(openPage({ goto }, SHEET, 3000)).resolves.toBe('response');
        expect(goto).toHaveBeenCalledWith(SHEET, { waitUntil: 'networkidle2', timeout: 3000 });
    });
});

test('an address and a title fit a log line, and hold nothing private', () => {
    expect(printableAddress('https://user:pw@sense.example.com/a?ticket=1#frag')).toBe(
        'https://sense.example.com/a'
    );
    expect(printableTitle(` two\n words ${'x'.repeat(300)}`)).toMatch(/^two words x{190}$/);
});

describe('getting ready to record an app that cannot be opened (issue #1034)', () => {
    const BEFORE = './img/a/overview-before-failed.png';
    const AFTER = './img/a/overview-after-failed.png';

    test.each([
        ['its sheets: old pictures of both go', 'loginpage', BEFORE, [AFTER, BEFORE]],
        ['the overview afterwards: the first is kept', 'loginpage-after', AFTER, [AFTER]],
    ])('for %s', (_label, loginPagePrefix, imagePath, removed) => {
        const ctx = prepareOpeningEvidence({
            appImageDir: './img/a',
            loginPagePrefix,
            askedFor: HUB,
        });

        expect(ctx).toEqual({
            imagePath,
            failure: 'the app could not be opened',
            askedFor: HUB,
        });
        expect(removeStaleImage.mock.calls.flat()).toEqual(removed);
    });
});
