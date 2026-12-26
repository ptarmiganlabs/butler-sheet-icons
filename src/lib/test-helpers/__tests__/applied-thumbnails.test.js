import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The live suites ask this check whether a run did its work, and they run only against a live
// server. So the check itself is tested here: against an app in memory, with a run that does
// everything right, and then with one thing going wrong at a time.

const APP_ID = '11111111-1111-4111-8111-111111111111';
const LIBRARY = 'My library';

/** What the server has: the app's sheets, and the stored images by name. */
let sheets;
let stored;

const readSheetIconState = jest.fn(async () => structuredClone(sheets));
const readLibraryImages = jest.fn(async (options, names) =>
    names.map((name) => stored.get(name).image)
);
const readCloudImage = jest.fn(
    async (options, iconUrl) => stored.get(iconUrl.split('/').pop()).image
);

const realStoredImages = await import('../stored-images.js');
const realIconState = await import('../sheet-icon-state.js');
const realCloudThumbnails = await import('../../cloud/cloud-delete-thumbnails.js');

jest.unstable_mockModule('../sheet-icon-state.js', () => ({
    ...realIconState,
    readSheetIconState,
}));
jest.unstable_mockModule('../stored-images.js', () => ({
    ...realStoredImages,
    readCloudImage,
    readLibraryImages,
    readLibraryImageDates: async () => new Map([...stored].map(([name, { date }]) => [name, date])),
}));
jest.unstable_mockModule('../../cloud/cloud-delete-thumbnails.js', () => ({
    ...realCloudThumbnails,
    listExistingCloudThumbnails: async () => [...stored.keys()].map((name) => ({ name })),
}));
jest.unstable_mockModule('../../cloud/cloud-enigma.js', () => ({
    setupEnigmaConnection: () => ({}),
}));
jest.unstable_mockModule('../../qseow/qseow-enigma.js', () => ({
    setupEnigmaConnection: () => ({}),
}));

const { excludedSheets, findThumbnailProblems, readCloudThumbnails, readQseowThumbnails } =
    await import('../applied-thumbnails.js');

const PLATFORMS = {
    qseow: {
        read: readQseowThumbnails,
        folderUrl: `/content/${LIBRARY}/`,
        nameStart: `thumbnail-${APP_ID}-`,
        // Overwrites the image that has the name.
        nameToStore: (name) => name,
    },
    cloud: {
        read: readCloudThumbnails,
        folderUrl: `/api/v1/apps/${APP_ID}/media/files/thumbnails/`,
        nameStart: 'thumbnail-',
        // Refuses a name that is taken, so the program picks another one.
        nameToStore: (name) => {
            let free = name;
            for (let number = 2; stored.has(free); number += 1) {
                free = name.replace('.png', `-${number}.png`);
            }
            return free;
        },
    },
};

