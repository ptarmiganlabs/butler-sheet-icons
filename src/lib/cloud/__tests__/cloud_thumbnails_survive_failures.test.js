/**
 * A run that fails or is stopped must leave every sheet with the thumbnail it had (issue #1217).
 *
 * That is a statement about a whole tenant after a whole run, so nothing here asserts which
 * function was called. A small stand-in for the tenant keeps the two things that have to agree -
 * the image files in the app's media library, and the address each sheet's thumbnail points at -
 * and the real capture loop, clean-up, upload and update run against it. Only what sits outside
 * them is faked: the browser, the engine connection and the REST client.
 *
 * The stand-in copies three things about Qlik Cloud that decide whether a fix works:
 *
 * - An upload to a name that is taken is refused with 409. Qlik documents it, and BSI's CI has
 *   seen it. A fix that relies on replacing a file in place passes against a kinder fake.
 * - Changes to a sheet are visible to every session at once, but are lost unless the app is saved.
 * - A sheet that may not be changed is still listed and can still be read.
 *
 * It also watches every delete and every upload: whatever a test is about, it fails if an image was
 * deleted while a sheet showed it, or if a readable image was uploaded for a sheet that was to be
 * blurred.
 */
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    jest,
    test,
} from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

const APP_ID = 'app-1';

/** The tenant under test, replaced before every test. */
let tenant;

/** What goes wrong in the current test. Nothing does unless a test says so. */
let trouble;

/** Images that were deleted while a sheet showed them. */
let deletedWhileShown;

/** What the uploaded images show, over all runs of the current test. */
let uploaded;

/**
 * How many engine sessions the current run has opened. The first is for the capture, the second for
 * reading which images the sheets use, and the third for the update. When a blurred sheet showed a
 * readable image, there is a fourth, for reading that again.
 */
let engineSessions;

const mockLogger = {
    info: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    silly: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
};

/**
 * The address a sheet's thumbnail has when it uses one of the app's own images.
 *
 * @param {string} name - Image file name.
 *
 * @returns {string} The address, as BSI writes it.
 */
const imageUrl = (name) => `/api/v1/apps/${APP_ID}/media/files/thumbnails/${name}`;

/**
 * Builds a sheet for the tenant.
 *
 * @param {string} id - Engine object id; also the title, and what the sheet's pictures say.
 * @param {string} [image] - Image file the sheet's thumbnail uses. Leave out for no thumbnail.
 *
 * @returns {object} The sheet. Set `locked` for one that refuses changes.
 */
const sheet = (id, image) => ({ id, url: image ? imageUrl(image) : '', locked: false });

/**
 * Sets the tenant up. Sheets are in the app's order, so the first one is sheet number 1.
 *
 * @param {object[]} sheets - From {@link sheet}.
 * @param {Record<string, string>} files - Image files by name, with a word for what they show.
 *
 * @returns {void}
 */
const setUpTenant = (sheets, files) => {
    tenant = {
        saved: structuredClone(sheets),
        inMemory: structuredClone(sheets),
        files: new Map(Object.entries(files)),
    };
};

/**
 * What is seen at a thumbnail address: the picture behind it, `no thumbnail` when it is empty, and
 * `BROKEN` when the file it names is not there.
 *
 * @param {string} url - The address.
 *
 * @returns {string} What is seen.
 */
const pictureAt = (url) =>
    url ? (tenant.files.get(url.split('/').pop()) ?? 'BROKEN') : 'no thumbnail';

/**
 * What each sheet shows once the engine has let go of the app.
 *
 * @returns {Record<string, string>} What is shown, by sheet id.
 */
const whatSheetsShow = () =>
    Object.fromEntries(tenant.saved.map(({ id, url }) => [id, pictureAt(url)]));

