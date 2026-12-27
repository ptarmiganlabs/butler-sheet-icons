/**
 * A sheet that is to be blurred must not have a readable picture in the content library.
 *
 * A content library has security rules of its own, so the pictures in it can be open to people who
 * may not open the app. That makes this a statement about a whole content library after a whole run,
 * and nothing here asserts which function was called. A small stand-in for the server keeps the two
 * things that count - the files in the content library, and the address each sheet's thumbnail points
 * at - and the real capture loop, upload and update run against it. Only what sits outside them is
 * faked: the browser, the engine connection and the QRS client.
 *
 * It also watches every upload: whatever a test is about, it fails if a readable picture was uploaded
 * for a sheet that was to be blurred, even if it was replaced later in the run.
 *
 * The Qlik Cloud twin is at the end of `cloud_thumbnails_survive_failures.test.js`.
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
const LIBRARY = 'BSI thumbnails';

/** The server under test, replaced before every test: `sheets`, and `files` by library and name. */
let server;

/** What goes wrong in the current test. Nothing does unless a test says so. */
let trouble;

/** What the uploaded images show, over all runs of the current test. */
let uploaded;

/**
 * The address a sheet's thumbnail has when it uses an image in a content library.
 *
 * @param {string} name - Image file name.
 * @param {string} [library] - The content library.
 *
 * @returns {string} The address, as BSI writes it.
 */
const imageUrl = (name, library = LIBRARY) => `/content/${library}/${name}`;

/**
 * Builds a sheet for the server.
 *
 * @param {string} id - Engine object id; also the title, and what the sheet's pictures say.
 * @param {string} [url] - Address of its thumbnail. Leave out for no thumbnail.
 *
 * @returns {object} The sheet.
 */
const sheet = (id, url = '') => ({ id, url });

/**
 * What each sheet shows: the picture behind its thumbnail address, or `BROKEN` when there is none.
 *
 * @returns {Record<string, string>} What is shown, by sheet id.
 */
const whatSheetsShow = () =>
    Object.fromEntries(
        server.sheets.map(({ id, url }) => [
            id,
            url ? (server.files.get(url) ?? 'BROKEN') : 'no thumbnail',
        ])
    );

/** The QRS client, over {@link server}. */
class FakeQrsClient {
    /**
     * Answers the lookups a run makes before it captures.
     *
     * @param {string} encodedPath - Path below `/qrs/`.
     *
     * @returns {Promise<object>} The answer.
     */
    async Get(encodedPath) {
        const apiPath = decodeURIComponent(encodedPath);
        if (apiPath.startsWith('app?')) {
            return { statusCode: 200, body: [{ id: APP_ID, name: 'App one', published: true }] };
        }
        const objects = server.sheets.map(({ id }) => ({ id: `repo-${id}`, engineObjectId: id }));
        return {
            statusCode: 200,
            body: apiPath.includes('tags.name eq')
                ? objects.filter(({ engineObjectId }) =>
                      apiPath.includes(`'${server.tags[engineObjectId]}'`)
                  )
                : objects,
        };
    }

    /**
     * Stores an image, over the one that has the name already.
     *
     * @param {string} apiPath - Path below `/qrs/`.
     * @param {Buffer} data - The image.
     *
     * @returns {Promise<object>} The answer.
     */
    async Post(apiPath, data) {
        const [, library, query] = /^\/contentlibrary\/([^/]+)\/uploadfile\?(.+)$/.exec(apiPath);
        const name = new URLSearchParams(query).get('externalpath');
        if (trouble.uploadOf === name) throw new Error(`403 for ${name}`);
        uploaded.push(data.toString());
        server.files.set(imageUrl(name, decodeURIComponent(library)), data.toString());
        return { statusCode: 201 };
    }
}

/** The engine's handle on the app. */
const appHandle = {
    createSessionObject: async () => ({
        getLayout: async () => ({
            qAppObjectList: {
                qItems: server.sheets.map(({ id }, index) => ({
                    qInfo: { qId: id },
                    qMeta: { title: id, description: '', approved: false, published: false },
                    qData: { rank: index },
                })),
            },
        }),
    }),
    getObject: async (id) => {
        const current = server.sheets.find((item) => item.id === id);
        return {
            getProperties: async () => ({
                qInfo: { qId: id, qType: 'sheet' },
                thumbnail: { qStaticContentUrlDef: { qUrl: current.url } },
            }),
            setProperties: async (changed) => {
                current.url = changed.thumbnail.qStaticContentUrlDef.qUrl;
                return {};
            },
        };
    },
    doSave: async () => {},
};

