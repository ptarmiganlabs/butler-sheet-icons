import { describe, test, expect } from '@jest/globals';

import { findUnmatchedSheetSelectors, unmatchedInEveryApp } from '../unmatched-sheet-selectors.js';
import { determineSheetBlurStatus as cloudBlurStatus } from '../../cloud/determine-sheet-blur-status.js';
import { determineSheetExcludeStatus as cloudExcludeStatus } from '../../cloud/determine-sheet-exclude-status.js';
import { determineSheetBlurStatus as qseowBlurStatus } from '../../qseow/determine-sheet-blur-status.js';
import { determineSheetExcludeStatus as qseowExcludeStatus } from '../../qseow/determine-sheet-exclude-status.js';

/**
 * A sheet as the engine lists it.
 *
 * @param {string} title - The sheet's title.
 * @param {number} index - Its place in the list, used for the id.
 *
 * @returns {object} The sheet.
 */
const sheetTitled = (title, index = 0) => ({
    qInfo: { qId: `sheet-${index}` },
    qMeta: { title, description: '', approved: false, published: false },
    qData: { rank: index, showCondition: null },
});

const THREE_SHEETS = ['Overview', 'Margins', 'Drafts'].map(sheetTitled);

const quiet = { verbose: () => {}, info: () => {} };

describe('findUnmatchedSheetSelectors', () => {
    test('lists what matches no sheet, blur first, each value with its option', () => {
        expect(
            findUnmatchedSheetSelectors(THREE_SHEETS, {
                excludeSheetNumber: ['1', '7'],
                excludeSheetTitle: ['Draft', 'Drafts'],
                blurSheetNumber: ['3', '4', '5'],
                blurSheetTitle: ['Margins', 'Salse'],
            })
        ).toEqual([
            { option: 'blur-sheet-number', value: '4' },
            { option: 'blur-sheet-number', value: '5' },
            { option: 'blur-sheet-title', value: 'Salse' },
            { option: 'exclude-sheet-number', value: '7' },
            { option: 'exclude-sheet-title', value: 'Draft' },
        ]);
    });

    test('lists nothing when every value matches', () => {
        expect(
            findUnmatchedSheetSelectors(THREE_SHEETS, {
                blurSheetNumber: ['1', '2', '3'],
                excludeSheetTitle: ['Overview'],
            })
        ).toEqual([]);
    });

    test.each([
        ['options that were not given', {}],
        ['empty lists', { blurSheetNumber: [], excludeSheetTitle: [] }],
        // How Commander passes on `BSI_QSEOW_CST_BLUR_SHEET_TITLE=` with nothing after it.
        ['an environment variable set to nothing', { blurSheetTitle: [''] }],
    ])('lists nothing for %s', (_what, options) => {
        expect(findUnmatchedSheetSelectors(THREE_SHEETS, options)).toEqual([]);
    });

    test('lists a value once, however often it was given', () => {
        expect(
            findUnmatchedSheetSelectors(THREE_SHEETS, { blurSheetTitle: ['Salse', 'Salse'] })
        ).toEqual([{ option: 'blur-sheet-title', value: 'Salse' }]);
    });

    test('an app without sheets matches nothing', () => {
        expect(
            findUnmatchedSheetSelectors([], {
                blurSheetNumber: ['1'],
                blurSheetTitle: ['Overview'],
            })
        ).toEqual([
            { option: 'blur-sheet-number', value: '1' },
            { option: 'blur-sheet-title', value: 'Overview' },
        ]);
    });

    test('a sheet without a title still has a number', () => {
        expect(
            findUnmatchedSheetSelectors([{ qInfo: { qId: 'bare' } }], {
                blurSheetNumber: ['1'],
                blurSheetTitle: ['undefined'],
            })
        ).toEqual([{ option: 'blur-sheet-title', value: 'undefined' }]);
    });

    test('leaves tags and statuses alone', () => {
        expect(
            findUnmatchedSheetSelectors(THREE_SHEETS, {
                blurSheetTag: ['no such tag'],
                blurSheetStatus: ['public'],
                excludeSheetTag: ['no such tag'],
                excludeSheetStatus: ['published'],
            })
        ).toEqual([]);
    });
});

