import { jest, describe, test, expect, beforeEach } from '@jest/globals';

import {
    checkLoginCredentials,
    checkQseowLoginMethod,
    QSEOW_LOGIN_METHODS,
    describeCredentials,
    suppliedCredentials,
    QSEOW_LOGON_CREDENTIALS,
    CLOUD_LOGON_CREDENTIALS,
} from '../login-credentials.js';

/** Stands in for QseowError / CloudError, so the tests can assert the platform class is used. */
class TestError extends Error {}

const logger = { warn: jest.fn() };

/**
 * Runs the check with defaults for everything a test does not care about.
 *
 * @param {object} options - The options bag under test.
 * @param {object} [overrides] - Fields to merge over the defaults.
 *
 * @returns {void}
 */
const check = (options, overrides = {}) =>
    checkLoginCredentials(options, {
        credentials: QSEOW_LOGON_CREDENTIALS,
        onConflict: 'reject',
        logPrefix: 'QSEOW',
        ErrorClass: TestError,
        logger,
        ...overrides,
    });

const ALL_QSEOW = { logonuserdir: 'ACME', logonuserid: 'goran', logonpwd: 'secret' };

beforeEach(() => {
    logger.warn.mockClear();
});

describe('without --skip-login', () => {
    test('passes when every credential is given', () => {
        expect(() => check({ ...ALL_QSEOW })).not.toThrow();
    });

    test('treats an explicit skipLogin: false the same as an absent one', () => {
        expect(() => check({ ...ALL_QSEOW, skipLogin: false })).not.toThrow();
    });

    test('refuses a missing credential, naming the flag and its variable', () => {
        const { logonpwd: _dropped, ...withoutPassword } = ALL_QSEOW;

        expect(() => check(withoutPassword)).toThrow(TestError);
        expect(() => check(withoutPassword)).toThrow('--logonpwd (BSI_QSEOW_CST_LOGON_PWD)');
    });

    test('names every missing credential at once, not the first one only', () => {
        let message = '';
        try {
            check({});
        } catch (err) {
            message = err.message;
        }

        for (const { flag, envVar } of QSEOW_LOGON_CREDENTIALS) {
            expect(message).toContain(`${flag} (${envVar})`);
        }
    });

    test('points at --skip-login as the alternative', () => {
        expect(() => check({})).toThrow('--skip-login');
    });

    // A bare `BSI_..._LOGON_PWD=` line in a unit file means unset throughout this codebase.
    test.each(['', '   '])('counts a blank value (%j) as missing', (blank) => {
        expect(() => check({ ...ALL_QSEOW, logonpwd: blank })).toThrow('--logonpwd');
    });

    test('never prints a credential value', () => {
        // Asserted on the throw itself: a catch-block assertion passes without running at all if
        // the check ever stops throwing, which is the regression this has to catch.
        const attempt = () => check({ logonuserdir: 'ACME', logonuserid: 'goran' });

        expect(attempt).toThrow('--logonpwd');
        expect(attempt).not.toThrow(/ACME|goran/);
    });
});

