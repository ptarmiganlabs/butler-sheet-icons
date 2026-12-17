import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// The sheet-tag pre-flight as qseowCreateThumbnails runs it (issue #1099): a tag that does not
// exist refuses the run before the app list is read and before any app is planned or processed,
// on a real run and on a dry run alike. The pre-flight itself is real here; only QRS is faked.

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

jest.unstable_mockModule('../qseow-qrs.js', () => ({
    setupQseowQrsConnection: jest.fn().mockReturnValue({ hostname: 'sense.example.com' }),
}));

// The repository's tags. Every qrs-interact instance the worker builds answers from this list:
// the pre-flight's tag counts and tag list, and the plan facts' counts (always zero here).
let repositoryTags = [];
const qrsGet = jest.fn(async (url) => {
    if (url.startsWith('tag/count?filter=')) {
        const filter = decodeURIComponent(url.slice('tag/count?filter='.length));
        const name = filter.slice("(name eq '".length, -"')".length);
        return { statusCode: 200, body: { value: repositoryTags.includes(name) ? 1 : 0 } };
    }
    if (url === 'tag') {
        return { statusCode: 200, body: repositoryTags.map((name) => ({ name })) };
    }
    if (url.includes('/count?filter=')) {
        return { statusCode: 200, body: { value: 0 } };
    }
    throw new Error(`unexpected QRS call: ${url}`);
});
jest.unstable_mockModule('qrs-interact', () => ({
    default: jest.fn().mockImplementation(() => ({ Get: qrsGet })),
}));

const listAppsByTag = jest.fn().mockResolvedValue([{ id: 'tagged-app', name: 'Tagged' }]);
jest.unstable_mockModule('../qseow-app-lookup.js', () => ({ listAppsByTag }));

jest.unstable_mockModule('../qseow-process-app.js', () => ({
    qseowProcessApp: jest.fn().mockResolvedValue(true),
}));

jest.unstable_mockModule('../qseow-plan-app.js', () => ({
    qseowPlanApp: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule('../../util/redact-secrets.js', () => ({
    redactOptions: jest.fn((o) => o),
    redactValue: jest.fn((value) => value),
    redactSensitivePatterns: jest.fn((text) => text),
}));

const runOverApps = jest.fn();
jest.unstable_mockModule('../../util/run-over-apps.js', () => ({ runOverApps }));

const { logger } = await import('../../../globals.js');
const { qseowCreateThumbnails } = await import('../qseow-create-thumbnails.js');
const { qseowVerifyContentLibraryExists } = await import('../qseow-contentlibrary.js');
const { beginJsonRun, emitJsonRunReportOnce, resetJsonRun } =
    await import('../../util/run-report-json.js');

const OPTIONS = {
    host: 'sense.example.com',
    logonuserdir: 'ACME',
    logonuserid: 'test-user',
    logonpwd: 'test-password',
    contentlibrary: 'test-library',
    appid: ['test-app-id'],
    includesheetpart: '1',
    loglevel: 'info',
};

/**
 * Everything logged at error level, joined for substring assertions.
 *
 * @returns {string} The lines, newline separated.
 */
const errorLog = () => logger.error.mock.calls.map((call) => String(call[0])).join('\n');

/**
 * The tag-count URLs QRS was asked for.
 *
 * @returns {string[]} The URLs, in order.
 */
const tagCountCalls = () =>
    qrsGet.mock.calls.map((call) => call[0]).filter((url) => url.startsWith('tag/count'));

beforeEach(() => {
    jest.clearAllMocks();
    repositoryTags = ['Secret', 'Draft'];
    runOverApps.mockResolvedValue(true);
});

afterEach(() => {
    resetJsonRun();
});

describe('qseowCreateThumbnails sheet-tag pre-flight (issue #1099)', () => {
    test('refuses a blur tag that does not exist before any app is touched', async () => {
        await expect(qseowCreateThumbnails({ ...OPTIONS, blurSheetTag: ['Secrte'] })).resolves.toBe(
            false
        );

        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain(
            '--blur-sheet-tag names a tag that does not exist in the Qlik Sense repository: "Secrte"'
        );
        expect(errorLog()).toContain(
            'Sheet tag not found in the Qlik Sense repository: --blur-sheet-tag "Secrte"'
        );
    });

    test('reports the refusal in the JSON run report as not started, naming the tag', async () => {
        // The real JSON report module, as `--outputformat json` drives it: the command starts the
        // JSON run, the worker returns false, and runCommand ends it with exit code 1.
        const lines = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => lines.push(text),
        });

        await expect(qseowCreateThumbnails({ ...OPTIONS, blurSheetTag: ['Secrte'] })).resolves.toBe(
            false
        );
        expect(emitJsonRunReportOnce({ exitCode: 1 })).toBe(true);

        const report = JSON.parse(lines.join(''));
        expect(report).toMatchObject({
            type: 'run.done',
            outcome: 'not-started',
            exitCode: 1,
            appsAttempted: 0,
            error: {
                message:
                    'Sheet tag not found in the Qlik Sense repository: --blur-sheet-tag "Secrte"',
            },
        });
    });

    test('refuses before the app list is read', async () => {
        await qseowCreateThumbnails({
            ...OPTIONS,
            qliksensetag: ['Monthly'],
            blurSheetTag: ['Secrte'],
        });

        expect(listAppsByTag).not.toHaveBeenCalled();
    });

    test('refuses the same way on a dry run, which plans no app', async () => {
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, dryRun: true, blurSheetTag: ['Secrte'] })
        ).resolves.toBe(false);

        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain('--blur-sheet-tag "Secrte"');
    });

    test('refuses an exclude tag that does not exist', async () => {
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, excludeSheetTag: ['Drfat'] })
        ).resolves.toBe(false);

        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain('--exclude-sheet-tag "Drfat"');
    });

    test('runs when every tag exists, whether or not any sheet carries it', async () => {
        await expect(
            qseowCreateThumbnails({
                ...OPTIONS,
                blurSheetTag: ['Secret'],
                excludeSheetTag: ['Draft'],
            })
        ).resolves.toBe(true);

        expect(runOverApps).toHaveBeenCalledTimes(1);
        expect(tagCountCalls()).toHaveLength(2);
    });

    test('runs a dry run when every tag exists', async () => {
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, dryRun: true, blurSheetTag: ['Secret'] })
        ).resolves.toBe(true);

        expect(runOverApps).toHaveBeenCalledTimes(1);
    });

    test('asks QRS about no tag when neither option names one', async () => {
        await qseowCreateThumbnails({ ...OPTIONS, blurSheetTag: '', excludeSheetTag: [''] });

        expect(tagCountCalls()).toEqual([]);
        expect(runOverApps).toHaveBeenCalledTimes(1);
    });

    test('checks nothing about tags once the content library is missing', async () => {
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false);

        await expect(qseowCreateThumbnails({ ...OPTIONS, blurSheetTag: ['Secrte'] })).resolves.toBe(
            false
        );

        expect(tagCountCalls()).toEqual([]);
    });
});