describe.each(Object.keys(PLATFORMS))('findThumbnailProblems, %s', (platform) => {
    const { read, folderUrl, nameStart, nameToStore } = PLATFORMS[platform];
    let options;
    let imageDir;
    let uploads;

    /**
     * Does what a run does, sheet by sheet: takes a picture, stores it, points the sheet at it.
     *
     * @param {object} [wrong] - What goes wrong with sheet 2: a function in place of one step.
     * @param {string} [excluded] - The number of the sheet that the run leaves out.
     *
     * @returns {void}
     */
    const run = (wrong = {}, excluded = options.excludeSheetNumber) => {
        sheets.forEach((sheet, index) => {
            const number = index + 1;
            if (!sheet.shouldHaveIcon || excluded === String(number)) {
                return;
            }

            const faulty = number === 2 ? wrong : {};
            const blurred = options.blurSheetNumber.includes(String(number)) ? '-blurred' : '';
            const name = `${nameStart}${number}${blurred}.png`;
            const save = (image) => {
                const file = path.join(imageDir, name);
                fs.writeFileSync(file, image);
                // A real run takes its pictures seconds after the app was read. Here it can be the
                // same millisecond, and on Linux and Windows a new file can get an earlier time
                // than the clock shows.
                const secondLater = new Date(Date.now() + 1000);
                fs.utimesSync(file, secondLater, secondLater);
            };
            const store = (image) => {
                const storedAs = nameToStore(name);
                stored.set(storedAs, {
                    image: Buffer.from(image),
                    date: `upload ${(uploads += 1)}`,
                });
                return storedAs;
            };

            (faulty.save ?? save)(`picture of sheet ${number}`);
            const storedAs = (faulty.store ?? store)(`picture of sheet ${number}`, store) ?? name;
            const show = (iconUrl) => Object.assign(sheet, { iconUrl });
            (faulty.show ?? show)(`${folderUrl}${storedAs}`, show);
        });
    };

    /**
     * Has the app checked before and after a run, as the live suites do.
     *
     * @param {Function} [doRun] - The run.
     *
     * @returns {Promise<string[]>} The problems found.
     */
    const check = async (doRun = run) => {
        const before = await read(options, APP_ID);
        doRun();
        return findThumbnailProblems(before, await read(options, APP_ID));
    };

    beforeEach(() => {
        const imagedir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-applied-thumbnails-'));
        imageDir = path.join(imagedir, platform, APP_ID);
        fs.mkdirSync(imageDir, { recursive: true });
        options = {
            imagedir,
            contentlibrary: LIBRARY,
            tenanturl: 'tenant.example.com',
            apikey: 'made-up',
            blurSheetNumber: '1',
            blurSheetStatus: [],
            blurSheetTag: '',
        };
        uploads = 0;
        stored = new Map();
        sheets = ['Overview', 'Margins', 'Drafts', 'Hidden'].map((title, index) => ({
            id: `sheet-${index + 1}`,
            title,
            iconUrl: '',
            shouldHaveIcon: title !== 'Hidden',
        }));
    });

    afterEach(() => {
        fs.rmSync(options.imagedir, { recursive: true, force: true });
    });

    test('has nothing to say about a first run, or about one that makes the same pictures', async () => {
        expect(await check()).toEqual([]);
        expect(await check()).toEqual([]);
    });

    test('finds an image that was not uploaded, in a first run and in a later one', async () => {
        const failing = () => run({ store: () => {} });

        expect(await check(failing)).toEqual([
            `Sheet 2 "Margins" shows ${nameStart}2.png, which is not stored`,
        ]);
        run();
        expect(await check(failing)).toEqual([
            `Sheet 2 "Margins" shows ${nameStart}2.png, which was stored before the run`,
        ]);
    });

    test('finds a sheet that was not pointed at its image', async () => {
        expect(await check(() => run({ show: () => {} }))).toEqual([
            'Sheet 2 "Margins" has no thumbnail',
        ]);
    });

    test('finds a sheet that shows the image of another one', async () => {
        const show = (iconUrl, reallyShow) => reallyShow(iconUrl.replace('2.png', '3.png'));

        expect(await check(() => run({ show }))).toEqual([
            `Sheet 2 "Margins" shows ${folderUrl}${nameStart}3.png, and not ${nameStart}2.png`,
        ]);
    });

    test('finds a sheet that shows something BSI did not make', async () => {
        const show = (iconUrl, reallyShow) => reallyShow('/resources/hub/img/thumbnail.png');

        expect(await check(() => run({ show }))).toEqual([
            `Sheet 2 "Margins" shows /resources/hub/img/thumbnail.png, and not ${nameStart}2.png`,
        ]);
    });

    test('finds a sheet that was skipped, and so kept the thumbnail it had', async () => {
        run();
        const skipped = { save: () => {}, store: () => {}, show: () => {} };

        expect(await check(() => run(skipped))).toEqual([
            `Sheet 2 "Margins" shows ${nameStart}2.png, which was stored before the run`,
        ]);
    });

    test('finds a sheet of which the run took no picture', async () => {
        run();
        fs.utimesSync(path.join(imageDir, `${nameStart}2.png`), 0, 0);

        expect(await check(() => run({ save: () => {} }))).toEqual([
            `Sheet 2 "Margins" was not captured: the run did not save ${path.join(imageDir, `${nameStart}2.png`)}`,
        ]);
    });

    test('finds a stored image that is not the picture the run took', async () => {
        const store = (image, reallyStore) => reallyStore('another picture');

        expect(await check(() => run({ store }))).toEqual([
            `Sheet 2 "Margins" shows another picture than the one the run took: ${nameStart}2.png`,
        ]);
    });

    test('finds a sheet that should have been blurred and was not', async () => {
        const before = await read(options, APP_ID);
        run();
        const after = await read(options, APP_ID);
        after.options = { ...options, blurSheetNumber: ['1', '3'] };

        expect(await findThumbnailProblems(before, after)).toEqual([
            `Sheet 3 "Drafts" shows ${folderUrl}${nameStart}3.png, and not ${nameStart}3-blurred.png`,
        ]);
    });

    test('finds a stored image in which a blurred sheet can be read', async () => {
        const leak = () => {
            run();
            stored.set(`${nameStart}1.png`, { image: Buffer.from('readable'), date: 'long ago' });
        };

        expect(await check(leak)).toEqual([
            `Sheet 1 "Overview" is blurred, but can be read in ${nameStart}1.png`,
        ]);
    });

    test('takes the blurred picture under the name of the readable one', async () => {
        const replace = () => {
            run();
            stored.set(`${nameStart}1.png`, stored.get(`${nameStart}1-blurred.png`));
        };

        expect(await check(replace)).toEqual([]);
    });

    test('takes either image when a sheet can be blurred for its status or tag', async () => {
        const before = await read(options, APP_ID);
        run();
        const after = await read(options, APP_ID);
        after.options = { ...options, blurSheetNumber: [], blurSheetStatus: ['private'] };

        expect(await findThumbnailProblems(before, after)).toEqual([]);
    });

    test('finds a new thumbnail on a sheet that BSI should have left alone', async () => {
        const change = () => {
            run();
            sheets[3].iconUrl = `${folderUrl}${nameStart}4.png`;
        };

        expect(await check(change)).toEqual([
            'Sheet 4 "Hidden" is hidden or empty, but its thumbnail was changed',
        ]);
    });

    test('has nothing to say about a sheet that is excluded and left as it was', async () => {
        options.excludeSheetNumber = '3';

        expect(await check()).toEqual([]);
        run({}, '');
        expect(await check()).toEqual([]);
    });

    test('finds a new thumbnail on an excluded sheet, in a first run and in a later one', async () => {
        options.excludeSheetNumber = '3';
        const ignoring = () => run({}, '');

        expect(await check(ignoring)).toEqual([
            'Sheet 3 "Drafts" is excluded, but its thumbnail was changed',
        ]);
        // On a client-managed server the new image has the name of the old one.
        const again = {
            qseow: `${nameStart}3.png was stored again`,
            cloud: 'its thumbnail was changed',
        };
        expect(await check(ignoring)).toEqual([
            `Sheet 3 "Drafts" is excluded, but ${again[platform]}`,
        ]);
    });

    test('finds an excluded sheet whose image the run deleted', async () => {
        options.excludeSheetNumber = '3';
        run({}, '');
        const cleanUp = () => {
            run();
            stored.delete(`${nameStart}3.png`);
        };

        expect(await check(cleanUp)).toEqual([
            `Sheet 3 "Drafts" is excluded, but ${nameStart}3.png was deleted`,
        ]);
    });

    test('takes no blame for an image that was missing before the run', async () => {
        options.excludeSheetNumber = '3';
        run({}, '');
        stored.delete(`${nameStart}3.png`);

        expect(await check()).toEqual([]);
    });

    test('finds the wrong sheet left out', async () => {
        options.excludeSheetNumber = '3';

        expect(await check(() => run({}, '2'))).toEqual([
            'Sheet 2 "Margins" has no thumbnail',
            'Sheet 3 "Drafts" is excluded, but its thumbnail was changed',
        ]);
    });

    test('names the excluded sheets that would have been captured', async () => {
        const titles = async (excludeSheetNumber) =>
            excludedSheets(await read({ ...options, excludeSheetNumber }, APP_ID)).map(
                ({ title }) => title
            );

        expect(await titles(['3', '4', '5'])).toEqual(['Drafts']);
        expect(await titles(undefined)).toEqual([]);
    });

    test('finds a sheet that is gone', async () => {
        const remove = () => {
            run();
            sheets.pop();
        };

        expect(await check(remove)).toEqual(['Sheet "Hidden" is gone from the app']);
    });

    test('does not pass an app in which there is nothing to capture', async () => {
        sheets = sheets.slice(3);

        expect(await check()).toEqual(['The app has no sheet that should get a thumbnail']);
    });

    test('does not pass an app in which every sheet is excluded', async () => {
        options.excludeSheetNumber = ['1', '2', '3'];

        expect(await check(() => {})).toEqual(['The app has no sheet that should get a thumbnail']);
    });
});
