import { describe, test, expect, jest, afterEach } from '@jest/globals';

import {
    SENSE_ERROR_DIALOG_SELECTOR,
    assertNoSenseErrorDialog,
    isRefusedForTooManySessions,
    readSenseErrorDialog,
    waitForSheetPart,
    watchForTooManySessions,
} from '../sense-error-dialog.js';

/** Stands in for the platform error class. */
class TestError extends Error {}

const CTX = { insteadOf: 'the sheet', ErrorClass: TestError };

/**
 * A dialog element the way the in-page function reads one.
 *
 * @param {string} innerText - What the whole dialog shows.
 * @param {object} [extra] - What else the dialog has.
 * @param {string} [extra.details] - Text of the expandable section.
 * @param {boolean} [extra.visible] - Whether it is on screen.
 *
 * @returns {object} Element-shaped object.
 */
const dialogElement = (innerText, { details, visible = true } = {}) => ({
    innerText,
    offsetWidth: visible ? 400 : 0,
    offsetHeight: visible ? 200 : 0,
    querySelector: () => (details === undefined ? null : { innerText: details }),
});

/**
 * A page that runs the in-page function for real, against a document holding `elements`.
 *
 * @param {object[]} elements - What the dialog selector finds.
 *
 * @returns {object} Page-shaped object.
 */
const pageWith = (elements) => ({
    evaluate: jest.fn(async (fn, ...args) => {
        globalThis.document = {
            querySelectorAll: (selector) =>
                selector === SENSE_ERROR_DIALOG_SELECTOR ? elements : [],
        };
        return fn(...args);
    }),
    waitForSelector: jest.fn().mockResolvedValue(undefined),
});

afterEach(() => {
    delete globalThis.document;
});

describe('readSenseErrorDialog', () => {
    test('quotes the dialog on one line, without the Details label', async () => {
        // The text of the live dialog, as the browser returned it.
        const page = pageWith([
            dialogElement('An error occurred\n\nAccess is denied.\n\nDetails', {
                details: 'Details',
            }),
        ]);

        await expect(readSenseErrorDialog(page)).resolves.toBe(
            'An error occurred: Access is denied.'
        );
    });

    test('does not depend on the language', async () => {
        const page = pageWith([
            dialogElement('Ett fel inträffade\n\nÅtkomst nekad.\n\nDetaljer', {
                details: 'Detaljer',
            }),
        ]);

        await expect(readSenseErrorDialog(page)).resolves.toBe(
            'Ett fel inträffade: Åtkomst nekad.'
        );
    });

    test.each([
        ['no dialog', []],
        ['a dialog that is not visible', [dialogElement('Old news', { visible: false })]],
    ])('finds nothing with %s', async (_name, elements) => {
        await expect(readSenseErrorDialog(pageWith(elements))).resolves.toBeNull();
    });

    test('still counts a visible dialog without text', async () => {
        await expect(readSenseErrorDialog(pageWith([dialogElement('')]))).resolves.toBe(
            '(a dialog without text)'
        );
    });

    test('keeps the quote to a length that fits a log line', async () => {
        const text = await readSenseErrorDialog(pageWith([dialogElement('x'.repeat(5000))]));

        expect(text).toHaveLength(303);
    });

    test('a failed check never costs the run its thumbnail', async () => {
        const logger = { debug: jest.fn() };
        const page = { evaluate: jest.fn().mockRejectedValue(new Error('context destroyed')) };

        await expect(readSenseErrorDialog(page, logger)).resolves.toBeNull();
        expect(logger.debug).toHaveBeenCalled();
        await expect(readSenseErrorDialog({})).resolves.toBeNull();
    });
});

