import { describe, test, expect } from '@jest/globals';

import {
    checkLoginCredentials,
    checkQseowLoginMethod,
    skipLoginWording,
    QSEOW_LOGIN_METHODS,
    describeCredentials,
    suppliedCredentials,
    QSEOW_LOGON_CREDENTIALS,
    CLOUD_LOGON_CREDENTIALS,
} from '../login-credentials.js';

/** Stands in for QseowError / CloudError, so the tests can assert the platform class is used. */
class TestError extends Error {}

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
        logPrefix: 'QSEOW',
        ErrorClass: TestError,
        ...overrides,
    });

const ALL_QSEOW = { logonuserdir: 'ACME', logonuserid: 'goran', logonpwd: 'secret' };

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
    test.each([
        ['QSEoW', {}],
        ['Cloud', { credentials: CLOUD_LOGON_CREDENTIALS, logPrefix: 'CLOUD' }],
    ])('passes on %s', (_platform, overrides) => {
        expect(() => check({ skipLogin: true }, overrides)).not.toThrow();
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

        // The source an operator who set nothing in their shell is least likely to think of.
        test('names a .env file as a place to look as well (issue #1283)', () => {
            expect(() => check({ skipLogin: true, logonpwd: 'secret' })).toThrow(
                'Remove it - from the command line, the environment and any .env file - or drop --skip-login.'
            );
        });

        test('never prints the password it refused', () => {
            expect(() => check({ skipLogin: true, logonpwd: 'hunter2' })).not.toThrow('hunter2');
        });
    });

    // Cloud warned and dropped them until 6.0.0, because its --skip-login predated this check.
    // It refuses them now, as QSEoW always has (issue #1198).
    describe('Cloud', () => {
        const cloudCheck = (options) =>
            check(options, { credentials: CLOUD_LOGON_CREDENTIALS, logPrefix: 'CLOUD' });

        test('refuses the run, naming each credential and its variable', () => {
            const options = { skipLogin: true, logonuserid: 'user@acme.com', logonpwd: 'secret' };

            expect(() => cloudCheck(options)).toThrow(TestError);
            expect(() => cloudCheck(options)).toThrow(
                'CLOUD: --skip-login is set, so nothing is typed into a login page, but --logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are set as well. Remove them - from the command line, the environment and any .env file - or drop --skip-login.'
            );
        });

        test('names only the one that is set, in the singular', () => {
            expect(() => cloudCheck({ skipLogin: true, logonpwd: 'secret' })).toThrow(
                '--logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) is set as well. Remove it -'
            );
        });

        test('leaves the options as they were', () => {
            const options = { skipLogin: true, logonuserid: 'user@acme.com', logonpwd: 'secret' };

            expect(() => cloudCheck(options)).toThrow(TestError);
            expect(options).toEqual({
                skipLogin: true,
                logonuserid: 'user@acme.com',
                logonpwd: 'secret',
            });
        });

        test.each(['hunter2', 'pass word with spaces', 'user@acme.com'])(
            'never prints the value it refused (%j)',
            (value) => {
                const attempt = () =>
                    cloudCheck({ skipLogin: true, logonuserid: value, logonpwd: value });

                expect(attempt).toThrow('--logonpwd');
                expect(attempt).not.toThrow(value);
            }
        );

        test.each(['', '   '])('counts a blank value (%j) as not given', (blank) => {
            expect(() =>
                cloudCheck({ skipLogin: true, logonuserid: blank, logonpwd: blank })
            ).not.toThrow();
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
        checkQseowLoginMethod(options, { logPrefix: 'QSEOW', ErrorClass: TestError });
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
                `QSEOW: --skip-login (BSI_QSEOW_CST_SKIP_LOGIN) and --login-method ${method} (BSI_QSEOW_CST_LOGIN_METHOD) are both set, and they ask for different ways to sign in. --skip-login is the same as --login-method skip. Keep one of them, and remove the other from the command line, the environment and any .env file.`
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
            'QSEOW: --login-method session signs the browser in without a password, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or use --login-method form.'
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

    // Issue #1283: the refusal names the skipping option the operator gave. `--login-method skip`
    // sets skipLogin as well, and "drop --skip-login" to someone who never gave it is no help.
    describe('names the skipping option the way it was given (issue #1283)', () => {
        test('--login-method skip alone is named, and --skip-login is not', () => {
            const error = failure({ loginMethod: 'skip', logonpwd: 'secret' });

            expect(error).toBeInstanceOf(TestError);
            expect(error.message).toBe(
                'QSEOW: --login-method skip is set, so nothing is typed into a login page, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or drop --login-method skip.'
            );
            expect(error.message).not.toContain('--skip-login');
        });

        test('--skip-login alone is named, and --login-method is not', () => {
            const error = failure({ skipLogin: true, logonuserid: 'goran', logonpwd: 'secret' });

            expect(error.message).toBe(
                'QSEOW: --skip-login is set, so nothing is typed into a login page, but --logonuserid (BSI_QSEOW_CST_LOGON_USER_ID), --logonpwd (BSI_QSEOW_CST_LOGON_PWD) are set as well. Remove them - from the command line, the environment and any .env file - or drop --skip-login.'
            );
            expect(error.message).not.toContain('--login-method');
        });

        test('both, when both were given: dropping one alone would still skip the login page', () => {
            expect(
                failure({ skipLogin: true, loginMethod: 'skip', logonpwd: 'secret' }).message
            ).toBe(
                'QSEOW: --skip-login and --login-method skip are set, so nothing is typed into a login page, but --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is set as well. Remove it - from the command line, the environment and any .env file - or drop --skip-login and --login-method skip.'
            );
        });

        // A value padded with spaces, as a hand-edited .env or unit file can give it.
        test('a --login-method of " skip " is named as --login-method skip', () => {
            expect(failure({ loginMethod: ' skip ', logonpwd: 'secret' }).message).toContain(
                'QSEOW: --login-method skip is set,'
            );
        });

        test.each(['', '   '])(
            'a blank credential (%j) with --login-method skip is not a credential',
            (blank) => {
                expect(
                    resolve({
                        loginMethod: 'skip',
                        logonuserdir: blank,
                        logonuserid: blank,
                        logonpwd: blank,
                    })
                ).toBe('skip');
            }
        );

        test.each([
            'hunter2',
            'pass word with spaces',
            ' padded ',
            "it's",
            '"quoted"',
            'ACME\\goran',
            '--skip-login',
        ])('never prints the value it refused (%j)', (value) => {
            const error = failure({
                loginMethod: 'skip',
                logonuserdir: value,
                logonuserid: value,
                logonpwd: value,
            });

            expect(error.message).toContain(
                '--logonuserdir (BSI_QSEOW_CST_LOGON_USER_DIR), --logonuserid (BSI_QSEOW_CST_LOGON_USER_ID), --logonpwd (BSI_QSEOW_CST_LOGON_PWD) are set as well'
            );
            // `--skip-login` as a value would be found in the text for a different reason: the
            // option is not named in this message at all, so the value cannot be either.
            expect(error.message).not.toContain(value.trim());
        });

        test('a run missing a credential is pointed at either option', () => {
            expect(failure({ logonuserdir: 'ACME', logonuserid: 'goran' }).message).toBe(
                'QSEOW: missing --logonpwd (BSI_QSEOW_CST_LOGON_PWD). These are typed into the Qlik Sense login page. Supply them, or use --skip-login or --login-method skip if the browser is signed in without a login page.'
            );
        });

        // --skip-login with an explicit --login-method form is refused as a contradiction.
        test('after an explicit --login-method form, only --login-method skip is offered', () => {
            const message = failure({
                loginMethod: 'form',
                logonuserdir: 'ACME',
                logonuserid: 'goran',
            }).message;

            expect(message).toContain(
                'Supply them, or use --login-method skip if the browser is signed in without a login page.'
            );
            expect(message).not.toContain('--skip-login');
        });

        test('Qlik Sense Cloud has only --skip-login, and is pointed at that alone', () => {
            const error = (() => {
                try {
                    check({}, { credentials: CLOUD_LOGON_CREDENTIALS, logPrefix: 'CLOUD' });
                } catch (err) {
                    return err;
                }
                throw new Error('expected checkLoginCredentials to throw');
            })();

            expect(error.message).toContain(
                'Supply them, or use --skip-login if the browser is signed in without a login page.'
            );
            expect(error.message).not.toContain('--login-method');
        });
    });

    // Issue #1289: a sign-in that fails at the first app is explained long after the check above has
    // set skipLogin for either option, so what was given is kept for those messages.
    describe('keeps what the operator gave, for the messages of the rest of the run (issue #1289)', () => {
        test.each([
            ['--skip-login', { skipLogin: true }, '--skip-login'],
            ['--login-method skip', { loginMethod: 'skip' }, '--login-method skip'],
            ['a padded --login-method', { loginMethod: ' skip ' }, '--login-method skip'],
            [
                'both',
                { skipLogin: true, loginMethod: 'skip' },
                '--skip-login and --login-method skip',
            ],
        ])(
            '%s is named as given, however often the options are checked',
            (_label, given, named) => {
                const options = { ...given };

                resolve(options);
                expect(skipLoginWording(options).skipNamed).toBe(named);

                // The options now have both skipLogin and loginMethod set, whichever was given.
                resolve(options);
                expect(skipLoginWording(options).skipNamed).toBe(named);
            }
        );

        test.each([
            ['no sign-in option', {}, '--skip-login or --login-method skip'],
            ['--skip-login false', { skipLogin: false }, '--skip-login or --login-method skip'],
            [
                'a blank --login-method',
                { loginMethod: '  ' },
                '--skip-login or --login-method skip',
            ],
            // --skip-login next to it is refused as a contradiction.
            ['an explicit --login-method form', { loginMethod: 'form' }, '--login-method skip'],
        ])('a run with %s is pointed at %s', (_label, given, hint) => {
            const options = { ...ALL_QSEOW, ...given };

            resolve(options);
            resolve(options);

            expect(skipLoginWording(options).skipHint).toBe(hint);
        });

        test('the record is not listed or printed among the options', () => {
            const options = { loginMethod: 'skip' };

            resolve(options);

            expect(Object.keys(options).sort()).toEqual(['loginMethod', 'skipLogin']);
            expect(JSON.parse(JSON.stringify(options))).toEqual({
                loginMethod: 'skip',
                skipLogin: true,
            });
            // But it goes along with a copy.
            expect(skipLoginWording({ ...options }).skipNamed).toBe('--login-method skip');
        });

        test('options nobody checked are worded as --skip-login alone', () => {
            expect(skipLoginWording({ skipLogin: true })).toEqual({
                skipOptions: ['--skip-login'],
                skipNamed: '--skip-login',
                skipHint: '--skip-login',
            });
        });
    });

    test('an unknown method from a programmatic caller is refused', () => {
        expect(failure({ loginMethod: 'ticket', ...ALL_QSEOW }).message).toContain(
            'is "ticket", which is not one of form, skip, session'
        );
    });
});
