import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const enigmaCreate = jest.fn();

jest.unstable_mockModule('enigma.js', () => ({
    default: { create: enigmaCreate },
}));

jest.unstable_mockModule('../cloud-enigma.js', () => ({
    setupEnigmaConnection: jest.fn().mockReturnValue({ url: 'wss://tenant.eu.qlikcloud.com' }),
}));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
    },
}));

const { logger } = await import('../../../globals.js');
const { qscloudUpdateSheetThumbnails } = await import('../cloud-updatesheets.js');
const { CloudError } = await import('../../util/errors.js');
const { markInterrupted, resetInterruptState } = await import('../../util/interrupt.js');
const { isSheetFailure } = await import('../../util/run-outcome.js');
const { isAbortArtifact } = await import('../../util/abort-artifact.js');

const APP_ID = 'test-app-id';

const BASE_OPTIONS = {
    tenanturl: 'tenant.eu.qlikcloud.com',
    apikey: 'api-key',
    loglevel: 'info',
};

/**
 * Builds a sheet list item plus the engine object that serves its properties.
 *
 * @param {object} [overrides] - Fields to override.
 * @param {string} [overrides.qId] - Engine object id. Defaults to `'engine-sheet-1'`.
 * @param {number} [overrides.rank] - Sort rank. Defaults to `1`.
 * @param {string} [overrides.title] - Sheet title. Defaults to `'Sheet 1'`.
 * @param {boolean} [overrides.approved] - Value for `qMeta.approved`. Defaults to `false`.
 * @param {boolean} [overrides.published] - Value for `qMeta.published`. Defaults to `false`.
 *
 * @returns {{item: object, obj: object, props: object}} The list item, its engine object,
 *   and the properties object the engine object hands out.
 */
const makeSheet = ({
    qId = 'engine-sheet-1',
    rank = 1,
    title = 'Sheet 1',
    approved = false,
    published = false,
} = {}) => {
    const props = { thumbnail: { qStaticContentUrlDef: { qUrl: '' } } };
    const obj = {
        getProperties: jest.fn().mockResolvedValue(props),
        setProperties: jest.fn().mockResolvedValue({ ok: true }),
    };

    return {
        item: {
            qInfo: { qId },
            qMeta: { title, description: '', approved, published },
            qData: { rank },
        },
        obj,
        props,
    };
};

/**
 * Wires the enigma mock chain so the module can walk an app's sheets.
 *
 * @param {Array<{item: object, obj: object}>} sheets - Sheets the app should report.
 *
 * @returns {{app: object, session: object}} The mock app and session objects.
 */
const wireEnigma = (sheets) => {
    const byId = new Map(sheets.map((sheet) => [sheet.item.qInfo.qId, sheet.obj]));

    const app = {
        createSessionObject: jest.fn().mockResolvedValue({
            getLayout: jest.fn().mockResolvedValue({
                qAppObjectList: { qItems: sheets.map((sheet) => sheet.item) },
            }),
        }),
        getObject: jest.fn(async (qId) => byId.get(qId)),
        doSave: jest.fn().mockResolvedValue(true),
    };

    const session = {
        open: jest.fn().mockResolvedValue({
            engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '12.0.0' }),
            openDoc: jest.fn().mockResolvedValue(app),
        }),
        close: jest.fn().mockResolvedValue(true),
        on: jest.fn(),
    };

    enigmaCreate.mockResolvedValue(session);

    return { app, session };
};

/**
 * Reads back the thumbnail URL a sheet ended up with.
 *
 * @param {{props: object}} sheet - Sheet produced by `makeSheet`.
 *
 * @returns {string} The thumbnail URL now set on the sheet properties.
 */
const thumbnailUrlOf = (sheet) => sheet.props.thumbnail.qStaticContentUrlDef.qUrl;

const UPLOADED_FILES = [{ sheetPos: 1, nameInApp: 'thumbnail-1.png' }];

beforeEach(() => {
    jest.clearAllMocks();
});