/** The REST client, over {@link tenant}. */
class FakeQlikSaas {
    /**
     * Lists the media library, or reads the app's metadata.
     *
     * @param {string} apiPath - Path below `/api/v1/`.
     *
     * @returns {Promise<object|object[]>} The answer.
     */
    async Get(apiPath) {
        if (apiPath === `apps/${APP_ID}/media/list`) {
            if (trouble.listing) throw new Error('503 from media/list');
            return tenant.files.size > 0 ? [{ type: 'directory', name: 'thumbnails' }] : [];
        }
        if (apiPath === `apps/${APP_ID}/media/list/thumbnails`) {
            return [...tenant.files.keys()].map((name) => ({ type: 'image', name }));
        }
        if (apiPath === `apps/${APP_ID}`) {
            if (trouble.metadata) throw new Error('503 from the app metadata');
            return { attributes: { name: 'App one', published: false, publishTime: '' } };
        }
        throw new Error(`The fake tenant has no answer for GET ${apiPath}`);
    }

    /**
     * Stores an image, unless there already is one by that name.
     *
     * @param {object} request - The request.
     * @param {string} request.path - Path below `/api/v1/`.
     * @param {Buffer} request.data - The image.
     *
     * @returns {Promise<object>} The answer.
     */
    async Put({ path: apiPath, data }) {
        const name = apiPath.replace(`apps/${APP_ID}/media/files/thumbnails/`, '');
        if (tenant.files.has(name)) {
            throw Object.assign(new Error('Request failed with status code 409'), { status: 409 });
        }
        if (trouble.uploadOf && name.startsWith(trouble.uploadOf)) {
            throw new Error(`503 for ${name}`);
        }
        if (trouble.stopAtUploadOf === name) markInterrupted('SIGINT');
        tenant.files.set(name, data.toString());
        uploaded.push(data.toString());
        return { status: 200 };
    }

    /**
     * Deletes an image.
     *
     * @param {string} apiPath - Path below `/api/v1/`.
     *
     * @returns {Promise<object>} The answer.
     */
    async Delete(apiPath) {
        const name = apiPath.replace(`apps/${APP_ID}/media/files/thumbnails/`, '');
        if (trouble.deleting) throw new Error('503 for the delete');
        if (trouble.stopAtDeleteOf === name) markInterrupted('SIGINT');
        if ([...tenant.saved, ...tenant.inMemory].some(({ url }) => url === imageUrl(name))) {
            deletedWhileShown.push(name);
        }
        tenant.files.delete(name);
        return { status: 204 };
    }
}

/**
 * The engine's handle on one sheet.
 *
 * @param {string} id - The sheet's id.
 *
 * @returns {object} The handle.
 */
const sheetHandle = (id) => {
    const current = () => tenant.inMemory.find((item) => item.id === id);

    return {
        getProperties: async () => ({
            qInfo: { qId: id, qType: 'sheet' },
            thumbnail: { qStaticContentUrlDef: { qUrl: current().url } },
        }),
        setProperties: async (changed) => {
            if (current().locked) throw new Error('Access denied');
            current().url = changed.thumbnail.qStaticContentUrlDef.qUrl;
            if (trouble.stopAfterUpdateOf === id) markInterrupted('SIGINT');
            return {};
        },
    };
};

/** The engine's handle on the app. */
const appHandle = {
    createSessionObject: async () => ({
        getLayout: async () => ({
            qAppObjectList: {
                qItems: tenant.inMemory.map(({ id }, index) => ({
                    qInfo: { qId: id },
                    qMeta: { title: id, description: '', approved: false, published: false },
                    qData: { rank: index },
                })),
            },
        }),
    }),
    getObject: async (id) => sheetHandle(id),
    doSave: async () => {
        if (trouble.saving) throw new Error('The app could not be saved');
        tenant.saved = structuredClone(tenant.inMemory);
    },
};

