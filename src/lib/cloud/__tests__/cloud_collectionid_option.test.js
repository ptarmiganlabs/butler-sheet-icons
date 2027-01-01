import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// What `--collectionid` means, checked through both commands that take it, with the real app
// loop, run report and JSON report (issue #1291). Only the tenant, the engine and the per-app
// work of create-sheet-thumbnails are faked.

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
}));

jest.unstable_mockModule('../cloud-test-connection.js', () => ({
    qscloudTestConnection: jest.fn().mockResolvedValue(true),
}));

const Get = jest.fn();
jest.unstable_mockModule('../cloud-repo.js', () => ({
    default: jest.fn(function QlikSaasMock() {
        this.Get = Get;
    }),
}));

jest.unstable_mockModule('../process-cloud-app.js', () => ({
    processCloudApp: jest.fn().mockResolvedValue(undefined),
}));
jest.unstable_mockModule('../cloud-plan-app.js', () => ({
    cloudPlanApp: jest.fn().mockResolvedValue(undefined),
}));

// An app without sheets, which is all remove-sheet-icons needs to have processed it.
jest.unstable_mockModule('../cloud-enigma.js', () => ({
    setupEnigmaConnection: jest.fn().mockReturnValue({ url: 'wss://tenant.eu.qlikcloud.com' }),
}));
jest.unstable_mockModule('enigma.js', () => ({
    default: {
        create: jest.fn(() => ({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '12.0.0' }),
                openDoc: jest.fn().mockResolvedValue({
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
const { qscloudCreateThumbnails } = await import('../cloud-create-thumbnails.js');
const { qscloudRemoveSheetIcons } = await import('../cloud-remove-sheet-icons.js');
const { resolveCloudAppSelection } = await import('../cloud-app-selection.js');
const { runCommand } = await import('../../commands/run-command.js');
const { beginJsonRun, resetJsonRun } = await import('../../util/run-report-json.js');

const COMMANDS = {
    'qscloud create-sheet-thumbnails': qscloudCreateThumbnails,
    'qscloud remove-sheet-icons': qscloudRemoveSheetIcons,
};

const EACH_RUN = Object.keys(COMMANDS).flatMap((command) => [
    [command, 'real run', false],
    [command, 'dry run', true],
]);

/**
 * Runs one of the two commands the way the CLI does, with the JSON report on.
 *
 * @param {string} command - The command to run, as `COMMANDS` names it.
 * @param {object} options - Options to add to the ones every run needs.
 *
 * @returns {Promise<{exitCode: number, selected: string[]|undefined, report: object, errors: string}>}
 *     The exit code, the apps the run set out to work on, the final JSON document and everything
 *     logged at error level.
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
            tenanturl: 'tenant.eu.qlikcloud.com',
            apikey: 'api-key',
            logonuserid: 'test-user',
            logonpwd: 'test-password',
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
        errors: logger.error.mock.calls.map(([line]) => String(line)).join('\n'),
    };
};

let exitCodeBefore;

beforeEach(() => {
    jest.clearAllMocks();
    exitCodeBefore = process.exitCode;
    process.exitCode = undefined;
    Get.mockReset();
    Get.mockImplementation(async (path) =>
        path === 'collections' ? [{ id: 'collection-1', name: 'Finance' }] : []
    );
});

afterEach(() => {
    resetJsonRun();
    process.exitCode = exitCodeBefore;
});

test('the refusal keeps the error it rewords as its cause', async () => {
    await expect(
        resolveCloudAppSelection({ Get }, { appid: [], collectionid: 'col-999' })
    ).rejects.toMatchObject({
        name: 'CloudError',
        cause: { message: "Collection 'col-999' does not exist", code: 'COLLECTION_NOT_FOUND' },
    });
});

describe.each(EACH_RUN)('%s, %s', (command, _mode, dryRun) => {
    describe.each([
        ['empty', ''],
        ['a space', ' '],
        ['several spaces', '   '],
        ['an empty list', []],
        ['a list of blanks', ['', ' ']],
        ['a tab', '\t'],
        ['not given', undefined],
    ])('with a --collectionid that is %s', (_shape, collectionid) => {
        test('the apps named by --appid are processed', async () => {
            const { exitCode, selected, report } = await run(command, {
                dryRun,
                collectionid,
                appid: ['app-a'],
            });

            expect(exitCode).toBe(0);
            expect(selected).toEqual(['app-a']);
            expect(report.selection.selector).toBeNull();
            expect(report.error).toBeNull();
            expect(Get).not.toHaveBeenCalledWith('collections');
        });

        test('a run without --appid has no apps to process', async () => {
            const { exitCode, report, errors } = await run(command, { dryRun, collectionid });

            expect(exitCode).toBe(1);
            expect(report.apps).toEqual([]);
            expect(report.selection.selector).toBeNull();
            expect(errors).toContain('No apps to process');
            expect(errors).not.toContain('does not exist');
            expect(Get).not.toHaveBeenCalledWith('collections');
        });
    });

    test('a collection that is not on the tenant is refused by naming --collectionid', async () => {
        const message =
            "Collection 'col-999' does not exist on the Qlik Sense Cloud tenant. Check the --collectionid option.";

        const { exitCode, report, errors } = await run(command, {
            dryRun,
            collectionid: 'col-999',
            appid: ['app-a'],
        });

        expect(exitCode).toBe(1);
        expect(report.outcome).toBe('not-started');
        expect(report.error).toEqual({ message });
        expect(report.apps).toEqual([]);
        // Logged once: the original error is the cause, and is not repeated after the message.
        expect(errors.endsWith(`: ${message}`)).toBe(true);
        expect(errors).not.toContain('caused by');
    });

    describe('with several collections (issue #1093)', () => {
        /** The apps of each collection. `app-b` is in two of them. */
        const COLLECTIONS = { 'col-1': ['app-a', 'app-b'], 'col-2': ['app-b', 'app-c'], empty: [] };

        beforeEach(() => {
            Get.mockImplementation(async (path) =>
                path === 'collections'
                    ? Object.keys(COLLECTIONS).map((id) => ({ id }))
                    : (COLLECTIONS[path.split('/')[1]] ?? []).map((id) => ({
                          resourceType: 'app',
                          resourceAttributes: { id, name: id },
                      }))
            );
        });

        test('an app in two of them, or also named by --appid, is processed once', async () => {
            const { exitCode, selected, report } = await run(command, {
                dryRun,
                collectionid: ['col-1', 'col-2', 'col-1'],
                appid: ['app-c', 'app-d'],
            });

            expect(exitCode).toBe(0);
            expect(selected).toEqual(['app-c', 'app-d', 'app-a', 'app-b']);
            expect(report.selection).toEqual({
                named: 2,
                fromSelector: 3,
                total: 4,
                selector: {
                    option: 'collectionid',
                    value: 'col-1,col-2',
                    values: [
                        { value: 'col-1', apps: 2 },
                        { value: 'col-2', apps: 2 },
                    ],
                },
            });
        });

        test('one without apps does not stop the run, and the report says which', async () => {
            const { exitCode, selected, report } = await run(command, {
                dryRun,
                collectionid: ['empty', 'col-1'],
            });

            expect(exitCode).toBe(0);
            expect(selected).toEqual(['app-a', 'app-b']);
            expect(report.selection.selector.values).toEqual([
                { value: 'empty', apps: 0 },
                { value: 'col-1', apps: 2 },
            ]);
        });

        test('every one that is not on the tenant is named, before any app is opened', async () => {
            const { exitCode, report } = await run(command, {
                dryRun,
                collectionid: ['col-8', 'col-1', 'col-9'],
            });

            expect(exitCode).toBe(1);
            expect(report.outcome).toBe('not-started');
            expect(report.apps).toEqual([]);
            expect(report.error.message).toBe(
                "Collections 'col-8', 'col-9' do not exist on the Qlik Sense Cloud tenant. Check the --collectionid option."
            );
        });
    });

    // These say nothing about the option, so pointing at it would send the operator the wrong way.
    test.each([
        [
            'fails to answer',
            async () => {
                throw Object.assign(new Error('Request failed with status code 502'), {
                    code: 'ERR_BAD_RESPONSE',
                });
            },
            'Request failed with status code 502',
        ],
        [
            'answers with something other than a list',
            async () => '<html></html>',
            'Qlik Sense Cloud returned an unusable response for "collections": expected a list, got string',
        ],
    ])('a tenant that %s is reported as itself', async (_case, answer, message) => {
        Get.mockImplementation(answer);

        const { exitCode, report } = await run(command, { dryRun, collectionid: 'collection-1' });

        expect(exitCode).toBe(1);
        expect(report.error).toEqual({ message });
    });
});
