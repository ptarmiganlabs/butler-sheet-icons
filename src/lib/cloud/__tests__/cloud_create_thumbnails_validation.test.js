import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// Only the --includesheetpart validation is under test here. The connection test that comes
// straight after it is mocked to throw, so a value that passes validation stops there instead
// of reaching the tenant.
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
    qscloudTestConnection: jest.fn(() => {
        throw new Error('PAST_VALIDATION');
    }),
}));

jest.unstable_mockModule('../cloud-repo.js', () => ({ default: jest.fn() }));

jest.unstable_mockModule('../process-cloud-app.js', () => ({
    processCloudApp: jest.fn().mockResolvedValue(true),
}));

jest.unstable_mockModule('../../util/redact-secrets.js', () => ({
    redactOptions: jest.fn((o) => o),
    // The JSON run report redacts with these (issue #1090).
    redactValue: jest.fn((value) => value),
    redactSensitivePatterns: jest.fn((text) => text),
}));

const { logger } = await import('../../../globals.js');
const { qscloudCreateThumbnails } = await import('../cloud-create-thumbnails.js');
const { qscloudTestConnection } = await import('../cloud-test-connection.js');

const INVALID = 'Invalid --includesheetpart paramater';

/**
 * Runs the function with the given sheet-part value and reports whether the
 * --includesheetpart validation rejected it.
 *
 * The outcome is observable through the log rather than through a rejection, because the
 * function catches everything. Only this one check is of interest.
 *
 * @param {string|number|undefined} includesheetpart - Value to validate.
 *
 * @returns {Promise<boolean>} True when the value was rejected by this validation.
 */
async function rejectedByValidation(includesheetpart) {
    const options = {
        includesheetpart,
        loglevel: 'info',
        logLevel: 'info',
        tenanturl: 'test.eu.qlikcloud.com',
        apikey: 'test-key',
    };
    await qscloudCreateThumbnails(options, {}).catch(() => undefined);

    return logger.error.mock.calls.some((call) => String(call[0]).includes(INVALID));
}

describe('cloud-create-thumbnails.js — includesheetpart validation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test.each(['1', '2', '4'])('accepts the string "%s"', async (value) => {
        expect(await rejectedByValidation(value)).toBe(false);
    });

    // The numeric forms were previously accepted by explicit `!== 1 && !== 2 ...` comparisons.
    // Normalising with String() has to keep accepting them, or programmatic callers break.
    test.each([1, 2, 4])('still accepts the number %s after normalisation', async (value) => {
        expect(await rejectedByValidation(value)).toBe(false);
    });

    // '3' is valid for QSEoW but not for QS Cloud, which has no sheet part 3. The two
    // validators deliberately accept different sets.
    test.each(['3', 3, '5', 'abc', '', 0, undefined])('rejects %p', async (value) => {
        expect(await rejectedByValidation(value)).toBe(true);
    });
});

// Both tag options are registered for the qscloud command but no Cloud code has ever read them:
// Qlik Sense Cloud has no way to tag an individual sheet. They used to pass silently, so an
// operator could believe a rule was in force that never was. See issue #840.
describe('cloud-create-thumbnails.js — sheet tag options are unsupported on QS Cloud', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    /**
     * Runs the function with the given options and returns everything logged as a warning.
     *
     * @param {object} overrides - Option values to add to a minimal valid set.
     *
     * @returns {Promise<string>} All warning messages, newline-joined.
     */
    async function warningsFor(overrides) {
        await qscloudCreateThumbnails(
            {
                includesheetpart: '1',
                loglevel: 'info',
                tenanturl: 'test.eu.qlikcloud.com',
                apikey: 'test-key',
                ...overrides,
            },
            {}
        ).catch(() => undefined);

        return logger.warn.mock.calls.map((call) => String(call[0])).join('\n');
    }

    test.each([
        ['--exclude-sheet-tag', 'excludeSheetTag'],
        ['--blur-sheet-tag', 'blurSheetTag'],
    ])('warns that %s is ignored', async (flag, optionKey) => {
        const warned = await warningsFor({ [optionKey]: ['some-tag'] });

        expect(warned).toContain(`${flag} is not supported for Qlik Sense Cloud`);
    });

    test('accepts a bare string as well as an array', async () => {
        const warned = await warningsFor({ blurSheetTag: 'some-tag' });

        expect(warned).toContain('--blur-sheet-tag is not supported');
    });

    test.each([
        ['the options are absent', {}],
        ['an empty environment variable yields a blank entry', { blurSheetTag: [''] }],
        ['an empty array is passed', { blurSheetTag: [], excludeSheetTag: [] }],
    ])('stays silent when %s', async (_label, overrides) => {
        const warned = await warningsFor(overrides);

        expect(warned).not.toContain('not supported for Qlik Sense Cloud');
    });
});