jest.unstable_mockModule('enigma.js', () => ({
    default: {
        create: jest.fn(async () => {
            engineSessions += 1;
            if (trouble.engineSession === engineSessions) throw new Error('No engine session');
            return {
                on: () => {},
                open: async () => ({
                    engineVersion: async () => ({ qComponentVersion: '12.0.0' }),
                    openDoc: async () => appHandle,
                }),
                close: async () => true,
            };
        }),
    },
}));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: mockLogger,
    sleep: jest.fn().mockResolvedValue(undefined),
    getLoggingLevel: () => 'info',
    setLoggingLevel: () => {},
    sendConsoleLogToStderr: () => {},
    isSea: false,
    bsiExecutablePath: os.tmpdir(),
}));

jest.unstable_mockModule('../cloud-repo.js', () => ({ default: FakeQlikSaas }));
jest.unstable_mockModule('../cloud-enigma.js', () => ({ setupEnigmaConnection: () => ({}) }));

jest.unstable_mockModule('../../browser/browser-launch.js', () => ({
    launchBrowserForApp: async () => {
        if (trouble.browser) throw new Error('No browser');
        return {};
    },
    closeBrowserQuietly: async () => {},
}));

jest.unstable_mockModule('../cloud-app-session.js', () => ({
    openCloudAppOverviewPage: async () => {
        if (trouble.signIn) throw new Error('The sign-in was refused');
        return { page: { screenshot: async () => {} }, appUrl: 'https://x', loginSkipped: false };
    },
    captureCloudOverviewAfter: async () => {},
}));

jest.unstable_mockModule('../../util/sense-error-dialog.js', () => ({
    assertNoSenseErrorDialog: async () => {},
}));

// Writes the two files a real capture leaves behind, each saying which sheet it shows. That is
// what lets a test tell a sheet's own new picture from another sheet's.
jest.unstable_mockModule('../sheet-screenshot.js', () => ({
    takeSheetScreenshot: async (page, appUrl, imgDir, appId, item, n) => {
        const id = item.qInfo.qId;
        if (trouble.stopAtCaptureOf === id) {
            markInterrupted('SIGINT');
            throw new Error('Target closed');
        }
        if (trouble.captureOf === id) throw new Error(`Could not capture ${id}`);

        const dir = path.join(imgDir, 'cloud', appId);
        fs.writeFileSync(path.join(dir, `thumbnail-${n}.png`), `new ${id}`);
        fs.writeFileSync(path.join(dir, `thumbnail-${n}-blurred.png`), `new ${id}, blurred`);

        return {
            sheetPos: n,
            fileNameShort: `thumbnail-${n}.png`,
            fileNameShortBlurred: `thumbnail-${n}-blurred.png`,
        };
    },
}));

const { processCloudApp } = await import('../process-cloud-app.js');
const { markInterrupted, resetInterruptState } = await import('../../util/interrupt.js');
const { isAbortArtifact } = await import('../../util/abort-artifact.js');
const { createRunReport } = await import('../../util/run-report.js');

let imagedir;

/**
 * Runs BSI over the app.
 *
 * @param {object} [more] - Options beyond the ones every run here has.
 * @param {object} [report] - Run report to record the run in.
 *
 * @returns {Promise<Error|null>} What the run failed with, or null when it succeeded.
 */
const runBsi = async (more = {}, report = null) => {
    // A run reads the app as it was saved: whatever an earlier one left unsaved is gone by now.
    tenant.inMemory = structuredClone(tenant.saved);
    engineSessions = 0;

    try {
        const options = {
            imagedir,
            tenanturl: 'tenant.example.com',
            apikey: 'key',
            loglevel: 'info',
            captureOverviewAfter: 'false',
            excludeSheetNumber: [],
            excludeSheetTitle: [],
            excludeSheetStatus: [],
            blurSheetNumber: [],
            blurSheetTitle: [],
            blurSheetStatus: [],
            ...more,
        };
        await processCloudApp(APP_ID, new FakeQlikSaas(), options, report);
        return null;
    } catch (err) {
        return err;
    }
};

/**
 * An app BSI has run on before: three sheets, each showing its own picture.
 *
 * @returns {void}
 */