describe('findUnmatchedSheetSelectors agrees with the rules that decide', () => {
    // Twelve sheets, so that a number can be part of another one: 1, 2 and 12.
    const SHEETS = [
        'Overview',
        'overview',
        'Margins ',
        '7',
        'A, B',
        'Åre',
        ...Array.from({ length: 6 }, (_value, index) => `Sheet ${index}`),
    ].map(sheetTitled);

    const VALUES = [
        ...['0', '1', '01', '2', '7', '12', '13', '120', '1.0', '-1'],
        ...['Overview', 'OVERVIEW', 'overview', 'Margins', 'Margins ', 'A', 'A, B', 'Åre', 'Are'],
        ...['Sheet', 'Sheet 5', 'Sheet 6'],
    ];

    // How a value is decided for one sheet, by the code that decides it in a run.
    const DECISIONS = [
        [
            'Qlik Cloud, blur',
            'blur',
            (sheet, options, n) => cloudBlurStatus(sheet, options, false, n, quiet).blurSheet,
        ],
        [
            'client-managed, blur',
            'blur',
            (sheet, options, n) => qseowBlurStatus(sheet, options, [], n, quiet).blurSheet,
        ],
        [
            'Qlik Cloud, exclude',
            'exclude',
            async (sheet, options, n) =>
                (await cloudExcludeStatus({}, sheet, options, false, n, quiet)).excludeSheet,
        ],
        [
            'client-managed, exclude',
            'exclude',
            async (sheet, options, n) =>
                (await qseowExcludeStatus({}, sheet, options, [], n, 'repo', 'engine', quiet))
                    .excludeSheet,
        ],
    ];

    test.each(DECISIONS)('%s', async (_name, verb, decide) => {
        for (const kind of ['Number', 'Title']) {
            for (const value of VALUES) {
                const options = { [`${verb}Sheet${kind}`]: [value] };

                const decisions = await Promise.all(
                    SHEETS.map((sheet, index) => decide(sheet, options, index + 1))
                );

                expect({
                    kind,
                    value,
                    matches: findUnmatchedSheetSelectors(SHEETS, options).length === 0,
                }).toEqual({ kind, value, matches: decisions.includes(true) });
            }
        }
    });
});

describe('unmatchedInEveryApp', () => {
    const SALSE = { option: 'blur-sheet-title', value: 'Salse' };
    const MARGINS = { option: 'blur-sheet-title', value: 'Margins' };

    test('keeps what no app has, and drops what one of them has', () => {
        expect(
            unmatchedInEveryApp([
                { unmatchedSheetSelectors: [MARGINS, SALSE] },
                { unmatchedSheetSelectors: [{ ...SALSE }] },
                { unmatchedSheetSelectors: [MARGINS, SALSE] },
            ])
        ).toEqual({ appsChecked: 3, selectors: [SALSE] });
    });

    test('an app where everything matched settles it for the run', () => {
        expect(
            unmatchedInEveryApp([
                { unmatchedSheetSelectors: [MARGINS, SALSE] },
                { unmatchedSheetSelectors: [] },
            ])
        ).toEqual({ appsChecked: 2, selectors: [] });
    });

    test('the same value given to two options is two things', () => {
        const title = { option: 'blur-sheet-title', value: '5' };
        const number = { option: 'blur-sheet-number', value: '5' };

        expect(
            unmatchedInEveryApp([
                { unmatchedSheetSelectors: [number, title] },
                { unmatchedSheetSelectors: [title] },
            ]).selectors
        ).toEqual([title]);
    });

    test('an app whose sheets were never listed does not count', () => {
        expect(
            unmatchedInEveryApp([{ failed: true }, { unmatchedSheetSelectors: [SALSE] }])
        ).toEqual({ appsChecked: 1, selectors: [SALSE] });
    });

    test.each([
        ['no app was started', []],
        ['no app could be opened', [{ failed: true }, { interrupted: true }]],
    ])('says nothing when %s', (_when, apps) => {
        expect(unmatchedInEveryApp(apps)).toEqual({ appsChecked: 0, selectors: null });
    });
});