// Until 6.0.0 Cloud warned about logon credentials alongside --skip-login, dropped them and went
// on. It refuses them now, before anything connects, as the QSEoW twin always has (issue #1198).
describe('cloud-create-thumbnails.js — logon credentials alongside --skip-login', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    /**
     * Runs the function with --skip-login and the given options.
     *
     * @param {object} overrides - Option values to add to a minimal valid set.
     *
     * @returns {Promise<{result: unknown, errors: string, warnings: string}>} What it returned,
     *     and everything logged at error and warn level, each newline-joined.
     */
    async function runWithSkipLogin(overrides) {
        const result = await qscloudCreateThumbnails(
            {
                includesheetpart: '1',
                loglevel: 'info',
                tenanturl: 'test.eu.qlikcloud.com',
                apikey: 'test-key',
                skipLogin: true,
                ...overrides,
            },
            {}
        );
        const joined = (fn) => fn.mock.calls.map((call) => String(call[0])).join('\n');

        return { result, errors: joined(logger.error), warnings: joined(logger.warn) };
    }

    test.each([
        [
            'both',
            { logonuserid: 'user@acme.com', logonpwd: 'secret' },
            ['--logonuserid', '--logonpwd'],
        ],
        ['the user only', { logonuserid: 'user@acme.com' }, ['--logonuserid']],
        ['the password only', { logonpwd: 'secret' }, ['--logonpwd']],
    ])('refuses the run before it connects, with %s set', async (_label, given, flags) => {
        const { result, errors, warnings } = await runWithSkipLogin(given);

        expect(result).toBe(false);
        expect(qscloudTestConnection).not.toHaveBeenCalled();
        expect(errors).toContain(
            'CLOUD: --skip-login is set, so nothing is typed into a login page'
        );
        for (const flag of flags) {
            expect(errors).toContain(flag);
        }
        expect(warnings).not.toContain('ignored');
    });

    test('refuses a dry run too', async () => {
        const { result, errors } = await runWithSkipLogin({ dryRun: true, logonpwd: 'secret' });

        expect(result).toBe(false);
        expect(qscloudTestConnection).not.toHaveBeenCalled();
        expect(errors).toContain('--logonpwd (BSI_QSCLOUD_CST_LOGON_PWD)');
    });

    test.each(['hunter2', 'pass word with spaces'])(
        'never logs the password it refused (%j)',
        async (password) => {
            const { errors, warnings } = await runWithSkipLogin({ logonpwd: password });

            expect(errors).toContain('--logonpwd');
            expect(errors).not.toContain(password);
            expect(warnings).not.toContain(password);
        }
    );

    test('goes on to connect when the credentials are blank', async () => {
        // A bare BSI_QSCLOUD_CST_LOGON_PWD= line means unset throughout this codebase.
        const { errors } = await runWithSkipLogin({ logonuserid: '', logonpwd: '   ' });

        expect(qscloudTestConnection).toHaveBeenCalledTimes(1);
        expect(errors).not.toContain('--skip-login is set');
    });
});