describe('qscloudUpdateSheetThumbnails', () => {
    test('points the sheet at its uploaded thumbnail', async () => {
        const sheet = makeSheet();
        wireEnigma([sheet]);

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        expect(thumbnailUrlOf(sheet)).toBe(
            '/api/v1/apps/test-app-id/media/files/thumbnails/thumbnail-1.png'
        );
    });

    test('saves the app after setting each thumbnail', async () => {
        const sheet = makeSheet();
        const { app } = wireEnigma([sheet]);

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        expect(sheet.obj.setProperties).toHaveBeenCalledTimes(1);
        expect(app.doSave).toHaveBeenCalledTimes(1);
    });

    test('closes the engine session when done', async () => {
        const { session } = wireEnigma([makeSheet()]);

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        expect(session.close).toHaveBeenCalledTimes(1);
    });

    test('processes sheets in rank order', async () => {
        const sheets = [
            makeSheet({ qId: 'sheet-c', rank: 3 }),
            makeSheet({ qId: 'sheet-a', rank: 1 }),
            makeSheet({ qId: 'sheet-b', rank: 2 }),
        ];
        const { app } = wireEnigma(sheets);

        await qscloudUpdateSheetThumbnails(
            [
                { sheetPos: 1, nameInApp: 'thumbnail-1.png' },
                { sheetPos: 2, nameInApp: 'thumbnail-2.png' },
                { sheetPos: 3, nameInApp: 'thumbnail-3.png' },
            ],
            APP_ID,
            BASE_OPTIONS
        );

        expect(app.getObject.mock.calls.map((call) => call[0])).toEqual([
            'sheet-a',
            'sheet-b',
            'sheet-c',
        ]);
    });

    test('still processes the well-formed sheets when one sheet has no qData', async () => {
        // Sorting runs before any per-sheet handling, so an unguarded read of
        // sheet.qData.rank in the comparator discarded every update for the app.
        // The rank-less sheet now sorts last.
        const broken = makeSheet({ qId: 'broken', rank: 1 });
        delete broken.item.qData;
        const { app } = wireEnigma([
            makeSheet({ qId: 'sheet-b', rank: 2 }),
            broken,
            makeSheet({ qId: 'sheet-a', rank: 1 }),
        ]);

        await qscloudUpdateSheetThumbnails(
            [
                { sheetPos: 1, nameInApp: 'thumbnail-1.png' },
                { sheetPos: 2, nameInApp: 'thumbnail-2.png' },
                { sheetPos: 3, nameInApp: 'thumbnail-3.png' },
            ],
            APP_ID,
            BASE_OPTIONS
        );

        expect(app.getObject.mock.calls.map((call) => call[0])).toEqual([
            'sheet-a',
            'sheet-b',
            'broken',
        ]);
    });

    test('skips a sheet that has no uploaded file', async () => {
        const sheets = [
            makeSheet({ qId: 'sheet-a', rank: 1 }),
            makeSheet({ qId: 'sheet-b', rank: 2 }),
        ];
        wireEnigma(sheets);

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        expect(sheets[0].obj.setProperties).toHaveBeenCalledTimes(1);
        expect(sheets[1].obj.setProperties).not.toHaveBeenCalled();
    });

    test('handles an app with no sheets', async () => {
        const { session } = wireEnigma([]);

        // Resolves to the number of sheets updated - zero here, there are none.
        await expect(
            qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
        ).resolves.toBe(0);

        expect(session.close).toHaveBeenCalledTimes(1);
    });

    describe('blurring', () => {
        const FILE_NAMES = {
            sheetPos: 1,
            fileNameShort: 'thumbnail-1.png',
            fileNameShortBlurred: 'thumbnail-1-blurred.png',
        };

        test('points a blurred sheet at the image that was uploaded for it', async () => {
            const sheet = makeSheet();
            wireEnigma([sheet]);

            await qscloudUpdateSheetThumbnails(
                [{ ...FILE_NAMES, blurSheet: true, nameInApp: 'thumbnail-1-blurred-2.png' }],
                APP_ID,
                BASE_OPTIONS
            );

            expect(thumbnailUrlOf(sheet)).toBe(
                '/api/v1/apps/test-app-id/media/files/thumbnails/thumbnail-1-blurred-2.png'
            );
        });

        test('does not decide again whether to blur, because only one image was uploaded', async () => {
            // The sheet was not blurred when it was captured. Were the options read again here, a
            // sheet whose title or status changed meanwhile would get the address of an image that
            // is not in the app.
            const sheet = makeSheet({ title: 'Salaries', approved: true, published: true });
            wireEnigma([sheet]);

            await qscloudUpdateSheetThumbnails(
                [{ ...FILE_NAMES, blurSheet: false, nameInApp: 'thumbnail-1.png' }],
                APP_ID,
                {
                    ...BASE_OPTIONS,
                    blurSheetNumber: ['1'],
                    blurSheetTitle: ['Salaries'],
                    blurSheetStatus: ['public'],
                }
            );

            expect(thumbnailUrlOf(sheet)).toBe(
                '/api/v1/apps/test-app-id/media/files/thumbnails/thumbnail-1.png'
            );
        });
    });

    describe('a sheet that cannot be updated', () => {
        const THREE_FILES = [
            { sheetPos: 1, nameInApp: 'thumbnail-1.png' },
            { sheetPos: 2, nameInApp: 'thumbnail-2.png' },
            { sheetPos: 3, nameInApp: 'thumbnail-3.png' },
        ];

        test('does not stop the sheets after it', async () => {
            // There was no per-sheet isolation here at all: one read-only sheet discarded
            // every update that came after it.
            const sheets = [
                makeSheet({ qId: 'sheet-a', rank: 1 }),
                makeSheet({ qId: 'sheet-b', rank: 2 }),
                makeSheet({ qId: 'sheet-c', rank: 3 }),
            ];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            wireEnigma(sheets);

            await expect(
                qscloudUpdateSheetThumbnails(THREE_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(CloudError);

            expect(sheets[1].obj.setProperties).toHaveBeenCalledTimes(1);
            expect(sheets[2].obj.setProperties).toHaveBeenCalledTimes(1);
        });

        test('still closes the engine session', async () => {
            const sheets = [makeSheet({ qId: 'sheet-a', rank: 1 })];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            const { session } = wireEnigma(sheets);

            await expect(
                qscloudUpdateSheetThumbnails(THREE_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow();

            expect(session.close).toHaveBeenCalledTimes(1);
        });

        test('counts only the sheets it tried to update, not the ones it skipped', async () => {
            // Only sheet 1 has a thumbnail; 2 and 3 are deliberately left alone. Reporting
            // "1 of 3" would read as mostly-fine when in fact nothing was updated.
            const sheets = [
                makeSheet({ qId: 'sheet-a', rank: 1 }),
                makeSheet({ qId: 'sheet-b', rank: 2 }),
                makeSheet({ qId: 'sheet-c', rank: 3 }),
            ];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            wireEnigma(sheets);

            await expect(
                qscloudUpdateSheetThumbnails(
                    [{ sheetPos: 1, nameInApp: 'thumbnail-1.png' }],
                    APP_ID,
                    BASE_OPTIONS
                )
            ).rejects.toThrow('Failed to update 1 of 1 sheet(s)');
        });

        test('fails the app, naming how many sheets could not be updated', async () => {
            const sheets = [
                makeSheet({ qId: 'sheet-a', rank: 1 }),
                makeSheet({ qId: 'sheet-b', rank: 2 }),
                makeSheet({ qId: 'sheet-c', rank: 3 }),
            ];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            wireEnigma(sheets);

            await expect(
                qscloudUpdateSheetThumbnails(THREE_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow('Failed to update 1 of 3 sheet(s)');
        });

        test('a failed sheet then an interrupt: still the marked sheet failure, with what landed (issue #1096)', async () => {
            // The QSEoW twin's case: sheet a fails, sheet b is written as the signal arrives, and
            // the loop stops at sheet c's boundary.
            const sheets = [
                makeSheet({ qId: 'sheet-a', rank: 1 }),
                makeSheet({ qId: 'sheet-b', rank: 2 }),
                makeSheet({ qId: 'sheet-c', rank: 3 }),
            ];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            sheets[1].obj.setProperties.mockImplementation(async () => {
                markInterrupted('SIGINT');
                return { ok: true };
            });
            wireEnigma(sheets);

            try {
                const err = await qscloudUpdateSheetThumbnails(
                    THREE_FILES,
                    APP_ID,
                    BASE_OPTIONS
                ).catch((e) => e);

                expect(err.message).toContain('Failed to update 1 of 2 sheet(s)');
                expect(isSheetFailure(err)).toBe(true);
                expect(isAbortArtifact(err)).toBe(false);
                expect(err.sheetsUpdated).toBe(1);
                expect(sheets[2].obj.setProperties).not.toHaveBeenCalled();
            } finally {
                resetInterruptState();
            }
        });

        test('throws the sheet failure marked, with the two updated sheets on it (issue #1096)', async () => {
            const sheets = [
                makeSheet({ qId: 'sheet-a', rank: 1 }),
                makeSheet({ qId: 'sheet-b', rank: 2 }),
                makeSheet({ qId: 'sheet-c', rank: 3 }),
            ];
            sheets[0].obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            wireEnigma(sheets);

            const err = await qscloudUpdateSheetThumbnails(THREE_FILES, APP_ID, BASE_OPTIONS).catch(
                (e) => e
            );

            // The same two facts as the QSEoW twin: marked, and carrying the count that landed.
            expect(err.sheetsFailed).toBe(1);
            expect(err.sheetsUpdated).toBe(2);
        });
    });

    describe('error handling', () => {
        test('rejects with CloudError when the engine session cannot be created', async () => {
            enigmaCreate.mockRejectedValue(new Error('engine unreachable'));

            await expect(
                qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(CloudError);
        });

        test('names the app that failed', async () => {
            enigmaCreate.mockRejectedValue(new Error('engine unreachable'));

            await expect(
                qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(/test-app-id/);
        });

        test('keeps the underlying failure as the error cause', async () => {
            const engineError = new Error('engine unreachable');
            enigmaCreate.mockRejectedValue(engineError);

            let thrown;
            try {
                await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);
            } catch (err) {
                thrown = err;
            }

            expect(thrown.cause).toBe(engineError);
        });

        test('rejects when a sheet cannot be updated', async () => {
            const sheet = makeSheet();
            sheet.obj.setProperties.mockRejectedValue(new Error('sheet is read-only'));
            wireEnigma([sheet]);

            await expect(
                qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow(CloudError);
        });

        test('logs the failure before rejecting', async () => {
            enigmaCreate.mockRejectedValue(new Error('engine unreachable'));

            await expect(
                qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
            ).rejects.toThrow();

            expect(logger.error).toHaveBeenCalled();
        });
    });
});

describe('qscloudUpdateSheetThumbnails — saving the app', () => {
    test('saves before closing the engine session', async () => {
        const { app, session } = wireEnigma([makeSheet()]);
        const order = [];
        app.doSave.mockImplementation(async () => order.push('save'));
        session.close.mockImplementation(async () => order.push('close'));

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        expect(order).toEqual(['save', 'close']);
    });

    test('releases the engine session even when the save fails', async () => {
        // Without a finally around save-and-close the websocket leaked once per failing app.
        const { app, session } = wireEnigma([makeSheet()]);
        app.doSave.mockRejectedValue(new Error('app is locked'));

        await expect(
            qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS)
        ).rejects.toThrow();

        expect(session.close).toHaveBeenCalledTimes(1);
    });

    test('names the tenant when reporting the closed session, not an undefined host', async () => {
        // This line interpolated options.host, which Qlik Sense Cloud has no such option for -
        // every run logged "on host undefined". Nothing covered it, which is how it survived.
        wireEnigma([makeSheet()]);

        await qscloudUpdateSheetThumbnails(UPLOADED_FILES, APP_ID, BASE_OPTIONS);

        const logged = logger.verbose.mock.calls.map((call) => String(call[0])).join('\n');
        expect(logged).toContain('Closed session after updating sheet thumbnail images');
        expect(logged).toContain(`on tenant ${BASE_OPTIONS.tenanturl}`);
        expect(logged).not.toContain('undefined');
    });
});