describe('isRefusedForTooManySessions (issue #1312)', () => {
    const GERMAN = 'Ein Fehler ist aufgetreten\nZu viele Sitzungen sind gleichzeitig aktiv.';
    const NOTIFICATION = '{"jsonrpc":"2.0","method":"OnMaxParallelSessionsExceeded","params":{}}';

    /**
     * A page whose websocket frames a test can send.
     *
     * @param {object[]} elements - What the dialog selector finds.
     *
     * @returns {object} The page, with `receive(payload)` and its `cdp` session.
     */
    const watchedPage = (elements) => {
        const heard = {};
        const cdp = {
            on: (event, listener) => {
                heard[event] = listener;
            },
            send: jest.fn().mockResolvedValue(undefined),
            detach: jest.fn().mockResolvedValue(undefined),
        };
        return Object.assign(pageWith(elements), {
            cdp,
            createCDPSession: jest.fn().mockResolvedValue(cdp),
            receive: (payloadData) =>
                heard['Network.webSocketFrameReceived']({ response: { payloadData } }),
        });
    };

    test('recognises the notification, whatever language the dialog is in', async () => {
        const page = watchedPage([dialogElement(GERMAN)]);
        await watchForTooManySessions(page);
        page.receive(NOTIFICATION);
        page.receive('{"jsonrpc":"2.0","method":"OnConnected"}');

        await expect(isRefusedForTooManySessions(page)).resolves.toBe(true);
        expect(page.cdp.send).toHaveBeenCalledWith('Network.enable');
        // Not left running while the sheets are captured.
        expect(page.cdp.detach).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['another notification', '{"method":"OnLicenseAccessDenied"}'],
        ['the word in an answer from the engine', '{"result":"OnMaxParallelSessionsExceeded"}'],
        ['a frame that is not JSON', 'OnMaxParallelSessionsExceeded {'],
        ['a frame without text', undefined],
    ])('takes %s for something else', async (_what, payload) => {
        const page = watchedPage([dialogElement(GERMAN)]);
        await watchForTooManySessions(page);
        page.receive(payload);

        await expect(isRefusedForTooManySessions(page)).resolves.toBe(false);
    });

    test.each([
        [
            'An error occurred\nYou cannot access Qlik Sense because you have too many sessions active in parallel.',
            true,
        ],
        ['An error occurred\nAccess is denied.', false],
        ['An error occurred\nYou cannot access Qlik Sense because you have no access pass.', false],
        ['An error occurred\nToo many sessions.', false],
    ])('without the notification, goes by the English text: %j', async (text, refused) => {
        const page = watchedPage([dialogElement(text)]);
        await watchForTooManySessions(page);

        await expect(isRefusedForTooManySessions(page)).resolves.toBe(refused);
    });

    test('an app that opened was not refused', async () => {
        const page = watchedPage([]);
        await watchForTooManySessions(page);

        await expect(isRefusedForTooManySessions(page)).resolves.toBe(false);
    });

    test('a page that cannot be watched, or not be let go of, costs nothing', async () => {
        const english = [dialogElement('Too many sessions active in parallel')];
        const unwatchable = watchedPage(english);
        unwatchable.createCDPSession.mockRejectedValue(new Error('Target closed'));
        await expect(watchForTooManySessions(unwatchable)).resolves.toBeUndefined();
        await expect(isRefusedForTooManySessions(unwatchable)).resolves.toBe(true);

        const stuck = watchedPage(english);
        stuck.cdp.detach.mockRejectedValue(new Error('Target closed'));
        await watchForTooManySessions(stuck);
        await expect(isRefusedForTooManySessions(stuck)).resolves.toBe(true);
    });
});

describe('assertNoSenseErrorDialog', () => {
    test('throws the platform error, quoting the dialog and carrying its text', async () => {
        const page = pageWith([dialogElement('An error occurred\nAccess is denied.')]);

        const err = await assertNoSenseErrorDialog(page, CTX).catch((e) => e);

        expect(err).toBeInstanceOf(TestError);
        expect(err.message).toBe(
            'Qlik Sense showed an error message instead of the sheet: "An error occurred: Access is denied."'
        );
        expect(err.senseErrorDialog).toBe('An error occurred: Access is denied.');
    });

    test('is silent when there is no dialog', async () => {
        await expect(assertNoSenseErrorDialog(pageWith([]), CTX)).resolves.toBeUndefined();
    });
});

describe('waitForSheetPart', () => {
    test('waits for the sheet or the dialog, whichever comes first', async () => {
        const page = pageWith([]);

        await waitForSheetPart(page, '#grid-wrap', CTX);

        expect(page.waitForSelector.mock.calls).toEqual([
            [`#grid-wrap, ${SENSE_ERROR_DIALOG_SELECTOR}`],
            ['#grid-wrap'],
        ]);
    });

    test('a timeout still names the sheet part, and only that', async () => {
        const page = pageWith([]);
        page.waitForSelector.mockImplementation(async (selector) => {
            throw new Error(`Waiting for selector \`${selector}\` failed`);
        });

        await expect(waitForSheetPart(page, '#grid-wrap', CTX)).rejects.toThrow(
            /^Waiting for selector `#grid-wrap` failed$/
        );
    });

    test.each([
        ['neither comes', 0, 'TimeoutError'],
        ['the dialog went away and the sheet did not come', 1, 'TimeoutError'],
        ['the packaged program numbered the class', 0, 'TimeoutError2'],
    ])(
        'a timeout is marked with the missing sheet part when %s',
        async (_label, answered, name) => {
            const page = pageWith([]);
            const timeout = Object.assign(new Error('Waiting failed'), { name });
            page.waitForSelector.mockRejectedValue(timeout);
            if (answered) page.waitForSelector.mockResolvedValueOnce(undefined);

            await expect(waitForSheetPart(page, '#grid-wrap', CTX)).rejects.toBe(timeout);
            expect(timeout.missingSheetPart).toBe('#grid-wrap');
            expect(page.waitForSelector).toHaveBeenCalledTimes(answered + 1);
        }
    );

    test('a wait that failed for another reason is not marked', async () => {
        const page = pageWith([]);
        const gone = new Error('Target closed');
        page.waitForSelector.mockRejectedValue(gone);

        await expect(waitForSheetPart(page, '#grid-wrap', CTX)).rejects.toBe(gone);
        expect(gone.missingSheetPart).toBeUndefined();
    });

    test('never waits for the sheet alone once the dialog is showing', async () => {
        const page = pageWith([dialogElement('An error occurred\nAccess is denied.')]);

        await expect(waitForSheetPart(page, '#grid-wrap', CTX)).rejects.toThrow('Access is denied');
        expect(page.waitForSelector).toHaveBeenCalledTimes(1);
    });
});
