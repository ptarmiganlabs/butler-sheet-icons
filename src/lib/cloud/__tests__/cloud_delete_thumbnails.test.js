import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const enigmaCreate = jest.fn();

jest.unstable_mockModule('enigma.js', () => ({ default: { create: enigmaCreate } }));
jest.unstable_mockModule('../cloud-enigma.js', () => ({ setupEnigmaConnection: () => ({}) }));

const {
    listExistingCloudThumbnails,
    deleteUnusedCloudThumbnails,
    deleteReplacedReadableThumbnails,
} = await import('../cloud-delete-thumbnails.js');
const { markInterrupted, resetInterruptState } = await import('../../util/interrupt.js');

const mockLogger = {
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
};

const APP_ID = 'test-app-id';

beforeEach(() => {
    jest.clearAllMocks();
});

describe('listExistingCloudThumbnails', () => {
    /**
     * Builds a saas stub whose media library contains the given entries.
     *
     * @param {object} [opts] - Stub behaviour.
     * @param {Array} [opts.mediaList] - What `media/list` returns.
     * @param {Array} [opts.thumbnails] - What `media/list/thumbnails` returns.
     *
     * @returns {object} A saas-shaped object with `Get`.
     */
    const createSaas = ({ mediaList = [], thumbnails = [] } = {}) => ({
        Get: jest.fn((path) =>
            Promise.resolve(path.endsWith('/thumbnails') ? thumbnails : mediaList)
        ),
    });

    const FOLDER = { type: 'directory', name: 'thumbnails' };

    test('returns nothing, without a second call, when there is no thumbnails folder', async () => {
        const saasInstance = createSaas({ mediaList: [{ type: 'directory', name: 'other' }] });

        const result = await listExistingCloudThumbnails(APP_ID, saasInstance, mockLogger, 'TEST');

        expect(result).toEqual([]);
        expect(saasInstance.Get).toHaveBeenCalledTimes(1);
    });

    test('returns only the images, not the directories beside them', async () => {
        const saasInstance = createSaas({
            mediaList: [FOLDER],
            thumbnails: [
                { type: 'image', name: 'thumbnail-1.png' },
                { type: 'directory', name: 'nested' },
                { type: 'image', name: 'thumbnail-2.png' },
            ],
        });

        const result = await listExistingCloudThumbnails(APP_ID, saasInstance, mockLogger, 'TEST');

        expect(result.map((item) => item.name)).toEqual(['thumbnail-1.png', 'thumbnail-2.png']);
    });

    test('throws when the folder exists but its contents cannot be listed', async () => {
        const saasInstance = createSaas({ mediaList: [FOLDER] });
        saasInstance.Get.mockImplementation((path) =>
            path.endsWith('/thumbnails')
                ? Promise.reject(new Error('403 Forbidden'))
                : Promise.resolve([FOLDER])
        );

        await expect(
            listExistingCloudThumbnails(APP_ID, saasInstance, mockLogger, 'TEST')
        ).rejects.toThrow('Error getting existing thumbnails');
    });
});

/**
 * What this leaves the sheets with is covered in cloud_thumbnails_survive_failures.test.js, over
 * whole runs. Here: what it does besides, and what it says.
 */