const appWithThumbnails = () =>
    setUpTenant(
        [
            sheet('sales', 'thumbnail-1.png'),
            sheet('stock', 'thumbnail-2.png'),
            sheet('staff', 'thumbnail-3.png'),
        ],
        {
            'thumbnail-1.png': 'old sales',
            'thumbnail-1-blurred.png': 'old sales, blurred',
            'thumbnail-2.png': 'old stock',
            'thumbnail-2-blurred.png': 'old stock, blurred',
            'thumbnail-3.png': 'old staff',
            'thumbnail-3-blurred.png': 'old staff, blurred',
        }
    );

const ALL_OLD = { sales: 'old sales', stock: 'old stock', staff: 'old staff' };
const ALL_NEW = { sales: 'new sales', stock: 'new stock', staff: 'new staff' };

/**
 * The pictures in the app that were there before any run of the current test.
 *
 * @returns {string[]} What they show.
 */
const oldPictures = () => [...tenant.files.values()].filter((shows) => shows.startsWith('old'));

beforeAll(() => {
    imagedir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-1217-'));
});

afterAll(() => {
    fs.rmSync(imagedir, { recursive: true, force: true });
});

beforeEach(() => {
    jest.clearAllMocks();
    trouble = {};
    deletedWhileShown = [];
    uploaded = [];
    appWithThumbnails();
});

afterEach(() => {
    resetInterruptState();
    expect(deletedWhileShown).toEqual([]);
});

describe('a run that works', () => {
    test('gives every sheet its new thumbnail', async () => {
        expect(await runBsi()).toBeNull();

        expect(whatSheetsShow()).toEqual(ALL_NEW);
        expect(mockLogger.warn).not.toHaveBeenCalled();
        expect(mockLogger.error).not.toHaveBeenCalled();
    });

    test('works on an app that has no thumbnails yet, under the plain file names', async () => {
        setUpTenant([sheet('sales'), sheet('stock')], {});

        expect(await runBsi()).toBeNull();

        expect(whatSheetsShow()).toEqual({ sales: 'new sales', stock: 'new stock' });
        expect([...tenant.files.keys()].sort()).toEqual(['thumbnail-1.png', 'thumbnail-2.png']);
    });

    test('repairs sheets whose images are gone, which older versions could leave behind', async () => {
        tenant.files.clear();
        expect(whatSheetsShow()).toEqual({ sales: 'BROKEN', stock: 'BROKEN', staff: 'BROKEN' });

        expect(await runBsi()).toBeNull();

        expect(whatSheetsShow()).toEqual(ALL_NEW);
    });

    test('counts the image files on disk, whatever names the images got in the app', async () => {
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
        });

        expect(await runBsi({}, report)).toBeNull();

        expect(tenant.files.has('thumbnail-1-2.png')).toBe(true);
        expect(report.apps[0]).toMatchObject({ sheetsUpdated: 3, imagesKeptFiles: 6 });
    });

    test('points a blurred sheet at its blurred image', async () => {
        expect(await runBsi({ blurSheetNumber: ['2'] })).toBeNull();

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'new stock, blurred' });
    });
});

describe('a run that fails before the new thumbnails are in place', () => {
    test.each([
        ['the app metadata cannot be read', { metadata: true }],
        ['no engine session can be opened', { engineSession: 1 }],
        ['the browser does not start', { browser: true }],
        ['the sign-in is refused', { signIn: true }],
        ['the media library cannot be listed', { listing: true }],
        ['an image cannot be uploaded', { uploadOf: 'thumbnail-3' }],
        ['the app cannot be opened for the update', { engineSession: 3 }],
        ['the app cannot be saved', { saving: true }],
    ])('leaves every sheet as it was when %s', async (_what, thisTrouble) => {
        trouble = thisTrouble;

        expect(await runBsi()).toBeInstanceOf(Error);

        expect(whatSheetsShow()).toEqual(ALL_OLD);
    });
});