describe('with --skip-login and no credentials', () => {
    test.each(['reject', 'warn'])('passes quietly when %s is the conflict rule', (onConflict) => {
        expect(() => check({ skipLogin: true }, { onConflict })).not.toThrow();
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('counts a blank credential as not given', () => {
        expect(() => check({ skipLogin: true, logonpwd: '' })).not.toThrow();
    });
});

describe('with --skip-login and credentials as well', () => {
    describe("'reject' (QSEoW)", () => {
        test('refuses the run, naming each credential and its variable', () => {
            const options = { skipLogin: true, logonuserid: 'goran', logonpwd: 'secret' };

            expect(() => check(options)).toThrow(TestError);
            expect(() => check(options)).toThrow(
                '--logonuserid (BSI_QSEOW_CST_LOGON_USER_ID), --logonpwd (BSI_QSEOW_CST_LOGON_PWD)'
            );
        });

        test('says to look in the environment, where a stray value most likely is', () => {
            expect(() => check({ skipLogin: true, logonpwd: 'secret' })).toThrow('environment');
        });

        test('never prints the password it refused', () => {
            expect(() => check({ skipLogin: true, logonpwd: 'hunter2' })).not.toThrow('hunter2');
        });
    });

    describe("'warn' (Cloud)", () => {
        const warnCheck = (options) =>
            check(options, {
                credentials: CLOUD_LOGON_CREDENTIALS,
                onConflict: 'warn',
                logPrefix: 'CLOUD',
            });

        test('carries on, saying the credentials are ignored', () => {
            expect(() => warnCheck({ skipLogin: true, logonuserid: 'goran' })).not.toThrow();
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn.mock.calls[0][0]).toContain(
                '--logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID)'
            );
            expect(logger.warn.mock.calls[0][0]).toContain('ignored');
        });

        test('removes them, so nothing downstream can use them by accident', () => {
            const options = { skipLogin: true, logonuserid: 'goran', logonpwd: 'secret' };

            warnCheck(options);

            expect(options).not.toHaveProperty('logonuserid');
            expect(options).not.toHaveProperty('logonpwd');
            expect(options.skipLogin).toBe(true);
        });

        test('never prints the password it ignored', () => {
            warnCheck({ skipLogin: true, logonpwd: 'hunter2' });

            expect(logger.warn.mock.calls[0][0]).not.toContain('hunter2');
        });
    });
});

describe('the helpers the QSEoW wizard shares with the worker', () => {
    test('suppliedCredentials keeps the given ones, in list order, and skips blanks', () => {
        const given = suppliedCredentials(
            { logonpwd: 'secret', logonuserdir: 'ACME', logonuserid: '  ' },
            QSEOW_LOGON_CREDENTIALS
        );

        expect(given.map(({ key }) => key)).toEqual(['logonuserdir', 'logonpwd']);
    });

    test('describeCredentials names each flag with its variable', () => {
        expect(describeCredentials(CLOUD_LOGON_CREDENTIALS)).toBe(
            '--logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD)'
        );
    });
});

describe('checkQseowLoginMethod (issue #1259)', () => {
    const resolve = (options) =>
        checkQseowLoginMethod(options, { logPrefix: 'QSEOW', ErrorClass: TestError, logger });
    const failure = (options) => {
        try {
            resolve(options);
        } catch (err) {
            return err;
        }
        throw new Error('expected checkQseowLoginMethod to throw');
    };

    test('offers the three methods', () => {
        expect(QSEOW_LOGIN_METHODS).toEqual(['form', 'skip', 'session']);
    });

    test('defaults to form, with the form checks unchanged', () => {
        const options = { ...ALL_QSEOW };
        expect(resolve(options)).toBe('form');
        expect(options.loginMethod).toBe('form');

        expect(failure({ logonuserdir: 'ACME', logonuserid: 'goran' }).message).toContain(
            '--logonpwd (BSI_QSEOW_CST_LOGON_PWD)'
        );
    });

    test('--login-method skip is --skip-login, and sets it for everything downstream', () => {
        const options = { loginMethod: 'skip' };
        expect(resolve(options)).toBe('skip');
        expect(options.skipLogin).toBe(true);

        // And so refuses credentials exactly as --skip-login does.
        expect(failure({ loginMethod: 'skip', ...ALL_QSEOW })).toBeInstanceOf(TestError);
    });

    test.each([
        [{ skipLogin: true }, 'skip'],
        [{ skipLogin: true, loginMethod: 'skip' }, 'skip'],
        [
            { skipLogin: false, loginMethod: 'session', logonuserdir: 'ACME', logonuserid: 'g' },
            'session',
        ],
    ])('%p agree on %s', (options, method) => {
        expect(resolve(options)).toBe(method);
    });

    test.each(['form', 'session'])(
        '--skip-login with --login-method %s is an option error',
        (method) => {
            const error = failure({ skipLogin: true, loginMethod: method, ...ALL_QSEOW });

            expect(error).toBeInstanceOf(TestError);
            expect(error.message).toBe(
                `QSEOW: --skip-login (BSI_QSEOW_CST_SKIP_LOGIN) and --login-method ${method} (BSI_QSEOW_CST_LOGIN_METHOD) are both set, and they ask for different ways to sign in. --skip-login is the same as --login-method skip. Keep one of them - from the environment as well as the command line.`
            );
        }
    );

    test('session needs the user and no password', () => {
        const options = { loginMethod: 'session', logonuserdir: 'ACME', logonuserid: 'goran' };
        expect(resolve(options)).toBe('session');
        expect(options.skipLogin).toBeUndefined();

        expect(failure({ loginMethod: 'session', logonuserdir: 'ACME' }).message).toBe(
            'QSEOW: missing --logonuserid (BSI_QSEOW_CST_LOGON_USER_ID). With --login-method session they name the user the Qlik Sense session is made for.'
        );
    });

    test('--logonpwd with session is an option error that names it and its variable', () => {
        const error = failure({ loginMethod: 'session', ...ALL_QSEOW });

        expect(error.message).toBe(
            'QSEOW: --login-method session signs the browser in without a password, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the environment as well as the command line - or use --login-method form.'
        );
        // The value is never echoed.
        expect(error.message).not.toContain('secret');
    });

    test('a blank password, as an empty .env line gives, is not a password', () => {
        expect(
            resolve({
                loginMethod: 'session',
                logonuserdir: 'ACME',
                logonuserid: 'g',
                logonpwd: '',
            })
        ).toBe('session');
    });

    test('an unknown method from a programmatic caller is refused', () => {
        expect(failure({ loginMethod: 'ticket', ...ALL_QSEOW }).message).toContain(
            'is "ticket", which is not one of form, skip, session'
        );
    });
});