describe('deleteUnusedCloudThumbnails', () => {
    const OPTIONS = { tenanturl: 'tenant.eu.qlikcloud.com', loglevel: 'info' };

    /** The new images of an app whose only sheet has been captured. */
    const NEW_IMAGES = [{ sheetPos: 1, fileNameShort: 'thumbnail-1.png' }];

    /**
     * Builds a saas stub for an app with the given images.
     *
     * @param {string[]} names - Names of the images in the app's thumbnails folder.
     *
     * @returns {object} A saas-shaped object with `Get` and `Delete`.
     */
    const createSaas = (names) => ({
        Get: jest.fn(async (path) =>
            path.endsWith('/thumbnails')
                ? names.map((name) => ({ type: 'image', name }))
                : [{ type: 'directory', name: 'thumbnails' }]
        ),
        Delete: jest.fn().mockResolvedValue({ statusCode: 204 }),
    });

    /**
     * Wires the engine mock to an app with one sheet, which shows the given image.
     *
     * @param {string} name - Name of the image.
     *
     * @returns {void}
     */
    const withSheetShowing = (name) => {
        const qUrl = `/api/v1/apps/${APP_ID}/media/files/thumbnails/${name}`;
        const app = {
            createSessionObject: async () => ({
                getLayout: async () => ({
                    qAppObjectList: { qItems: [{ qInfo: { qId: 'sheet-1' } }] },
                }),
            }),
            getObject: async () => ({
                getProperties: async () => ({ thumbnail: { qStaticContentUrlDef: { qUrl } } }),
            }),
        };

        enigmaCreate.mockResolvedValue({
            on: () => {},
            open: async () => ({
                engineVersion: async () => ({ qComponentVersion: '12.0.0' }),
                openDoc: async () => app,
            }),
            close: async () => true,
        });
    };

    afterEach(() => {
        resetInterruptState();
    });

    test('does not even look at an app in which no sheet was captured', async () => {
        const saas = createSaas(['thumbnail-1.png']);

        const names = await deleteUnusedCloudThumbnails([], APP_ID, saas, OPTIONS, mockLogger);

        expect(names).toEqual(new Set());
        expect(saas.Get).not.toHaveBeenCalled();
        expect(enigmaCreate).not.toHaveBeenCalled();
    });

    test('opens no engine session for an app that has no images', async () => {
        const saas = createSaas([]);

        const names = await deleteUnusedCloudThumbnails(
            NEW_IMAGES,
            APP_ID,
            saas,
            OPTIONS,
            mockLogger
        );

        expect(names).toEqual(new Set());
        expect(enigmaCreate).not.toHaveBeenCalled();
    });

    test('deletes what no sheet shows, and returns the names that are left', async () => {
        withSheetShowing('thumbnail-1-2.png');
        const saas = createSaas([
            'thumbnail-1.png',
            'thumbnail-1-2.png',
            'thumbnail-1-blurred.png',
            'logo.png',
        ]);

        const names = await deleteUnusedCloudThumbnails(
            NEW_IMAGES,
            APP_ID,
            saas,
            OPTIONS,
            mockLogger
        );

        expect(saas.Delete.mock.calls).toEqual([
            [`apps/${APP_ID}/media/files/thumbnails/thumbnail-1.png`],
            [`apps/${APP_ID}/media/files/thumbnails/thumbnail-1-blurred.png`],
        ]);
        expect(names).toEqual(new Set(['thumbnail-1-2.png', 'logo.png']));
    });

    test('throws when the images cannot be listed, since the names that are taken are unknown', async () => {
        const saas = createSaas([]);
        saas.Get.mockRejectedValue(new Error('503 Service Unavailable'));

        await expect(
            deleteUnusedCloudThumbnails(NEW_IMAGES, APP_ID, saas, OPTIONS, mockLogger)
        ).rejects.toThrow('503 Service Unavailable');
    });

    test('goes on past an image it cannot delete, and says how many there were and why', async () => {
        withSheetShowing('thumbnail-1-2.png');
        const saas = createSaas([
            'thumbnail-1.png',
            'thumbnail-1-2.png',
            'thumbnail-1-blurred.png',
        ]);
        saas.Delete.mockRejectedValueOnce(new Error('403 Forbidden'));

        const names = await deleteUnusedCloudThumbnails(
            NEW_IMAGES,
            APP_ID,
            saas,
            OPTIONS,
            mockLogger
        );

        expect(names).toEqual(new Set(['thumbnail-1.png', 'thumbnail-1-2.png']));
        expect(mockLogger.warn).toHaveBeenCalledTimes(1);
        expect(mockLogger.warn).toHaveBeenCalledWith(
            expect.stringMatching(/Could not delete 1 of 2 .* test-app-id.* 403 Forbidden/)
        );
    });

    test('deletes nothing, and says why, when it cannot see which images are in use', async () => {
        enigmaCreate.mockRejectedValue(new Error('Socket closed'));
        const saas = createSaas(['thumbnail-1.png']);

        const names = await deleteUnusedCloudThumbnails(
            NEW_IMAGES,
            APP_ID,
            saas,
            OPTIONS,
            mockLogger
        );

        expect(names).toEqual(new Set(['thumbnail-1.png']));
        expect(saas.Delete).not.toHaveBeenCalled();
        expect(mockLogger.warn).toHaveBeenCalledWith(
            expect.stringMatching(/Could not see .* test-app-id .* Socket closed/)
        );
    });

    test('stops at once when the run is interrupted, with nothing to warn about', async () => {
        withSheetShowing('thumbnail-1-2.png');
        const saas = createSaas(['thumbnail-1.png', 'thumbnail-1-blurred.png']);
        saas.Delete.mockImplementation(async () => {
            markInterrupted('SIGINT');
            throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
        });

        await deleteUnusedCloudThumbnails(NEW_IMAGES, APP_ID, saas, OPTIONS, mockLogger);

        expect(saas.Delete).toHaveBeenCalledTimes(1);
        expect(mockLogger.warn).not.toHaveBeenCalled();
    });
});

/**
 * What this does to the images is covered in cloud_thumbnails_survive_failures.test.js, over whole
 * runs. Here: when there is nothing for it to do, which is nearly always, it costs nothing.
 */
describe('deleteReplacedReadableThumbnails', () => {
    const addressOf = (name) => `/api/v1/apps/${APP_ID}/media/files/thumbnails/${name}`;

    test.each([
        ['the sheet is not blurred', false, addressOf('thumbnail-1.png')],
        ['the sheet showed a blurred image already', true, addressOf('thumbnail-1-blurred.png')],
        ['the sheet showed no image', true, ''],
        ['BSI did not make the image', true, addressOf('logo.png')],
        ['the image is not in this app', true, addressOf('thumbnail-7.png')],
    ])('asks for nothing when %s', async (_what, blurSheet, previousThumbnailUrl) => {
        const saas = { Get: jest.fn(), Delete: jest.fn() };
        // Where the sheet showed a blurred image, its readable one has gone before the upload.
        const namesInApp = previousThumbnailUrl.includes('-blurred')
            ? ['thumbnail-1-blurred.png']
            : ['thumbnail-1.png', 'logo.png'];

        await deleteReplacedReadableThumbnails(
            [{ sheetPos: 1, blurSheet, previousThumbnailUrl }],
            new Set(namesInApp),
            APP_ID,
            saas,
            {},
            mockLogger
        );

        expect(enigmaCreate).not.toHaveBeenCalled();
        expect(saas.Delete).not.toHaveBeenCalled();
        expect(mockLogger.warn).not.toHaveBeenCalled();
    });
});
