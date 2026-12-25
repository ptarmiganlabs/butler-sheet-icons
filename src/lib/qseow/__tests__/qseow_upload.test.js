import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import path from 'path';

import { QseowError } from '../../util/errors.js';

const statSync = jest.fn();
const readFileSync = jest.fn().mockReturnValue(Buffer.from('png-bytes'));

jest.unstable_mockModule('fs', () => ({
    default: { statSync, readFileSync },
    statSync,
    readFileSync,
}));

const Post = jest.fn().mockResolvedValue({ statusCode: 201 });
const qrsInteract = jest.fn(function QrsInteract() {
    this.Post = Post;
});

jest.unstable_mockModule('qrs-interact', () => ({ default: qrsInteract }));

const setupQseowQrsConnection = jest.fn().mockReturnValue({ hostname: 'sense.example.com' });

jest.unstable_mockModule('../qseow-qrs.js', () => ({ setupQseowQrsConnection }));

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
const { qseowUploadToContentLibrary } = await import('../qseow-upload.js');

const APP_ID = 'test-app-id';

const BASE_OPTIONS = {
    loglevel: 'info',
    contentlibrary: 'BSI thumbnails',
    imagedir: './img',
};

const ICON_FOLDER = path.resolve(`./img/qseow/${APP_ID}`);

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
 * Extracts the API URLs that were POSTed to QRS.
 *
 * @returns {string[]} One URL per upload call, in call order.
 */
const uploadedUrls = () => Post.mock.calls.map((call) => call[0]);

beforeEach(() => {
    jest.clearAllMocks();
    readFileSync.mockReturnValue(Buffer.from('png-bytes'));
    Post.mockResolvedValue({ statusCode: 201 });
});