describe('a run that is stopped', () => {
    test.each([
        ['at the first sheet', { stopAtCaptureOf: 'sales' }],
        ['after the first sheet', { stopAtCaptureOf: 'stock' }],
        ['while old images are deleted', { stopAtDeleteOf: 'thumbnail-1-blurred.png' }],
        ['while the new images are uploaded', { stopAtUploadOf: 'thumbnail-2-2.png' }],
    ])('%s leaves every sheet as it was, and has not failed', async (_when, thisTrouble) => {
        trouble = thisTrouble;

        const err = await runBsi();

        expect(whatSheetsShow()).toEqual(ALL_OLD);
        expect(isAbortArtifact(err)).toBe(true);
        expect(mockLogger.error).not.toHaveBeenCalled();
    });

    test('while the sheets are updated leaves each with a picture of its own', async () => {
        trouble = { stopAfterUpdateOf: 'sales' };

        expect(isAbortArtifact(await runBsi())).toBe(true);

        expect(whatSheetsShow()).toEqual({ ...ALL_OLD, sales: 'new sales' });
    });
});

describe('a run in which only some sheets get a new thumbnail', () => {
    test('a sheet that could not be captured keeps the thumbnail it had', async () => {
        trouble = { captureOf: 'stock' };

        expect(await runBsi()).toBeInstanceOf(Error);

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'old stock' });
    });

    test('an excluded sheet keeps the thumbnail it had, run after run', async () => {
        for (let run = 1; run <= 3; run += 1) {
            expect(await runBsi({ excludeSheetNumber: ['2'] })).toBeNull();
        }

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'old stock' });
    });

    test('a sheet that may not be changed keeps the thumbnail it had, run after run', async () => {
        tenant.saved[1].locked = true;

        for (let run = 1; run <= 3; run += 1) {
            expect(await runBsi()).toBeInstanceOf(Error);
        }

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'old stock' });
    });

    test("a sheet that has moved since the last run does not show another sheet's picture", async () => {
        // A sheet was added first in the app, so every other sheet now has a new number. The
        // image of the excluded one is named after the number it used to have.
        tenant.saved.unshift(sheet('intro'));

        expect(await runBsi({ excludeSheetNumber: ['3'] })).toBeNull();

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, intro: 'new intro', stock: 'old stock' });
    });

    test('an excluded copy of a sheet keeps its picture when the sheet gets a new one', async () => {
        // Duplicating a sheet copies the address of its thumbnail, so both show the same image.
        tenant.saved.push(sheet('sales (1)', 'thumbnail-1.png'));

        for (let run = 1; run <= 3; run += 1) {
            expect(await runBsi({ excludeSheetNumber: ['4'] })).toBeNull();
        }

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, 'sales (1)': 'old sales' });
    });

    test('an app in which every sheet is excluded is left alone', async () => {
        const filesBefore = new Map(tenant.files);

        expect(await runBsi({ excludeSheetNumber: ['1', '2', '3'] })).toBeNull();

        expect(whatSheetsShow()).toEqual(ALL_OLD);
        expect(tenant.files).toEqual(filesBefore);
    });
});

