import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// The live suites ask this check whether the options pick the right sheets, and they run only against
// a live server. So the check itself is tested here: with a run that decides right, and then with one
// rule at a time that does not.

const readSheetIconState = jest.fn();
const qrsGetList = jest.fn();
const readCloudAppContext = jest.fn();
const qseowPlanApp = jest.fn();
const cloudPlanApp = jest.fn();

const realIconState = await import('../sheet-icon-state.js');
const realQrsResponse = await import('../../qseow/qrs-response.js');

jest.unstable_mockModule('../sheet-icon-state.js', () => ({
    ...realIconState,
    readSheetIconState,
}));
jest.unstable_mockModule('../../qseow/qrs-response.js', () => ({ ...realQrsResponse, qrsGetList }));
jest.unstable_mockModule('../../cloud/cloud-app-context.js', () => ({ readCloudAppContext }));
jest.unstable_mockModule('../../qseow/qseow-plan-app.js', () => ({ qseowPlanApp }));
jest.unstable_mockModule('../../cloud/cloud-plan-app.js', () => ({ cloudPlanApp }));
jest.unstable_mockModule('../../cloud/cloud-enigma.js', () => ({
    setupEnigmaConnection: () => ({}),
}));
jest.unstable_mockModule('../../qseow/qseow-enigma.js', () => ({
    setupEnigmaConnection: () => ({}),
}));
jest.unstable_mockModule('../../qseow/qseow-qrs.js', () => ({
    setupQseowQrsConnection: () => ({}),
}));
// It reads the certificate as soon as it is made.
jest.unstable_mockModule('../../qseow/qrs-client.js', () => ({ QrsClient: jest.fn() }));

const {
    findSelectionProblems,
    planCloudSheets,
    planQseowSheets,
    readCloudSheetFacts,
    readQseowSheetFacts,
} = await import('../planned-sheets.js');

describe('findSelectionProblems', () => {
    /** An app with a sheet of every kind. Two of them have the same title. */
    const SHEETS = [
        { id: 'a', title: 'Overview', status: 'public', tags: [] },
        { id: 'b', title: 'Margins', status: 'published', tags: ['secret', 'finance'] },
        { id: 'c', title: 'Overview', status: 'private', tags: [] },
        { id: 'd', title: 'Hidden', status: 'public', tags: ['secret'], shouldHaveIcon: false },
    ].map((sheet) => ({ shouldHaveIcon: true, ...sheet }));

    /** Whether an option picks a sheet, by the option's name without `exclude` or `blur`. */
    const RULES = {
        SheetNumber: (values, sheet) => values.includes(String(SHEETS.indexOf(sheet) + 1)),
        SheetTitle: (values, { title }) => values.includes(title),
        SheetStatus: (values, { status }) => values.includes(status),
        SheetTag: (values, { tags }) => tags.some((tag) => values.includes(tag)),
    };

    /**
     * Makes a dry run that decides right, but for the rules that are given.
     *
     * @param {object} [wrong] - Rules by the name of the option, such as `blurSheetTag`.
     *
     * @returns {jest.Mock} The dry run.
     */
    const planner = (wrong = {}) =>
        jest.fn(async (options) =>
            SHEETS.map((sheet) => {
                const picked = (verb) =>
                    Object.keys(RULES).some((name) => {
                        const values = options[`${verb}${name}`];
                        return values && (wrong[`${verb}${name}`] ?? RULES[name])(values, sheet);
                    });
                const captured = picked('blur') ? 'blur' : 'update';

                return {
                    id: sheet.id,
                    action: !sheet.shouldHaveIcon || picked('exclude') ? 'skip' : captured,
                };
            })
        );

    test('has nothing to say about a run that decides right, after trying every option', async () => {
        const plan = planner();

        expect(await findSelectionProblems(SHEETS, plan)).toEqual([]);
        expect(plan.mock.calls.map(([options]) => options)).toEqual([
            {},
            // Sheet 2, because it has a tag.
            { excludeSheetNumber: ['2'] },
            { blurSheetNumber: ['2'] },
            { excludeSheetTitle: ['Margins'] },
            { blurSheetTitle: ['Margins'] },
            { excludeSheetStatus: ['public'] },
            { blurSheetStatus: ['public'] },
            { excludeSheetStatus: ['published'] },
            { blurSheetStatus: ['published'] },
            { excludeSheetStatus: ['private'] },
            { excludeSheetTag: ['secret'] },
            { blurSheetTag: ['secret'] },
        ]);
    });

    test.each([
        ['excludeSheetNumber', '--exclude-sheet-number "2"', 'left out'],
        ['blurSheetNumber', '--blur-sheet-number "2"', 'blurred'],
        ['excludeSheetTitle', '--exclude-sheet-title "Margins"', 'left out'],
        ['blurSheetTitle', '--blur-sheet-title "Margins"', 'blurred'],
        ['excludeSheetTag', '--exclude-sheet-tag "secret"', 'left out'],
        ['blurSheetTag', '--blur-sheet-tag "secret"', 'blurred'],
    ])('finds a rule that matches nothing: %s', async (rule, label, wanted) => {
        expect(await findSelectionProblems(SHEETS, planner({ [rule]: () => false }))).toEqual([
            `${label}: sheet 2 "Margins" should be ${wanted}, but would be given a readable thumbnail`,
        ]);
    });

    test('finds a status that the rules read in another way than Qlik Sense means it', async () => {
        const mixedUp = (values, { status }) =>
            values.includes('published') && status !== 'private';

        expect(await findSelectionProblems(SHEETS, planner({ blurSheetStatus: mixedUp }))).toEqual([
            '--blur-sheet-status "public": sheet 1 "Overview" should be blurred, but would be given a readable thumbnail',
            '--blur-sheet-status "published": sheet 1 "Overview" should be given a readable thumbnail, but would be blurred',
        ]);
    });

    test('expects both statuses to blur a public sheet in a Qlik Cloud app that is not published', async () => {
        const sheets = SHEETS.map((sheet) =>
            sheet.status === 'public' ? { ...sheet, alsoBlurredBy: 'published' } : sheet
        );
        const both = (values, { status }) => values.length > 0 && status !== 'private';

        expect(await findSelectionProblems(sheets, planner())).toEqual([
            '--blur-sheet-status "published": sheet 1 "Overview" should be blurred, but would be given a readable thumbnail',
        ]);
        // Leaving sheets out has no such second status.
        expect(
            await findSelectionProblems(sheets, planner({ excludeSheetStatus: both }))
        ).toContain(
            '--exclude-sheet-status "published": sheet 1 "Overview" should be given a readable thumbnail, but would be left out'
        );
    });

    test('finds a rule that picks one sheet too many', async () => {
        const offByOne = (values, sheet) => values.includes(String(SHEETS.indexOf(sheet)));

        expect(
            await findSelectionProblems(SHEETS, planner({ excludeSheetNumber: offByOne }))
        ).toEqual([
            '--exclude-sheet-number "2": sheet 2 "Margins" should be left out, but would be given a readable thumbnail',
            '--exclude-sheet-number "2": sheet 3 "Overview" should be given a readable thumbnail, but would be left out',
        ]);
    });

    test('finds a sheet that the run says nothing about', async () => {
        const plan = async (options) => (await planner()(options)).filter(({ id }) => id !== 'a');

        expect(await findSelectionProblems(SHEETS, plan)).toContain(
            'No option: sheet 1 "Overview" should be given a readable thumbnail, but would be forgotten'
        );
    });

    test('says so when no sheet has a tag to try', async () => {
        const sheets = SHEETS.map((sheet) => ({ ...sheet, tags: [] }));

        expect((await findSelectionProblems(sheets, planner()))[0]).toMatch(/^No sheet has a tag/);
    });

    test('does not ask for tags where a sheet cannot have any', async () => {
        const sheets = SHEETS.map((sheet) => ({ ...sheet, tags: undefined }));
        const plan = jest.fn(async () => []);

        const problems = await findSelectionProblems(sheets, plan);

        expect(problems.filter((problem) => /\btag/.test(problem))).toEqual([]);
        expect(plan).toHaveBeenCalledTimes(10);
    });

    test('does not pass an app in which there is nothing to capture', async () => {
        const plan = jest.fn();

        expect(await findSelectionProblems(SHEETS.slice(3), plan)).toEqual([
            'The app has no sheet that should get a thumbnail',
        ]);
        expect(plan).not.toHaveBeenCalled();
    });
});

