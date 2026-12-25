import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import path from 'path';

import { CloudError } from '../../util/errors.js';

const statSync = jest.fn();
// Bytes derived from the path, so an upload that reads the wrong file is detectable.
// A constant buffer here would let the blurred upload silently ship the unblurred image.
const readFileSync = jest.fn((filePath) => Buffer.from(`bytes-of:${path.basename(filePath)}`));

jest.unstable_mockModule('fs', () => ({
    default: { statSync, readFileSync },
    statSync,
    readFileSync,
}));

const Put = jest.fn().mockResolvedValue({ statusCode: 201 });
const QlikSaas = jest.fn(function QlikSaasMock() {
    this.Put = Put;
});

jest.unstable_mockModule('../cloud-repo.js', () => ({ default: QlikSaas }));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        silly: jest.fn(),
    },
    setLoggingLevel: jest.fn(),
}));

const { logger } = await import('../../../globals.js');
const { qscloudUploadToApp } = await import('../cloud-upload.js');
const { markInterrupted, resetInterruptState } = await import('../../util/interrupt.js');
const { isAbortArtifact } = await import('../../util/abort-artifact.js');

const APP_ID = 'test-app-id';

const BASE_OPTIONS = {
    loglevel: 'info',
    tenanturl: 'tenant.eu.qlikcloud.com',
    apikey: 'api-key',
    imagedir: './img',
};

const ICON_FOLDER = path.resolve(`./img/cloud/${APP_ID}`);

/**
 * Marks the given short file names as regular files and everything else as a directory.
 *
 * @param {string[]} fileNames - Short file names that should report `isFile() === true`.
 *
 * @returns {void}
 */
const withFiles = (fileNames) => {
    statSync.mockImplementation((fullPath) => {
        const isFile = fileNames.includes(path.basename(fullPath));
        return { isFile: () => isFile, isDirectory: () => !isFile };
    });
};

/**
 * Extracts the media paths that were PUT to the tenant.
 *
 * @returns {string[]} One path per upload call, in call order.
 */
const uploadedPaths = () => Put.mock.calls.map((call) => call[0].path);

beforeEach(() => {
    jest.clearAllMocks();
    readFileSync.mockImplementation((filePath) =>
        Buffer.from(`bytes-of:${path.basename(filePath)}`)
    );
    Put.mockResolvedValue({ statusCode: 201 });
});

