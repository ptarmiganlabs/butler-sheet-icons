/**
 * Whether each value of `--includesheetpart` captures the part of the page that it should.
 *
 * What a run returns cannot show it, and neither can the size of the picture: every picture gets the
 * same shape, whatever it is of (issue #1246). But BSI gets it into that shape by making the browser
 * window taller or shorter, and by how much depends on what else is on the page. So the window, as it
 * is after the capture, says how much of the page is outside the picture. Each part takes in the one
 * before it and something more, so each should leave less outside.
 *
 * It takes a live server to tell. The parts are elements of Qlik Sense's own page, and Qlik can change
 * it in any release (issue #909).
 *
 * One thing this cannot see: what the something more is. For that, somebody has to look at the
 * pictures.
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

import fs from 'node:fs';

import {
    CAPTURE_VIEWPORT,
    formatSize,
    isThumbnailAspect,
    thumbnailHeightForWidth,
} from '../util/thumbnail-aspect.js';

/**
 * @typedef {object} CapturedPart
 * @property {string} part - The value of `--includesheetpart`.
 * @property {{width: number, height: number}} viewport - The browser window after the capture.
 * @property {{width: number, height: number}} picture - The size of the picture.
 */

/**
 * Captures a sheet once for each part, in one browser that is already signed in.
 *
 * All of it on one sign-in, because client-managed Qlik Sense allows a user only five in six minutes.
 *
 * @param {object} browser - The browser.
 * @param {readonly string[]} parts - The values of `--includesheetpart`, from the smallest part up.
 * @param {number} pageTimeout - How long a page waits for something to appear, in milliseconds. The
 *     program sets this on its own pages. Without it, Puppeteer gives up after 30 seconds.
 * @param {(page: object, part: string) => Promise<string>} capture - Captures the sheet and says which
 *     file the picture is in.
 *
 * @returns {Promise<CapturedPart[]>} What was captured, in the same order.
 */
export const captureSheetParts = async (browser, parts, pageTimeout, capture) => {
    const captures = [];

    for (const part of parts) {
        // A page for each, because BSI changes the size of a page once and then keeps it. It opens
        // signed in: a browser's pages share their cookies.
        const page = await browser.newPage();
        try {
            await page.setViewport({ ...CAPTURE_VIEWPORT, deviceScaleFactor: 1 });
            page.setDefaultTimeout(pageTimeout);
            const image = fs.readFileSync(await capture(page, part));

            captures.push({
                part,
                viewport: page.viewport(),
                // Where every PNG file has its size.
                picture: { width: image.readUInt32BE(16), height: image.readUInt32BE(20) },
            });
        } finally {
            await page.close();
        }
    }

    return captures;
};

/**
 * Lists the parts that were not captured as they should have been.
 *
 * @param {CapturedPart[]} captures - What was captured, from the smallest part up.
 *
 * @returns {string[]} One sentence per problem. Empty when there is none.
 */
export const findSheetPartProblems = (captures) => {
    const problems = [];

    captures.forEach(({ part, viewport, picture }, index) => {
        if (picture.width !== viewport.width || !isThumbnailAspect(picture)) {
            const { width } = viewport;
            const wanted = formatSize({ width, height: thumbnailHeightForWidth(width) });
            problems.push(`The picture of part ${part} is ${formatSize(picture)}, not ${wanted}`);
            return;
        }

        const outside = ({ viewport: window, picture: { height } }) => window.height - height;
        const previous = captures[index - 1];
        if (previous && outside(captures[index]) >= outside(previous)) {
            problems.push(
                `Part ${part} leaves ${outside(captures[index])} pixels of the page out, which is no ` +
                    `fewer than part ${previous.part} does (${outside(previous)})`
            );
        }
    });

    return problems;
};
