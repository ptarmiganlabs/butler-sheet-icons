import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { captureSheetParts, findSheetPartProblems } from '../captured-sheet-parts.js';

// The live suites ask this check whether each sheet part is what it should be, and they run only
// against a live server. So the check itself is tested here, with the sizes that a client-managed
// server had in December 2026: a window of 810 pixels, and parts of 681, 721 and 810 of them.

/**
 * What there is after the capture of a part that took up some of a window of 1230x810.
 *
 * @param {string} part - The part.
 * @param {number} height - The height of the part in that window.
 * @param {number} [width] - Its width.
 *
 * @returns {object} The window after BSI changed its height, and the picture.
 */
const captured = (part, height, width = 1230) => {
    const wanted = Math.round(width / 1.5);

    return {
        part,
        viewport: { width: 1230, height: 810 + wanted - height },
        picture: { width, height: wanted },
    };
};

describe('findSheetPartProblems', () => {
    test('has nothing to say about parts that each show more of the page', () => {
        const parts = [
            captured('1', 681),
            captured('2', 721),
            captured('3', 770),
            captured('4', 810),
        ];

        expect(findSheetPartProblems(parts)).toEqual([]);
    });

    test('finds a part that shows the same as the one before it', () => {
        const parts = [captured('1', 681), captured('2', 681), captured('4', 810)];

        expect(findSheetPartProblems(parts)).toEqual([
            'Part 2 leaves 129 pixels of the page out, which is no fewer than part 1 does (129)',
        ]);
    });

    test('finds two parts that have changed places', () => {
        const parts = [captured('1', 681), captured('2', 770), captured('3', 721)];

        expect(findSheetPartProblems(parts)).toEqual([
            'Part 3 leaves 89 pixels of the page out, which is no fewer than part 2 does (40)',
        ]);
    });

    test('finds a part that does not span the page, such as a single chart', () => {
        expect(findSheetPartProblems([captured('1', 300, 410), captured('2', 721)])).toEqual([
            'The picture of part 1 is 410x273, not 1230x820',
        ]);
    });

    test('finds a picture that did not get its shape', () => {
        const part = { ...captured('1', 681), picture: { width: 1230, height: 500 } };

        expect(findSheetPartProblems([part])).toEqual([
            'The picture of part 1 is 1230x500, not 1230x820',
        ]);
    });
});

describe('captureSheetParts', () => {
    let folder;

    beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-sheet-parts-'));
    });

    afterEach(() => {
        fs.rmSync(folder, { recursive: true, force: true });
    });

    /**
     * A browser that keeps a list of its pages.
     *
     * @returns {object} The browser.
     */
    const makeBrowser = () => {
        const pages = [];

        return {
            pages,
            newPage: async () => {
                let viewport = null;
                const page = {
                    viewport: () => viewport,
                    setViewport: async (size) => {
                        viewport = size;
                    },
                    setDefaultTimeout: jest.fn(),
                    close: jest.fn(async () => {}),
                };
                pages.push(page);
                return page;
            },
        };
    };

    test('captures every part on a page of its own, and says how big things are', async () => {
        const browser = makeBrowser();
        const capture = async (page, part) => {
            expect(page.viewport()).toEqual({ width: 1230, height: 810, deviceScaleFactor: 1 });
            // As long as the program waits, and not Puppeteer's 30 seconds.
            expect(page.setDefaultTimeout).toHaveBeenCalledWith(90000);
            await page.setViewport({ width: 1230, height: 900 + Number(part) });

            // The start of a PNG file: 16 bytes that are the same in every one, then its size.
            const image = Buffer.alloc(24);
            image.writeUInt32BE(1230, 16);
            image.writeUInt32BE(820, 20);
            const file = path.join(folder, `${part}.png`);
            fs.writeFileSync(file, image);
            return file;
        };

        expect(await captureSheetParts(browser, ['1', '4'], 90000, capture)).toEqual([
            {
                part: '1',
                viewport: { width: 1230, height: 901 },
                picture: { width: 1230, height: 820 },
            },
            {
                part: '4',
                viewport: { width: 1230, height: 904 },
                picture: { width: 1230, height: 820 },
            },
        ]);
        expect(browser.pages).toHaveLength(2);
        browser.pages.forEach(({ close }) => expect(close).toHaveBeenCalledTimes(1));
    });

    test('closes the page, and says why, when a part cannot be captured', async () => {
        const browser = makeBrowser();
        const capture = async () => {
            throw new Error('Waiting for selector failed');
        };

        await expect(captureSheetParts(browser, ['1', '2'], 90000, capture)).rejects.toThrow(
            'Waiting for selector failed'
        );
        expect(browser.pages).toHaveLength(1);
        expect(browser.pages[0].close).toHaveBeenCalledTimes(1);
    });
});
