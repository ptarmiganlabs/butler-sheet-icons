import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// The tag pre-flight as qseowCreateThumbnails runs it, for the sheet tags (issue #1099) and for
// --qliksensetag (issue #1286): a tag that does not exist refuses the run before the app list is
// read and before any app is planned or processed, on a real run and on a dry run alike. The
// pre-flight itself is real here; only QRS is faked.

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
        // The filter is `(name eq '<escaped tag>')`; undo the escaping qrsFilterValue applies.
        const name = filter
            .slice("(name eq '".length, -"')".length)
            .replace(/\\'/g, "'")
            .replace(/\\\\/g, '\\');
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

describe('qseowCreateThumbnails --qliksensetag pre-flight (issue #1286)', () => {
    beforeEach(() => {
        repositoryTags = ['Monthly', "Q1'25"];
    });

    test('refuses a tag that does not exist, even with --appid naming apps to process', async () => {
        // The breaking case: before 6.0 this run processed the --appid apps and the tag silently
        // added nothing.
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, appid: ['test-app-id'], qliksensetag: 'Montly' })
        ).resolves.toBe(false);

        expect(listAppsByTag).not.toHaveBeenCalled();
        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain(
            '--qliksensetag names a tag that does not exist in the Qlik Sense repository: "Montly"'
        );
        expect(errorLog()).toContain(
            'App tag not found in the Qlik Sense repository: --qliksensetag "Montly"'
        );
    });

    test('refuses it without --appid too, rather than stopping with "No apps to process"', async () => {
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, appid: undefined, qliksensetag: 'Montly' })
        ).resolves.toBe(false);

        // The empty-selection stop lives in runOverApps; a refusal never gets that far.
        expect(listAppsByTag).not.toHaveBeenCalled();
        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain('--qliksensetag "Montly"');
    });

    test('reports the refusal in the JSON run report as not started, naming the tag', async () => {
        const lines = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => lines.push(text),
        });

        await expect(qseowCreateThumbnails({ ...OPTIONS, qliksensetag: 'Montly' })).resolves.toBe(
            false
        );
        expect(emitJsonRunReportOnce({ exitCode: 1 })).toBe(true);

        expect(JSON.parse(lines.join(''))).toMatchObject({
            type: 'run.done',
            outcome: 'not-started',
            exitCode: 1,
            appsAttempted: 0,
            error: {
                message: 'App tag not found in the Qlik Sense repository: --qliksensetag "Montly"',
            },
        });
    });

    test('refuses the same way on a dry run, which plans no app', async () => {
        await expect(
            qseowCreateThumbnails({ ...OPTIONS, dryRun: true, qliksensetag: 'Montly' })
        ).resolves.toBe(false);

        expect(runOverApps).not.toHaveBeenCalled();
        expect(errorLog()).toContain('--qliksensetag "Montly"');
    });

    test('runs when the tag exists, then reads the apps carrying it', async () => {
        await expect(qseowCreateThumbnails({ ...OPTIONS, qliksensetag: "Q1'25" })).resolves.toBe(
            true
        );

        expect(tagCountCalls()).toEqual([
            `tag/count?filter=${encodeURIComponent("(name eq 'Q1\\'25')")}`,
        ]);
        expect(listAppsByTag).toHaveBeenCalledTimes(1);
        expect(runOverApps.mock.calls[0][0]).toEqual(['test-app-id', 'tagged-app']);
    });

    test('checks the sheet tags first, and the app tag only once they exist', async () => {
        await qseowCreateThumbnails({
            ...OPTIONS,
            qliksensetag: 'Montly',
            blurSheetTag: ['Secrte'],
        });

        expect(errorLog()).toContain('--blur-sheet-tag "Secrte"');
        expect(tagCountCalls()).toHaveLength(1);
    });

    test('reads a blank tag as no tag: no count, no lookup, no refusal', async () => {
        // What the wizard passes through when a tag is cleared to spaces, as "none".
        await expect(qseowCreateThumbnails({ ...OPTIONS, qliksensetag: '   ' })).resolves.toBe(
            true
        );

        expect(tagCountCalls()).toEqual([]);
        expect(listAppsByTag).not.toHaveBeenCalled();
        expect(runOverApps.mock.calls[0][0]).toEqual(['test-app-id']);
    });
});