describe('what is known about the sheets, and what a dry run says', () => {
    const TENANT = { tenanturl: 'tenant.example.com', apikey: 'made-up' };
    const FLAGS = [
        { published: true, approved: true },
        { published: true, approved: false },
        { published: false, approved: false },
    ];

    beforeEach(() => {
        readSheetIconState.mockResolvedValue(
            FLAGS.map((flags, index) => ({
                id: `sheet-${index}`,
                title: `Sheet ${index}`,
                shouldHaveIcon: true,
                iconUrl: '',
                ...flags,
            }))
        );
    });

    test('takes status and tags from the repository on a client-managed server', async () => {
        // In another order than the engine has them, and with other flags.
        qrsGetList.mockResolvedValue([
            { engineObjectId: 'sheet-2', ...FLAGS[0], tags: [] },
            { engineObjectId: 'sheet-1', ...FLAGS[1], tags: [{ name: 'secret' }] },
            { engineObjectId: 'sheet-0', ...FLAGS[2], tags: [] },
        ]);

        const facts = await readQseowSheetFacts({ host: 'sense.example.com' }, 'app-1');

        expect(facts.map(({ status, tags }) => [status, tags])).toEqual([
            ['private', []],
            ['published', ['secret']],
            ['public', []],
        ]);
    });

    test.each([
        [true, ['public', 'published', 'private'], [undefined, undefined, undefined]],
        [false, ['public', 'public', 'private'], ['published', 'published', undefined]],
    ])(
        'knows the status of a sheet in Qlik Cloud, app published: %s',
        async (published, expected, alsoBlurredBy) => {
            readCloudAppContext.mockResolvedValue({ appIsPublished: published });

            const facts = await readCloudSheetFacts(TENANT, 'app-1');

            expect(facts.map(({ status }) => status)).toEqual(expected);
            expect(facts.map((sheet) => sheet.alsoBlurredBy)).toEqual(alsoBlurredBy);
            expect(facts[0]).not.toHaveProperty('tags');
        }
    );

    test('gives back the sheets of the dry run, with the options it was made with', async () => {
        const rows = [{ id: 'sheet-0', action: 'skip' }];
        const options = { ...TENANT, excludeSheetNumber: ['1'] };
        qseowPlanApp.mockImplementation(async (appId, given, report) => {
            report.apps.push({ id: appId, sheets: rows });
        });
        cloudPlanApp.mockImplementation(async (appId, saasInstance, given, report) => {
            report.apps.push({ id: appId, sheets: rows });
        });

        expect(await planQseowSheets(options, 'app-1')).toBe(rows);
        expect(await planCloudSheets(options, 'app-1')).toBe(rows);
        expect(qseowPlanApp.mock.calls[0][1]).toBe(options);
        expect(cloudPlanApp.mock.calls[0][2]).toBe(options);
    });
});