jest.unstable_mockModule('enigma.js', () => ({
    default: {
        create: async () => ({
            on: () => {},
            open: async () => ({
                engineVersion: async () => ({ qComponentVersion: '12.0.0' }),
                openDoc: async () => appHandle,
            }),
            close: async () => true,
        }),
    },
}));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        silly: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
    sleep: async () => {},
    getLoggingLevel: () => 'info',
    setLoggingLevel: () => {},
    sendConsoleLogToStderr: () => {},
    isSea: false,
    bsiExecutablePath: os.tmpdir(),
}));

jest.unstable_mockModule('../qrs-client.js', () => ({ QrsClient: FakeQrsClient }));
jest.unstable_mockModule('../qseow-qrs.js', () => ({ setupQseowQrsConnection: () => ({}) }));
jest.unstable_mockModule('../qseow-enigma.js', () => ({ setupEnigmaConnection: () => ({}) }));

jest.unstable_mockModule('../../browser/browser-launch.js', () => ({
    launchBrowserForApp: async () => ({}),
    closeBrowserQuietly: async () => {},
}));

jest.unstable_mockModule('../qseow-logout.js', () => ({
    buildQseowLogoutOptions: () => ({}),
    qseowLogoutQuietly: async () => {},
}));

jest.unstable_mockModule('../qseow-app-session.js', () => ({
    ambientAuthHostFor: () => null,
    openQseowAppOverviewPage: async () => ({
        page: { screenshot: async () => {} },
        appUrl: 'https://x',
        hubUrl: 'https://x/hub',
        loginSkipped: false,
    }),
    captureQseowOverviewAfter: async () => {},
    readQseowSessionUser: async () => null,
}));

jest.unstable_mockModule('../../util/sense-error-dialog.js', () => ({
    assertNoSenseErrorDialog: async () => {},
}));

// Writes the files a real capture leaves behind, each saying which sheet it shows.
jest.unstable_mockModule('../sheet-screenshot.js', () => ({
    captureSheetImage: async (page, appUrl, imgDir, appId, item, n) => {
        const fileNameShort = `thumbnail-${appId}-${n}.png`;
        const fileName = path.join(imgDir, 'qseow', appId, fileNameShort);
        fs.writeFileSync(fileName, `new ${item.qInfo.qId}`);
        return { fileName, fileNameShort };
    },
    blurSheetImage: async (fileName, imgDir, appId, n) => {
        const fileNameShortBlurred = `thumbnail-${appId}-${n}-blurred.png`;
        fs.writeFileSync(
            path.join(imgDir, 'qseow', appId, fileNameShortBlurred),
            `${fs.readFileSync(fileName)}, blurred`
        );
        return { fileNameShortBlurred };
    },
}));

const { qseowProcessApp } = await import('../qseow-process-app.js');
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
    const options = {
        senseVersion: '2025-Nov',
        imagedir,
        host: 'sense.example.com',
        contentlibrary: LIBRARY,
        logonuserdir: 'ACME',
        logonuserid: 'bsi',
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

    return qseowProcessApp(APP_ID, options, report).then(
        () => null,
        (err) => err
    );
};

/**
 * Whether any picture in any content library lets a sheet be read.
 *
 * @param {string} id - The sheet's id.
 *
 * @returns {string[]} The addresses of the pictures that do.
 */
const readablePicturesOf = (id) =>
    [...server.files]
        .filter(([, shows]) => shows === `old ${id}` || shows === `new ${id}`)
        .map(([url]) => url);

beforeAll(() => {
    imagedir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-blurred-sheets-'));
});

afterAll(() => {
    fs.rmSync(imagedir, { recursive: true, force: true });
});