describe('qseowUploadToContentLibrary', () => {
    test('uploads a thumbnail png', async () => {
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        expect(Post).toHaveBeenCalledTimes(1);
        expect(uploadedUrls()[0]).toContain('externalpath=thumbnail-1.png');
    });

    test('sends the file bytes as image/png', async () => {
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        const [, body, contentType] = Post.mock.calls[0];

        expect(body).toEqual(Buffer.from('png-bytes'));
        expect(contentType).toBe('image/png');
    });

    test('builds the QRS connection from the real options', async () => {
        // Without this, production could call setupQseowQrsConnection({}) — no host, no
        // port, no client cert — and every test here would still pass.
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        expect(setupQseowQrsConnection).toHaveBeenCalledWith(BASE_OPTIONS);
        expect(qrsInteract).toHaveBeenCalledWith({ hostname: 'sense.example.com' });
    });

    test('reads each file from the app-specific image folder', async () => {
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        expect(readFileSync).toHaveBeenCalledWith(path.join(ICON_FOLDER, 'thumbnail-1.png'));
    });

    test('url-encodes a content library name containing spaces', async () => {
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        expect(uploadedUrls()[0]).toContain('/contentlibrary/BSI%20thumbnails/uploadfile');
    });

    test('overwrites existing images rather than failing on them', async () => {
        withFiles(['thumbnail-1.png']);

        await qseowUploadToContentLibrary(
            [{ fileNameShort: 'thumbnail-1.png' }],
            APP_ID,
            BASE_OPTIONS
        );

        expect(uploadedUrls()[0]).toContain('overwrite=true');
    });

    test('uploads every thumbnail in the list', async () => {
        withFiles(['thumbnail-1.png', 'thumbnail-2.png', 'thumbnail-3.png']);

        await qseowUploadToContentLibrary(
            [
                { fileNameShort: 'thumbnail-1.png' },
                { fileNameShort: 'thumbnail-2.png' },
                { fileNameShort: 'thumbnail-3.png' },
            ],
            APP_ID,
            BASE_OPTIONS
        );

        expect(Post).toHaveBeenCalledTimes(3);
    });

    describe('which image, and under which names', () => {
        /**
         * Describes one captured sheet the way the capture step does.
         *
         * @param {number} n - The sheet's number.
         * @param {object} [more] - `blurSheet` and `previousThumbnailUrl`, when they matter.
         *
         * @returns {object} The sheet's object.
         */
        const captured = (n, more = {}) => ({
            sheetPos: n,
            blurSheet: false,
            fileNameShort: `thumbnail-${APP_ID}-${n}.png`,
            fileNameShortBlurred: `thumbnail-${APP_ID}-${n}-blurred.png`,
            previousThumbnailUrl: '',
            ...more,
        });

        /**
         * Runs the upload and tells what ended up where.
         *
         * @param {object[]} files - From {@link captured}.
         *
         * @returns {Promise<string[][]>} One pair per upload, in order: the name in the content
         *     library, and the name of the file on disk whose picture it got.
         */
        const uploadsFor = async (files) => {
            withFiles(files.flatMap((file) => [file.fileNameShort, file.fileNameShortBlurred]));
            readFileSync.mockImplementation((fullPath) => Buffer.from(path.basename(fullPath)));

            await qseowUploadToContentLibrary(files, APP_ID, BASE_OPTIONS);

            return Post.mock.calls.map(([url, picture]) => [
                new URLSearchParams(url.split('?')[1]).get('externalpath'),
                String(picture),
            ]);
        };

        const LIBRARY = `/content/${BASE_OPTIONS.contentlibrary}`;

        test('a sheet that is not blurred: its regular image and nothing else', async () => {
            expect(await uploadsFor([captured(1)])).toEqual([
                ['thumbnail-test-app-id-1.png', 'thumbnail-test-app-id-1.png'],
            ]);
        });

        test('a blurred sheet: the blurred image, first over the readable one and then under its own name', async () => {
            expect(await uploadsFor([captured(1, { blurSheet: true })])).toEqual([
                ['thumbnail-test-app-id-1.png', 'thumbnail-test-app-id-1-blurred.png'],
                ['thumbnail-test-app-id-1-blurred.png', 'thumbnail-test-app-id-1-blurred.png'],
            ]);
        });

        test.each([
            ['a readable thumbnail', 'thumbnail-test-app-id-5.png'],
            [
                'a blurred one, which has a readable one beside it',
                'thumbnail-test-app-id-5-blurred.png',
            ],
        ])(
            'a blurred sheet that had another number, and showed %s: also over that readable one',
            async (_what, name) => {
                const uploads = await uploadsFor([
                    captured(1, { blurSheet: true, previousThumbnailUrl: `${LIBRARY}/${name}` }),
                ]);

                expect(uploads).toEqual([
                    ['thumbnail-test-app-id-1.png', 'thumbnail-test-app-id-1-blurred.png'],
                    ['thumbnail-test-app-id-5.png', 'thumbnail-test-app-id-1-blurred.png'],
                    ['thumbnail-test-app-id-1-blurred.png', 'thumbnail-test-app-id-1-blurred.png'],
                ]);
            }
        );

        test('finds the old thumbnail when the library was named with other capital letters', async () => {
            const uploads = await uploadsFor([
                captured(1, {
                    blurSheet: true,
                    previousThumbnailUrl: `${LIBRARY.toUpperCase().replace('CONTENT', 'content')}/thumbnail-test-app-id-5.png`,
                }),
            ]);

            expect(uploads.map(([name]) => name)).toContain('thumbnail-test-app-id-5.png');
        });

        test('never over the new image of the sheet that has that number now', async () => {
            const uploads = await uploadsFor([
                captured(1),
                captured(2, {
                    blurSheet: true,
                    previousThumbnailUrl: `${LIBRARY}/thumbnail-test-app-id-1.png`,
                }),
            ]);

            expect(uploads.filter(([name]) => name === 'thumbnail-test-app-id-1.png')).toEqual([
                ['thumbnail-test-app-id-1.png', 'thumbnail-test-app-id-1.png'],
            ]);
        });

        // The app id and the library have the same length as the right ones, as app ids always do.
        test.each([
            ['another app, which this one is a copy of', `${LIBRARY}/thumbnail-copy-app-id-5.png`],
            ['somebody who made it by hand', `${LIBRARY}/logo.png`],
            ['another content library', '/content/OLD thumbnails/thumbnail-test-app-id-5.png'],
            ['nobody', ''],
        ])('leaves the old thumbnail alone when it is from %s', async (_whose, url) => {
            const uploads = await uploadsFor([
                captured(1, { blurSheet: true, previousThumbnailUrl: url }),
            ]);

            expect(uploads.map(([name]) => name)).toEqual([
                'thumbnail-test-app-id-1.png',
                'thumbnail-test-app-id-1-blurred.png',
            ]);
        });

        test('fails the app when the readable image could not be replaced', async () => {
            withFiles([`thumbnail-${APP_ID}-1-blurred.png`]);
            Post.mockRejectedValueOnce(new Error('403 Forbidden'));

            await expect(
                qseowUploadToContentLibrary(
                    [captured(1, { blurSheet: true })],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow('Failed to upload 1 of 2 thumbnail image(s)');
        });
    });

    describe('files that must not be uploaded', () => {
        test('skips a png whose name is not a thumbnail', async () => {
            withFiles(['overview-1.png']);

            await qseowUploadToContentLibrary(
                [{ fileNameShort: 'overview-1.png' }],
                APP_ID,
                BASE_OPTIONS
            );

            expect(Post).not.toHaveBeenCalled();
        });

        test('skips a thumbnail that is not a png', async () => {
            withFiles(['thumbnail-1.jpg']);

            await qseowUploadToContentLibrary(
                [{ fileNameShort: 'thumbnail-1.jpg' }],
                APP_ID,
                BASE_OPTIONS
            );

            expect(Post).not.toHaveBeenCalled();
        });

        test('skips directories', async () => {
            withFiles([]);

            await qseowUploadToContentLibrary(
                [{ fileNameShort: 'thumbnail-1.png' }],
                APP_ID,
                BASE_OPTIONS
            );

            expect(Post).not.toHaveBeenCalled();
        });

        test('uploads only the qualifying entries from a mixed list', async () => {
            withFiles(['thumbnail-1.png', 'overview-1.png', 'thumbnail-2.png', 'notes.txt']);

            await qseowUploadToContentLibrary(
                [
                    { fileNameShort: 'thumbnail-1.png' },
                    { fileNameShort: 'overview-1.png' },
                    { fileNameShort: 'thumbnail-2.png' },
                    { fileNameShort: 'notes.txt' },
                ],
                APP_ID,
                BASE_OPTIONS
            );

            expect(Post).toHaveBeenCalledTimes(2);
            expect(uploadedUrls().join('\n')).toContain('thumbnail-1.png');
            expect(uploadedUrls().join('\n')).toContain('thumbnail-2.png');
        });
    });

    describe('error handling', () => {
        // A resolved promise from this function is the caller's signal that every image is
        // in place, and the caller then points the app's sheets at those images. Anything
        // that did not upload has to surface as a rejection, or sheets that had working
        // icons end up showing broken ones while the run reports success.

        test('a failed upload does not stop the remaining files', async () => {
            withFiles(['thumbnail-1.png', 'thumbnail-2.png', 'thumbnail-3.png']);
            Post.mockRejectedValueOnce(new Error('QRS rejected the upload'));

            await expect(
                qseowUploadToContentLibrary(
                    [
                        { fileNameShort: 'thumbnail-1.png' },
                        { fileNameShort: 'thumbnail-2.png' },
                        { fileNameShort: 'thumbnail-3.png' },
                    ],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow(QseowError);

            expect(Post).toHaveBeenCalledTimes(3);
        });

        test('rejects when a single file failed to upload', async () => {
            withFiles(['thumbnail-1.png', 'thumbnail-2.png', 'thumbnail-3.png']);
            Post.mockRejectedValueOnce(new Error('QRS rejected the upload'));

            await expect(
                qseowUploadToContentLibrary(
                    [
                        { fileNameShort: 'thumbnail-1.png' },
                        { fileNameShort: 'thumbnail-2.png' },
                        { fileNameShort: 'thumbnail-3.png' },
                    ],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow('Failed to upload 1 of 3 thumbnail image(s)');
        });

        test('logs a failed upload rather than swallowing it silently', async () => {
            withFiles(['thumbnail-1.png']);
            Post.mockRejectedValue(new Error('QRS rejected the upload'));

            await expect(
                qseowUploadToContentLibrary(
                    [{ fileNameShort: 'thumbnail-1.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow(QseowError);

            expect(logger.error).toHaveBeenCalled();
        });

        test('rejects when a file cannot be stat-ed', async () => {
            statSync.mockImplementation(() => {
                throw new Error('ENOENT: no such file or directory');
            });

            await expect(
                qseowUploadToContentLibrary(
                    [{ fileNameShort: 'thumbnail-1.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow(QseowError);

            expect(logger.error).toHaveBeenCalled();
        });

        test('names the content library whose upload failed', async () => {
            withFiles(['thumbnail-1.png']);
            Post.mockRejectedValue(new Error('QRS rejected the upload'));

            await expect(
                qseowUploadToContentLibrary(
                    [{ fileNameShort: 'thumbnail-1.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow(BASE_OPTIONS.contentlibrary);
        });

        test('rejects when the file list is not iterable', async () => {
            await expect(
                qseowUploadToContentLibrary(undefined, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(QseowError);

            expect(logger.error).toHaveBeenCalled();
        });

        test('keeps the underlying failure as the cause when setup itself fails', async () => {
            // Only the setup path wraps a single underlying error. A per-file failure is
            // reported as a count, so there is no one cause to attach.
            await expect(
                qseowUploadToContentLibrary(undefined, APP_ID, BASE_OPTIONS)
            ).rejects.toMatchObject({ cause: expect.any(TypeError) });
        });
    });

    test('accepts an empty file list without contacting QRS', async () => {
        await qseowUploadToContentLibrary([], APP_ID, BASE_OPTIONS);

        expect(Post).not.toHaveBeenCalled();
    });
});
