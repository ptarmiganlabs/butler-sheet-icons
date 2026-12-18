import { describe, test, expect, jest, afterEach } from '@jest/globals';

import {
    SENSE_ERROR_DIALOG_SELECTOR,
    assertNoSenseErrorDialog,
    readSenseErrorDialog,
    waitForSheetPart,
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

    test('never waits for the sheet alone once the dialog is showing', async () => {
        const page = pageWith([dialogElement('An error occurred\nAccess is denied.')]);

        await expect(waitForSheetPart(page, '#grid-wrap', CTX)).rejects.toThrow('Access is denied');
        expect(page.waitForSelector).toHaveBeenCalledTimes(1);
    });
});