beforeEach(() => {
    trouble = {};
    uploaded = [];

    // An app that an older version has run on: it uploaded two pictures for every sheet.
    const names = ['sales', 'stock', 'staff'];
    server = {
        tags: {},
        sheets: names.map((id, index) =>
            sheet(id, imageUrl(`thumbnail-${APP_ID}-${index + 1}.png`))
        ),
        files: new Map(
            names.flatMap((id, index) => [
                [imageUrl(`thumbnail-${APP_ID}-${index + 1}.png`), `old ${id}`],
                [imageUrl(`thumbnail-${APP_ID}-${index + 1}-blurred.png`), `old ${id}, blurred`],
            ])
        ),
    };
});

const ALL_NEW = { sales: 'new sales', stock: 'new stock', staff: 'new staff' };

describe('a run without blurring', () => {
    test('gives every sheet its new picture, and uploads no other', async () => {
        expect(await runBsi()).toBeNull();

        expect(whatSheetsShow()).toEqual(ALL_NEW);
        expect(uploaded).toEqual(['new sales', 'new stock', 'new staff']);
    });

    test('still counts both files of each sheet on disk', async () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });

        expect(await runBsi({}, report)).toBeNull();

        expect(report.apps[0]).toMatchObject({ sheetsUpdated: 3, imagesKeptFiles: 6 });
    });
});

describe('a sheet that is blurred', () => {
    afterEach(() => {
        expect(uploaded).not.toContain('new stock');
    });

    test.each([
        ['number', { blurSheetNumber: ['2'] }],
        ['title', { blurSheetTitle: ['stock'] }],
        ['tag', { blurSheetTag: ['secret'] }],
    ])('has no readable picture left when it is chosen by %s', async (_how, more) => {
        server.tags = { stock: 'secret' };

        expect(await runBsi(more)).toBeNull();

        expect(whatSheetsShow()).toEqual({ ...ALL_NEW, stock: 'new stock, blurred' });
        expect(readablePicturesOf('stock')).toEqual([]);
        expect(server.sheets[1].url).toBe(imageUrl(`thumbnail-${APP_ID}-2-blurred.png`));
    });

    test('has none after later runs either', async () => {
        for (let run = 1; run <= 3; run += 1) {
            expect(await runBsi({ blurSheetNumber: ['2'] })).toBeNull();
            expect(readablePicturesOf('stock')).toEqual([]);
        }
    });

    test('a copy of it that BSI leaves alone shows the blurred picture', async () => {
        server.sheets.push(sheet('stock (1)', server.sheets[1].url));

        expect(await runBsi({ blurSheetNumber: ['2'], excludeSheetNumber: ['4'] })).toBeNull();

        expect(whatSheetsShow()['stock (1)']).toBe('new stock, blurred');
    });

    test.each([
        ['a readable picture', `thumbnail-${APP_ID}-2.png`],
        ['a blurred one from an older version', `thumbnail-${APP_ID}-2-blurred.png`],
    ])(
        'has none under its old number either, when it moved and showed %s',
        async (_what, image) => {
            // Sheet number 2 is another sheet now, and that one is not captured.
            server.sheets[1].url = imageUrl(image);
            server.sheets.splice(1, 0, sheet('intro'));

            expect(await runBsi({ blurSheetNumber: ['3'], excludeSheetNumber: ['2'] })).toBeNull();

            expect(whatSheetsShow().stock).toBe('new stock, blurred');
            expect(readablePicturesOf('stock')).toEqual([]);
        }
    );

    test('has none under a number that no sheet has any more', async () => {
        // The first sheet was removed, so stock is number 1 now and staff number 2.
        server.sheets.shift();

        expect(await runBsi({ blurSheetNumber: ['1', '2'] })).toBeNull();

        expect(readablePicturesOf('stock')).toEqual([]);
        expect(readablePicturesOf('staff')).toEqual([]);
    });

    test('moving does not cost the sheet that has its old number the new picture', async () => {
        server.sheets.unshift(sheet('intro'));

        expect(await runBsi({ blurSheetNumber: ['3'] })).toBeNull();

        expect(whatSheetsShow()).toEqual({
            ...ALL_NEW,
            intro: 'new intro',
            stock: 'new stock, blurred',
        });
        expect(readablePicturesOf('stock')).toEqual([]);
    });

    test('fails the app when the readable picture cannot be replaced', async () => {
        trouble = { uploadOf: `thumbnail-${APP_ID}-2.png` };

        const err = await runBsi({ blurSheetNumber: ['2'] });

        expect(err?.message).toContain('Failed to upload 1 of 4 thumbnail image(s)');
    });
});
