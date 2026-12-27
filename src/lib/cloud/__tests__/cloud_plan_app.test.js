import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// Executes the REAL cloudPlanApp - no planner mock. The review found that the
// routing tests mock both sides, so no planner line ran under any test and a
// crash in the plan path shipped green. QSEoW twin: qseow_plan_app.test.js.

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
    },
    setLoggingLevel: jest.fn(),
    getLoggingLevel: jest.fn(() => 'info'),
    isSea: false,
}));

jest.unstable_mockModule('../cloud-enigma.js', () => ({
    setupEnigmaConnection: jest.fn().mockReturnValue({ url: 'wss://tenant' }),
}));

// The session helper is mocked at its seam: hand the callback a fake global.
let fakeGlobal;
jest.unstable_mockModule('../../util/engine-session.js', () => ({
    withEngineSession: jest.fn(async (config, ctx, cb) => cb(fakeGlobal, '12.2941.5')),
}));

const { cloudPlanApp } = await import('../cloud-plan-app.js');
const { createRunReport } = await import('../../util/run-report.js');
const { logger } = await import('../../../globals.js');

const sheetItem = (qId, rank, { title = `Sheet ${qId}`, qMeta, showCondition = null } = {}) => ({
    qInfo: { qId },
    ...(qMeta === null ? {} : { qMeta: qMeta ?? { title, description: '' } }),
    qData: { rank, showCondition },
});

const wireApp = (items, { evaluateEx } = {}) => {
    const app = {
        createSessionObject: jest.fn().mockResolvedValue({
            getLayout: jest.fn().mockResolvedValue({
                qAppObjectList: { qItems: items },
            }),
        }),
        evaluateEx: evaluateEx ?? jest.fn().mockResolvedValue({ qIsNumeric: false }),
    };

    fakeGlobal = { openDoc: jest.fn().mockResolvedValue(app) };

    return app;
};

const saasWithName = (name, publishTime = '') => ({
    Get: jest.fn(async () => ({ attributes: { name, publishTime } })),
});

const OPTIONS = { tenanturl: 'tenant', loglevel: 'info' };

beforeEach(() => {
    jest.clearAllMocks();
});

describe('cloudPlanApp', () => {
    test('records one decision per sheet, in rank order', async () => {
        wireApp([sheetItem('b', 2), sheetItem('a', 1)]);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp('app-1', saasWithName('Finance'), OPTIONS, report);

        expect(report.apps).toHaveLength(1);
        expect(report.apps[0].name).toBe('Finance');
        expect(report.apps[0].sheets.map((sheet) => [sheet.n, sheet.title, sheet.action])).toEqual([
            [1, 'Sheet a', 'update'],
            [2, 'Sheet b', 'update'],
        ]);
    });

    test('applies exclude and blur rules with reasons', async () => {
        wireApp([sheetItem('a', 1, { title: 'Keep' }), sheetItem('b', 2, { title: 'Blur me' })]);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp(
            'app-1',
            saasWithName('Finance'),
            { ...OPTIONS, excludeSheetTitle: ['Keep'], blurSheetTitle: ['Blur me'] },
            report
        );

        expect(report.apps[0].sheets).toEqual([
            { n: 1, id: 'a', title: 'Keep', action: 'skip', reason: '--exclude-sheet-title' },
            { n: 2, id: 'b', title: 'Blur me', action: 'blur', reason: '--blur-sheet-title' },
        ]);
    });

    test.each([
        ['published', '2026-01-01T00:00:00.000Z', ['blur', 'update']],
        ['not published', '', ['blur', 'blur']],
    ])('blurs the public sheets of an app that is %s', async (_what, publishTime, expected) => {
        const flags = { description: '', published: true };
        wireApp([
            sheetItem('a', 1, { qMeta: { ...flags, title: 'Approved', approved: true } }),
            // Added by a user after the app was published, or simply public if it never was.
            sheetItem('b', 2, { qMeta: { ...flags, title: 'Not approved', approved: false } }),
        ]);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp(
            'app-1',
            saasWithName('Finance', publishTime),
            { ...OPTIONS, blurSheetStatus: ['public'] },
            report
        );

        expect(report.apps[0].sheets.map(({ action }) => action)).toEqual(expected);
    });

    test.each([
        ['uses section access', { qHasSectionAccess: true }, true, ', uses section access'],
        ['does not use it', {}, false, ''],
        ['cannot be asked', new Error('no'), null, ', section access not known'],
    ])('an app that %s (issue #1105)', async (_what, answer, expected, note) => {
        const app = wireApp([sheetItem('a', 1)]);
        app.getAppProperties = jest.fn(async () => {
            if (answer instanceof Error) {
                throw answer;
            }

            return answer;
        });
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp('app-1', saasWithName('Finance'), OPTIONS, report);

        expect(report.apps[0].sectionAccess).toBe(expected);
        expect(logger.info).toHaveBeenCalledWith(`  "Finance" -- 1 sheet(s), not published${note}`);
        // Said, and nothing more: the sheet is planned like any other.
        expect(report.apps[0].sheets.map((sheet) => sheet.action)).toEqual(['update']);
    });

    test('names the numbers and titles that match no sheet (issue #1280)', async () => {
        wireApp([sheetItem('b', 2, { title: 'Margins' }), sheetItem('a', 1, { title: 'Drafts' })]);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp(
            'app-1',
            saasWithName('Finance'),
            {
                ...OPTIONS,
                // `Drafts` is excluded, so no blur rule ever sees it. It is still a sheet that
                // exists, and must not be reported as a mistake.
                excludeSheetTitle: ['Drafts'],
                blurSheetTitle: ['Drafts', 'Margins', 'Salse'],
                blurSheetNumber: ['2', '3'],
            },
            report
        );

        expect(report.apps[0].unmatchedSheetSelectors).toEqual([
            { option: 'blur-sheet-number', value: '3' },
            { option: 'blur-sheet-title', value: 'Salse' },
        ]);
        expect(logger.info).toHaveBeenCalledWith(
            '  no sheet matches --blur-sheet-number 3 or --blur-sheet-title "Salse"'
        );
    });

    test('a sheet the engine returned without qMeta is planned, not thrown on', async () => {
        wireApp([sheetItem('bare', 1, { qMeta: null })]);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        await cloudPlanApp('app-1', saasWithName('Finance'), OPTIONS, report);

        expect(report.apps[0].sheets).toEqual([
            { n: 1, id: 'bare', title: undefined, action: 'update', reason: null },
        ]);
    });

    test('one failing sheet does not abort the remaining rows', async () => {
        // Sheet 2 has a show condition whose evaluation the engine rejects. The
        // real run isolates it through runOverSheets - the planner must too.
        const evaluateEx = jest
            .fn()
            .mockRejectedValueOnce(new Error('bad expression'))
            .mockResolvedValue({ qIsNumeric: false });
        wireApp(
            [
                sheetItem('a', 1, { showCondition: '=broken(' }),
                sheetItem('b', 2),
                sheetItem('c', 3),
            ],
            { evaluateEx }
        );
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: true,
        });

        // The app still fails overall - same semantics as the real run - but
        // every other sheet's decision was recorded first.
        await expect(
            cloudPlanApp('app-1', saasWithName('Finance'), OPTIONS, report)
        ).rejects.toThrow();

        expect(report.apps[0].sheets.map((sheet) => sheet.title)).toEqual(['Sheet b', 'Sheet c']);
        expect(report.apps[0].sheetCount).toBe(3);
    });
});