describe('images that no sheet shows', () => {
    test('a replaced image is deleted by the next run', async () => {
        await runBsi();
        expect(oldPictures()).toEqual(['old sales', 'old stock', 'old staff']);

        await runBsi();
        expect(oldPictures()).toEqual([]);
    });

    test('images of a sheet that no longer exists are deleted', async () => {
        const leftBehind = ['thumbnail-4.png', 'thumbnail-4-blurred.png', 'thumbnail-12-2.png'];
        for (const name of leftBehind) tenant.files.set(name, 'a sheet nobody has any more');

        await runBsi();

        expect(leftBehind.filter((name) => tenant.files.has(name))).toEqual([]);
    });

    test.each([
        ['every run works', [6, 6, 6, 6], {}, {}],
        // In the first run the sheet shows a readable image, which goes at once.
        ['a sheet is always blurred', [5, 6, 6, 6], {}, { blurSheetNumber: ['2'] }],
        // Its old image and the blurred one beside it, which nobody shows, both stay.
        ['a sheet is always excluded', [6, 6, 6, 6], {}, { excludeSheetNumber: ['2'] }],
        ['a sheet can never be captured', [6, 6, 6, 6], { captureOf: 'stock' }, {}],
        ['an image can never be uploaded', [5, 5, 5, 5], { uploadOf: 'thumbnail-3' }, {}],
        ['the app can never be saved', [6, 6, 6, 6], { saving: true }, {}],
    ])('do not pile up when %s', async (_what, images, always, more) => {
        trouble = always;
        const counts = [];
        for (let run = 1; run <= images.length; run += 1) {
            await runBsi(more);
            counts.push(tenant.files.size);
        }

        // Two for each of the three sheets: the new one, and the one the sheet showed before the
        // run.
        expect(counts).toEqual(images);
    });

    test('do not pile up when no sheet may be changed', async () => {
        for (const item of tenant.saved) item.locked = true;

        for (let run = 1; run <= 6; run += 1) await runBsi();

        expect(whatSheetsShow()).toEqual(ALL_OLD);
        expect(tenant.files.size).toBe(6);
    });

    test.each([
        ['the old images cannot be deleted', { deleting: true }],
        ['it cannot be read which images the sheets show', { engineSession: 2 }],
    ])('stay, with a warning and no failure, when %s', async (_what, thisTrouble) => {
        trouble = thisTrouble;

        expect(await runBsi()).toBeNull();

        expect(whatSheetsShow()).toEqual(ALL_NEW);
        expect(mockLogger.warn).toHaveBeenCalledTimes(1);
        expect(mockLogger.error).not.toHaveBeenCalled();
        expect(oldPictures()).toHaveLength(6);

        // And the next run catches up.
        trouble = {};
        await runBsi();

        expect(oldPictures()).toEqual([]);
        expect(tenant.files.size).toBe(6);
    });

    test('stay when BSI did not make them', async () => {
        const others = ['logo.png', 'thumbnail-one.png', 'thumbnail-1-draft.png'];
        for (const name of others) tenant.files.set(name, "somebody's own");

        await runBsi();
        await runBsi();

        expect(others.filter((name) => tenant.files.has(name))).toEqual(others);
    });
});

/**
 * BSI is not shown every use of an image: other people's private copies of a sheet are not in the
 * sheet list, and it does not look at the app's cover or at the objects on the sheets.
 */
describe('an image that is used where BSI does not see it', () => {
    test('has a picture of its sheet after every run', async () => {
        await runBsi();
        const usedElsewhere = tenant.saved.map(({ url }) => url);
        await runBsi();

        for (let run = 1; run <= 4; run += 1) {
            await runBsi();
            expect(usedElsewhere.map(pictureAt)).toEqual(Object.values(ALL_NEW));
        }
    });

    test('stays when its sheet is not captured, as no newer picture will replace it', async () => {
        tenant.files.set('thumbnail-2-2.png', 'older stock');

        await runBsi({ excludeSheetNumber: ['2'] });

        expect(pictureAt(imageUrl('thumbnail-2-2.png'))).toBe('older stock');
    });
});

/**
 * Everybody who can open an app can open the images in its media library, also those that no sheet
 * shows. So a sheet that is to be blurred must not leave a readable picture there.
 */