describe('qscloudUploadToApp', () => {
    test('uploads a thumbnail to the app media library', async () => {
        withFiles(['thumbnail-1.png']);

        await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS);

        expect(uploadedPaths()).toEqual([
            'apps/test-app-id/media/files/thumbnails/thumbnail-1.png',
        ]);
    });

    test('sends the file bytes as an octet stream', async () => {
        withFiles(['thumbnail-1.png']);

        await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS);

        expect(Put.mock.calls[0][0]).toMatchObject({
            data: Buffer.from('bytes-of:thumbnail-1.png'),
            contentType: 'application/octet-stream',
        });
    });

    test('reads each file from the app-specific image folder', async () => {
        withFiles(['thumbnail-1.png']);

        await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS);

        expect(readFileSync).toHaveBeenCalledWith(path.join(ICON_FOLDER, 'thumbnail-1.png'));
    });

    test('builds the SaaS client from the tenant URL and API key', async () => {
        withFiles(['thumbnail-1.png']);

        await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS);

        expect(QlikSaas).toHaveBeenCalledWith({
            url: 'tenant.eu.qlikcloud.com',
            token: 'api-key',
        });
    });

    describe('which of the two images', () => {
        /** One sheet's images, as the capture step describes them. */
        const SHEET_1 = {
            sheetPos: 1,
            fileNameShort: 'thumbnail-1.png',
            fileNameShortBlurred: 'thumbnail-1-blurred.png',
        };

        beforeEach(() => {
            withFiles(['thumbnail-1.png', 'thumbnail-1-blurred.png']);
        });

        test('a blurred sheet: the blurred image and nothing else', async () => {
            await qscloudUploadToApp([{ ...SHEET_1, blurSheet: true }], APP_ID, BASE_OPTIONS);

            expect(uploadedPaths()).toEqual([
                'apps/test-app-id/media/files/thumbnails/thumbnail-1-blurred.png',
            ]);
            // Without this the blurred slot can be filled with the unredacted screenshot
            // and every --blur-sheet-* flag is silently defeated.
            expect(String(Put.mock.calls[0][0].data)).toBe('bytes-of:thumbnail-1-blurred.png');
        });

        test('any other sheet: the regular image and nothing else', async () => {
            await qscloudUploadToApp([{ ...SHEET_1, blurSheet: false }], APP_ID, BASE_OPTIONS);

            expect(uploadedPaths()).toEqual([
                'apps/test-app-id/media/files/thumbnails/thumbnail-1.png',
            ]);
            expect(String(Put.mock.calls[0][0].data)).toBe('bytes-of:thumbnail-1.png');
        });

        test('a blurred sheet without a blurred image fails, and nothing is uploaded', async () => {
            await expect(
                qscloudUploadToApp(
                    [{ sheetPos: 1, fileNameShort: 'thumbnail-1.png', blurSheet: true }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow('Failed to upload 1 of 1 thumbnail image(s)');

            expect(Put).not.toHaveBeenCalled();
        });
    });

    describe('names in the app', () => {
        /** One blurred sheet's images, as the capture step describes them. */
        const SHEET_3 = {
            sheetPos: 3,
            blurSheet: true,
            fileNameShort: 'thumbnail-3.png',
            fileNameShortBlurred: 'thumbnail-3-blurred.png',
        };
        const SHEET_4 = {
            sheetPos: 4,
            blurSheet: false,
            fileNameShort: 'thumbnail-4.png',
            fileNameShortBlurred: 'thumbnail-4-blurred.png',
        };

        beforeEach(() => {
            withFiles([
                'thumbnail-3.png',
                'thumbnail-3-blurred.png',
                'thumbnail-4.png',
                'thumbnail-4-blurred.png',
            ]);
        });

        test('are the file names when those are free', async () => {
            const uploaded = await qscloudUploadToApp(
                [SHEET_3, SHEET_4],
                APP_ID,
                BASE_OPTIONS,
                new Set()
            );

            expect(uploaded).toEqual([
                { ...SHEET_3, nameInApp: 'thumbnail-3-blurred.png' },
                { ...SHEET_4, nameInApp: 'thumbnail-4.png' },
            ]);
        });

        test('get a number added when they are not, and are returned for the sheets', async () => {
            const uploaded = await qscloudUploadToApp(
                [SHEET_3, SHEET_4],
                APP_ID,
                BASE_OPTIONS,
                new Set(['thumbnail-3-blurred.png', 'thumbnail-4.png', 'thumbnail-4-2.png'])
            );

            expect(uploaded).toEqual([
                { ...SHEET_3, nameInApp: 'thumbnail-3-blurred-2.png' },
                { ...SHEET_4, nameInApp: 'thumbnail-4-3.png' },
            ]);
            expect(uploadedPaths()).toEqual([
                'apps/test-app-id/media/files/thumbnails/thumbnail-3-blurred-2.png',
                'apps/test-app-id/media/files/thumbnails/thumbnail-4-3.png',
            ]);
            // Still the pictures from the files on disk, which have kept their names.
            expect(Put.mock.calls.map((call) => String(call[0].data))).toEqual([
                'bytes-of:thumbnail-3-blurred.png',
                'bytes-of:thumbnail-4.png',
            ]);
        });
    });

    describe('when the run is interrupted', () => {
        const TWO_SHEETS = [
            { fileNameShort: 'thumbnail-1.png' },
            { fileNameShort: 'thumbnail-2.png' },
        ];

        beforeEach(() => {
            withFiles(['thumbnail-1.png', 'thumbnail-2.png']);
        });

        afterEach(() => {
            resetInterruptState();
        });

        test('stops before the next sheet, and rejects so that no sheet is changed', async () => {
            Put.mockImplementationOnce(async () => {
                markInterrupted('SIGINT');
                return { statusCode: 201 };
            });

            const err = await qscloudUploadToApp(TWO_SHEETS, APP_ID, BASE_OPTIONS).catch((e) => e);

            expect(Put).toHaveBeenCalledTimes(1);
            expect(err).toBeInstanceOf(CloudError);
            expect(isAbortArtifact(err)).toBe(true);
        });

        test('an upload the interrupt cut short is not a failed one', async () => {
            Put.mockImplementationOnce(async () => {
                markInterrupted('SIGINT');
                throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
            });

            const err = await qscloudUploadToApp(TWO_SHEETS, APP_ID, BASE_OPTIONS).catch((e) => e);

            expect(isAbortArtifact(err)).toBe(true);
            expect(logger.error).not.toHaveBeenCalled();
        });

        test('an upload that had failed before it is still reported as that', async () => {
            Put.mockImplementationOnce(async () => {
                markInterrupted('SIGINT');
                throw new Error('413 Payload Too Large');
            });

            const err = await qscloudUploadToApp(TWO_SHEETS, APP_ID, BASE_OPTIONS).catch((e) => e);

            expect(err.message).toContain('Failed to upload 1 of 1 thumbnail image(s)');
            expect(isAbortArtifact(err)).toBe(false);
        });
    });

    describe('files that must not be uploaded', () => {
        test('skips a png whose name is not a thumbnail', async () => {
            withFiles(['overview-1.png']);

            await qscloudUploadToApp([{ fileNameShort: 'overview-1.png' }], APP_ID, BASE_OPTIONS);

            expect(Put).not.toHaveBeenCalled();
        });

        test('skips a thumbnail that is not a png', async () => {
            withFiles(['thumbnail-1.jpg']);

            await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.jpg' }], APP_ID, BASE_OPTIONS);

            expect(Put).not.toHaveBeenCalled();
        });

        test('skips directories', async () => {
            withFiles([]);

            await qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS);

            expect(Put).not.toHaveBeenCalled();
        });
    });

    describe('error handling', () => {
        // A resolved promise from this function is the caller's signal that every image is
        // in place, and the caller then points the app's sheets at those images. Anything
        // that did not upload has to surface as a rejection, or sheets that had working
        // icons end up showing broken ones while the run reports success.

        test('a failed upload does not stop the remaining files', async () => {
            withFiles(['thumbnail-1.png', 'thumbnail-2.png']);
            Put.mockRejectedValueOnce(new Error('413 Payload Too Large'));

            await expect(
                qscloudUploadToApp(
                    [{ fileNameShort: 'thumbnail-1.png' }, { fileNameShort: 'thumbnail-2.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow(CloudError);

            expect(Put).toHaveBeenCalledTimes(2);
        });

        test('rejects when a single file failed to upload', async () => {
            withFiles(['thumbnail-1.png', 'thumbnail-2.png']);
            Put.mockRejectedValueOnce(new Error('413 Payload Too Large'));

            await expect(
                qscloudUploadToApp(
                    [{ fileNameShort: 'thumbnail-1.png' }, { fileNameShort: 'thumbnail-2.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow('Failed to upload 1 of 2 thumbnail image(s)');
        });

        test('logs a failed upload rather than swallowing it silently', async () => {
            withFiles(['thumbnail-1.png']);
            Put.mockRejectedValue(new Error('413 Payload Too Large'));

            await expect(
                qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(CloudError);

            expect(logger.error).toHaveBeenCalled();
        });

        test('rejects when a file cannot be stat-ed', async () => {
            statSync.mockImplementation(() => {
                throw new Error('ENOENT: no such file or directory');
            });

            await expect(
                qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(CloudError);

            expect(logger.error).toHaveBeenCalled();
        });

        test('names the app whose upload failed', async () => {
            withFiles(['thumbnail-1.png']);
            Put.mockRejectedValue(new Error('413 Payload Too Large'));

            await expect(
                qscloudUploadToApp([{ fileNameShort: 'thumbnail-1.png' }], APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(APP_ID);
        });

        test('rejects when the file list is not iterable', async () => {
            await expect(qscloudUploadToApp(undefined, APP_ID, BASE_OPTIONS)).rejects.toThrow(
                CloudError
            );

            expect(logger.error).toHaveBeenCalled();
        });

        test('keeps the underlying failure as the cause when setup itself fails', async () => {
            // Only the setup path wraps a single underlying error. A per-file failure is
            // reported as a count, so there is no one cause to attach.
            await expect(qscloudUploadToApp(undefined, APP_ID, BASE_OPTIONS)).rejects.toMatchObject(
                {
                    cause: expect.any(TypeError),
                }
            );
        });
    });

    test('accepts an empty file list without contacting the tenant', async () => {
        await qscloudUploadToApp([], APP_ID, BASE_OPTIONS);

        expect(Put).not.toHaveBeenCalled();
    });
});
