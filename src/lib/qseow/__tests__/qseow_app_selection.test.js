import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// What `--qliksensetag` selects, checked through both commands that take it, with the real tag
// check, app lookup, app loop, run report and JSON report (issue #1093). Only QRS, the engine and
// the per-app work of create-sheet-thumbnails are faked. The QSEoW twin of
// cloud_collectionid_option.test.js.

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
    setLoggingLevel: jest.fn(),
    appVersion: '9.9.9-test',
    getLoggingLevel: jest.fn(() => 'info'),
    bsiExecutablePath: '/test/path',
    isSea: false,
    sleep: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule('../qseow-certificates.js', () => ({
    qseowVerifyCertificatesExist: jest.fn().mockResolvedValue(true),
}));
jest.unstable_mockModule('../qseow-contentlibrary.js', () => ({
    qseowVerifyContentLibraryExists: jest.fn().mockResolvedValue(true),
}));
jest.unstable_mockModule('../qseow-process-app.js', () => ({
    qseowProcessApp: jest.fn().mockResolvedValue(undefined),
}));
jest.unstable_mockModule('../qseow-plan-app.js', () => ({
    qseowPlanApp: jest.fn().mockResolvedValue(undefined),
}));
jest.unstable_mockModule('../qseow-qrs.js', () => ({
    setupQseowQrsConnection: jest.fn(() => ({ hostname: 'sense.example.com' })),
}));

/** The tags in the repository, and the ones on each app. */
let repositoryTags;
let appTags;

/**
 * Whether one of the names in a QRS filter is the given name.
 *
 * @param {string} url - The request.
 * @param {string} name - A tag's name.
 *
 * @returns {boolean} True when the filter asks for it.
 */
const asksFor = (url, name) => decodeURIComponent(url).includes(`name eq '${name}'`);

const Get = jest.fn(async (url) => {
    if (url.startsWith('tag/count?')) {
        const value = repositoryTags.filter((tag) => asksFor(url, tag)).length;

        return { statusCode: 200, body: { value } };
    }
    if (url === 'tag') {
        return { statusCode: 200, body: repositoryTags.map((name) => ({ name })) };
    }
    if (url.startsWith('app/full?')) {
        const body = Object.entries(appTags)
            .filter(([, tags]) => tags.some((tag) => asksFor(url, tag)))
            .map(([id]) => ({ id, name: id }));

        return { statusCode: 200, body };
    }

    return { statusCode: 200, body: { value: 0 } };
});
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: jest.fn(() => ({ Get })),
}));

// An app without sheets, which is all remove-sheet-icons needs to have processed it.
jest.unstable_mockModule('../qseow-enigma.js', () => ({
    setupEnigmaConnection: jest.fn(() => ({ url: 'wss://sense.example.com' })),
}));
jest.unstable_mockModule('enigma.js', () => ({
    default: {
        create: jest.fn(() => ({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '12.0.0' }),
                openDoc: jest.fn().mockResolvedValue({
                    getAppLayout: jest.fn().mockResolvedValue({ qTitle: 'An app' }),
                    createSessionObject: jest.fn().mockResolvedValue({
                        getLayout: jest.fn().mockResolvedValue({ qAppObjectList: { qItems: [] } }),
                    }),
                    doSave: jest.fn().mockResolvedValue(true),
                }),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        })),
    },
}));

const { logger } = await import('../../../globals.js');
const { qseowCreateThumbnails } = await import('../qseow-create-thumbnails.js');
const { qseowRemoveSheetIcons } = await import('../qseow-remove-sheet-icons.js');
const { resolveQseowAppSelection } = await import('../qseow-app-selection.js');
const { runCommand } = await import('../../commands/run-command.js');
const { beginJsonRun, resetJsonRun } = await import('../../util/run-report-json.js');

const COMMANDS = {
    'qseow create-sheet-thumbnails': qseowCreateThumbnails,
    'qseow remove-sheet-icons': qseowRemoveSheetIcons,
};

