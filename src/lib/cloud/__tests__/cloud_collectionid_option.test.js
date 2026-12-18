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

describe.each(EACH_RUN)('%s, %s', (command, _mode, dryRun) => {
    describe.each([
        ['empty', ''],
        ['a space', ' '],
        ['several spaces', '   '],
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
});
