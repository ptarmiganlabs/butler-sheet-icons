import { describe, test, expect, jest, beforeEach, afterEach } from '@jest/globals';

const isInterrupted = jest.fn(() => false);
const removeStaleImage = jest.fn();

jest.unstable_mockModule('../interrupt.js', () => ({ isInterrupted }));
jest.unstable_mockModule('../image-dir.js', () => ({ removeStaleImage }));

const { keepEvidenceOfFailure, EVIDENCE_TIMEOUT_MS } = await import('../sheet-failure-evidence.js');

const boom = new Error('capture failed');
const logger = { warn: jest.fn(), debug: jest.fn() };
const CTX = { imagePath: './img/sheet-3-failed.png', iSheetNum: 3, logPrefix: 'TEST', logger };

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
        const page = createPage({ title: never, screenshot: never });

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
