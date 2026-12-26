import { jest, describe, test, expect } from '@jest/globals';

// Which sheets should have a thumbnail is what the live suites measure a run by, and those suites
// run only against a live server. These cases pin it where it is cheap to.

const withEngineSession = jest.fn();

jest.unstable_mockModule('../../util/engine-session.js', () => ({ withEngineSession }));

const { readSheetIconState } = await import('../sheet-icon-state.js');

/**
 * Reads the state of an app with one sheet.
 *
 * @param {object} qData - What the engine's sheet list has about the sheet.
 * @param {object} [evaluated] - What the engine makes of the sheet's show condition.
 * @param {object} [qMeta] - What the engine says about the sheet's status.
 *
 * @returns {Promise<object>} The sheet's state.
 */
const readSheet = async (qData, evaluated, qMeta = {}) => {
    const app = {
        createSessionObject: async ({ qAppObjectListDef }) => ({
            getLayout: async () => ({
                qAppObjectList: {
                    qItems: [
                        {
                            qInfo: { qId: 'a' },
                            qMeta: { title: 'First', ...qMeta },
                            // Only what was asked for, like the engine.
                            qData: Object.fromEntries(
                                Object.keys(qAppObjectListDef.qData).map((key) => [key, qData[key]])
                            ),
                        },
                    ],
                },
            }),
        }),
        getObject: async () => ({
            getProperties: async () => ({
                thumbnail: { qStaticContentUrlDef: { qUrl: '/content/x/thumbnail-1.png' } },
            }),
        }),
        evaluateEx: jest.fn(async () => evaluated),
    };
    withEngineSession.mockImplementation(async (config, ctx, use) =>
        use({ openDoc: async () => app })
    );

    const [sheet] = await readSheetIconState({}, 'app-1', {});

    return sheet;
};

describe('readSheetIconState', () => {
    const cells = [{ name: 'chart' }];

    test('says what the sheet shows, and that a run gives it a thumbnail', async () => {
        expect(await readSheet({ cells })).toEqual({
            id: 'a',
            title: 'First',
            iconUrl: '/content/x/thumbnail-1.png',
            shouldHaveIcon: true,
            published: false,
            approved: false,
        });
    });

    test('says whether the sheet is shared with others, and whether it is part of the app', async () => {
        const status = { published: true, approved: true };

        expect(await readSheet({ cells }, undefined, status)).toMatchObject(status);
    });

    test.each([
        ['has no objects', { cells: [] }, undefined, false],
        ['is hidden', { cells, showCondition: 'False' }, undefined, false],
        [
            'is hidden now',
            { cells, showCondition: '=1=2' },
            { qIsNumeric: true, qNumber: 0 },
            false,
        ],
        ['is shown now', { cells, showCondition: '=1=1' }, { qIsNumeric: true, qNumber: -1 }, true],
        ['has a text for a condition', { cells, showCondition: 'x' }, { qText: '-' }, true],
    ])('knows whether a run captures a sheet that %s', async (_, qData, evaluated, expected) => {
        expect((await readSheet(qData, evaluated)).shouldHaveIcon).toBe(expected);
    });
});