describe('a sheet that is blurred', () => {
    const BLUR_STOCK = { blurSheetNumber: ['2'] };

    /**
     * The pictures of the stock sheet in the app on which its contents can be read.
     *
     * @returns {string[]} The names of the images.
     */
    const readableStock = () =>
        [...tenant.files]
            .filter(([, shows]) => /^(old|new) stock$/.test(shows))
            .map(([name]) => name);

    /**
     * What the run warned about, in one string.
     *
     * @returns {string} The warnings.
     */
    const warnings = () => mockLogger.warn.mock.calls.map(([line]) => line).join('\n');

    afterEach(() => {
        expect(uploaded).not.toContain('new stock');
    });

    test('has no readable picture in the app, from the first run on', async () => {
        for (let run = 1; run <= 3; run += 1) {
            expect(await runBsi(BLUR_STOCK)).toBeNull();

            expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'new stock, blurred' });
            expect(readableStock()).toEqual([]);
        }

        expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    test('loses the readable picture that older versions put beside the blurred one', async () => {
        tenant.saved[1].url = imageUrl('thumbnail-2-blurred.png');

        expect(await runBsi(BLUR_STOCK)).toBeNull();

        expect(whatSheetsShow().stock).toBe('new stock, blurred');
        expect(readableStock()).toEqual([]);
    });

    test.each([
        ['a readable picture', 'thumbnail-2.png'],
        ['a blurred one from an older version', 'thumbnail-2-blurred.png'],
    ])(
        'loses the readable picture under its old number too, when it moved and showed %s',
        async (_what, image) => {
            // Sheet number 2 is another sheet now, and that one is not captured.
            tenant.saved[1].url = imageUrl(image);
            tenant.saved.splice(1, 0, sheet('intro'));

            expect(await runBsi({ blurSheetNumber: ['3'], excludeSheetNumber: ['2'] })).toBeNull();

            expect(whatSheetsShow().stock).toBe('new stock, blurred');
            expect(readableStock()).toEqual([]);
        }
    );

    test('keeps the readable picture for a copy of the sheet that still shows it', async () => {
        tenant.saved.push(sheet('stock (1)', 'thumbnail-2.png'));

        expect(await runBsi({ ...BLUR_STOCK, excludeSheetNumber: ['4'] })).toBeNull();

        expect(whatSheetsShow()).toMatchObject({
            stock: 'new stock, blurred',
            'stock (1)': 'old stock',
        });
    });

    test('loses it also when another sheet could not be updated', async () => {
        tenant.saved[0].locked = true;

        expect(await runBsi(BLUR_STOCK)).toBeInstanceOf(Error);

        expect(whatSheetsShow()).toEqual({
            ...ALL_NEW,
            sales: 'old sales',
            stock: 'new stock, blurred',
        });
        expect(readableStock()).toEqual([]);
    });

    test.each([
        ['it may not be changed itself', { locked: true }, {}],
        ['the app cannot be saved', {}, { saving: true }],
    ])('keeps the thumbnail it had when %s', async (_what, onTheSheet, thisTrouble) => {
        Object.assign(tenant.saved[1], onTheSheet);
        trouble = thisTrouble;

        expect(await runBsi(BLUR_STOCK)).toBeInstanceOf(Error);

        expect(whatSheetsShow().stock).toBe('old stock');
    });

    test.each([
        ['it cannot be deleted', { deleting: true }, /503 for the delete/],
        ['it cannot be read which images are in use', { engineSession: 4 }, /No engine session/],
        ['the run is stopped', { stopAfterUpdateOf: 'stock' }, /stopped too early/],
    ])('says which readable picture is still there when %s', async (_what, thisTrouble, reason) => {
        trouble = thisTrouble;

        await runBsi(BLUR_STOCK);

        expect(whatSheetsShow().stock).toBe('new stock, blurred');
        expect(readableStock()).toEqual(['thumbnail-2.png']);
        expect(warnings()).toMatch(/blurred sheets can be read: thumbnail-2\.png\./);
        expect(warnings()).toMatch(reason);

        // And the next run catches up.
        trouble = {};
        resetInterruptState();
        expect(await runBsi(BLUR_STOCK)).toBeNull();

        expect(readableStock()).toEqual([]);
    });

    test('does not call the readable picture of an older version harmless when it stays', async () => {
        tenant.saved[1].url = imageUrl('thumbnail-2-blurred.png');
        trouble = { deleting: true };

        expect(await runBsi(BLUR_STOCK)).toBeNull();

        expect(warnings()).toMatch(/blurred sheets can be read: thumbnail-2\.png\./);
        expect(warnings()).not.toMatch(/no harm/);
    });
});