const EACH_RUN = Object.keys(COMMANDS).flatMap((command) => [
    [command, 'real run', false],
    [command, 'dry run', true],
]);

/**
 * Everything logged at one level.
 *
 * @param {string} level - The level.
 *
 * @returns {string} The lines.
 */
const logged = (level) => logger[level].mock.calls.map(([line]) => String(line)).join('\n');

/**
 * Runs one of the two commands the way the CLI does, with the JSON report on.
 *
 * @param {string} command - The command to run, as `COMMANDS` names it.
 * @param {object} options - Options to add to the ones every run needs.
 *
 * @returns {Promise<{exitCode: number, selected: string[]|undefined, report: object}>} The exit
 *     code, the apps the run set out to work on and the final JSON document.
 */
const run = async (command, options) => {
    const documents = [];
    beginJsonRun({
        command,
        dryRun: options.dryRun,
        write: (text) =>
            documents.push(
                ...text
                    .split('\n')
                    .filter(Boolean)
                    .map((line) => JSON.parse(line))
            ),
    });

    await runCommand('TEST', () =>
        COMMANDS[command]({
            host: 'sense.example.com',
            logonuserdir: 'ACME',
            logonuserid: 'test-user',
            logonpwd: 'test-password',
            contentlibrary: 'test-library',
            includesheetpart: '1',
            loglevel: 'info',
            appid: [],
            ...options,
        })
    );

    return {
        exitCode: process.exitCode ?? 0,
        selected: documents.find(({ type }) => type === 'run.start')?.appIds,
        report: documents.find(({ type }) => type === 'run.done'),
    };
};

let exitCodeBefore;

beforeEach(() => {
    jest.clearAllMocks();
    exitCodeBefore = process.exitCode;
    process.exitCode = undefined;
    repositoryTags = ['Sales', 'Finance', 'Unused', 'Nightly thumbnails'];
    appTags = {
        'app-a': ['Sales'],
        'app-b': ['Sales', 'Finance'],
        'app-c': ['Finance'],
        'app-d': ['Nightly thumbnails'],
    };
});

afterEach(() => {
    resetJsonRun();
    process.exitCode = exitCodeBefore;
});

describe('resolveQseowAppSelection', () => {
    test('looks each tag up on its own, and never by the option itself', async () => {
        const selection = await resolveQseowAppSelection(
            { appid: ['app-z'], qliksensetag: ['not read'] },
            ['Sales', 'Finance']
        );

        expect(Get.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([
            "app/full?filter=(tags.name eq 'Sales')",
            "app/full?filter=(tags.name eq 'Finance')",
        ]);
        expect(selection).toEqual({
            appIds: ['app-z', 'app-a', 'app-b', 'app-b', 'app-c'],
            namedAppIds: ['app-z'],
            selectorAppIds: ['app-a', 'app-b', 'app-b', 'app-c'],
            selector: {
                option: 'qliksensetag',
                value: 'Sales,Finance',
                values: [
                    { value: 'Sales', apps: 2 },
                    { value: 'Finance', apps: 2 },
                ],
            },
        });
    });

    test('no tags: the named apps, no selector, and QRS is not asked', async () => {
        await expect(resolveQseowAppSelection({ appid: ['app-z'] }, [])).resolves.toEqual({
            appIds: ['app-z'],
            namedAppIds: ['app-z'],
            selectorAppIds: [],
            selector: null,
        });
        expect(Get).not.toHaveBeenCalled();
    });
});

describe.each(EACH_RUN)('%s, %s', (command, _mode, dryRun) => {
    test.each([
        ['one tag', ['Sales'], ['app-a', 'app-b']],
        ['one tag as a plain string', 'Sales', ['app-a', 'app-b']],
        ['a tag with a space in its name', ['Nightly thumbnails'], ['app-d']],
        ['several tags', ['Sales', 'Finance'], ['app-a', 'app-b', 'app-c']],
        ['several tags in one value', ['Sales,Finance'], ['app-a', 'app-b', 'app-c']],
        ['a tag given twice', ['Sales', 'Sales'], ['app-a', 'app-b']],
        ['a blank value next to a tag', ['', 'Sales'], ['app-a', 'app-b']],
    ])('%s', async (_case, qliksensetag, expected) => {
        const { exitCode, selected } = await run(command, { dryRun, qliksensetag });

        expect(exitCode).toBe(0);
        expect(selected).toEqual(expected);
    });

    test('a tag with a comma in its name selects its own apps, and not those of its parts', async () => {
        repositoryTags.push('Sales,Finance');
        appTags['app-e'] = ['Sales,Finance'];

        const { exitCode, selected, report } = await run(command, {
            dryRun,
            qliksensetag: ['Sales,Finance'],
        });

        expect(exitCode).toBe(0);
        expect(selected).toEqual(['app-e']);
        expect(report.selection.selector).toEqual({
            option: 'qliksensetag',
            value: 'Sales,Finance',
            values: [{ value: 'Sales,Finance', apps: 1 }],
        });
    });

    test('an app with two of the tags, or also named by --appid, is processed once', async () => {
        const { exitCode, selected, report } = await run(command, {
            dryRun,
            appid: ['app-c', 'app-z'],
            qliksensetag: ['Sales', 'Finance'],
        });

        expect(exitCode).toBe(0);
        expect(selected).toEqual(['app-c', 'app-z', 'app-a', 'app-b']);
        expect(report.selection).toEqual({
            named: 2,
            fromSelector: 3,
            total: 4,
            selector: {
                option: 'qliksensetag',
                value: 'Sales,Finance',
                values: [
                    { value: 'Sales', apps: 2 },
                    { value: 'Finance', apps: 2 },
                ],
            },
        });
    });

    test('a tag that no app carries does not stop the run, and is named', async () => {
        const { exitCode, selected, report } = await run(command, {
            dryRun,
            qliksensetag: ['Unused', 'Sales'],
        });

        expect(exitCode).toBe(0);
        expect(selected).toEqual(['app-a', 'app-b']);
        expect(report.selection.selector.values).toEqual([
            { value: 'Unused', apps: 0 },
            { value: 'Sales', apps: 2 },
        ]);
        expect(logged(dryRun ? 'info' : 'warn')).toMatch(
            /NO MATCH.*--qliksensetag "Unused" matched no app/
        );
    });

    test('only tags that no app carries: no apps to process, and no other message', async () => {
        const { exitCode, report } = await run(command, { dryRun, qliksensetag: ['Unused'] });

        expect(exitCode).toBe(1);
        expect(report.apps).toEqual([]);
        expect(logged('error')).toContain('No apps to process');
        expect(logged('info') + logged('warn')).not.toContain('NO MATCH');
    });

    test('every tag that does not exist is named, before any app is opened', async () => {
        const { exitCode, selected, report } = await run(command, {
            dryRun,
            appid: ['app-z'],
            qliksensetag: ['Slaes', 'Sales', 'Finace'],
        });

        expect(exitCode).toBe(1);
        expect(selected).toBeUndefined();
        expect(report.outcome).toBe('not-started');
        expect(report.error.message).toBe(
            'App tags not found in the Qlik Sense repository: --qliksensetag "Slaes", --qliksensetag "Finace"'
        );
        expect(Get.mock.calls.some(([url]) => url.startsWith('app/full'))).toBe(false);
    });

    test.each([
        ['empty', ''],
        ['spaces', '  '],
        ['an empty list', []],
        ['not given', undefined],
    ])('a --qliksensetag that is %s is no tag at all', async (_shape, qliksensetag) => {
        const { exitCode, selected, report } = await run(command, {
            dryRun,
            qliksensetag,
            appid: ['app-z'],
        });

        expect(exitCode).toBe(0);
        expect(selected).toEqual(['app-z']);
        expect(report.selection.selector).toBeNull();
    });
});
