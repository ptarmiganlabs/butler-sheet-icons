import { isSupplied } from '../util/option-values.js';

/**
 * @typedef {object} LoginCredential
 * @property {string} key - The options attribute, e.g. `logonuserid`.
 * @property {string} flag - The long flag that sets it, e.g. `--logonuserid`.
 * @property {string} envVar - The environment variable that can set it instead.
 */

/**
 * The QSEoW login form's credentials, as `checkLoginCredentials()` names them.
 *
 * Both platforms' lists live here, side by side, rather than beside the session code that types
 * them: the workers and the wizards both read them, and test suites mock the workers and the
 * session modules wholesale - a constant exported from either would be `undefined` wherever that
 * happens. The variable names duplicate the command declarations; `commands.test.js` pins the two
 * together.
 *
 * @type {LoginCredential[]}
 */
export const QSEOW_LOGON_CREDENTIALS = [
    { key: 'logonuserdir', flag: '--logonuserdir', envVar: 'BSI_QSEOW_CST_LOGON_USER_DIR' },
    { key: 'logonuserid', flag: '--logonuserid', envVar: 'BSI_QSEOW_CST_LOGON_USER_ID' },
    { key: 'logonpwd', flag: '--logonpwd', envVar: 'BSI_QSEOW_CST_LOGON_PWD' },
];

/**
 * The Qlik Sense Cloud login form's credentials. See {@link QSEOW_LOGON_CREDENTIALS}.
 *
 * @type {LoginCredential[]}
 */
export const CLOUD_LOGON_CREDENTIALS = [
    { key: 'logonuserid', flag: '--logonuserid', envVar: 'BSI_QSCLOUD_CST_LOGON_USER_ID' },
    { key: 'logonpwd', flag: '--logonpwd', envVar: 'BSI_QSCLOUD_CST_LOGON_PWD' },
];

/**
 * The credentials that were actually given, in the list's order.
 *
 * Blank counts as not given - see `isSupplied` - so a bare `BSI_..._LOGON_PWD=` line neither
 * satisfies the requirement nor conflicts with `--skip-login`. Exported because the QSEoW wizard
 * asks the same question at its `--skip-login` prompt, and must answer it the same way the worker
 * does.
 *
 * @param {object} options - Options, or wizard answers, keyed by option attribute.
 * @param {LoginCredential[]} credentials - The platform's logon credentials.
 *
 * @returns {LoginCredential[]} The ones with a value.
 */
export const suppliedCredentials = (options, credentials) =>
    credentials.filter(({ key }) => isSupplied(options[key]));

/**
 * Names credentials the way an operator can find them: the flag and the variable, because a value
 * left in a shared `.env` is the likeliest way to supply one without meaning to.
 *
 * @param {LoginCredential[]} credentials - The credentials to name.
 *
 * @returns {string} E.g. `--logonuserid (BSI_QSEOW_CST_LOGON_USER_ID)`.
 */
export const describeCredentials = (credentials) =>
    credentials.map(({ flag, envVar }) => `${flag} (${envVar})`).join(', ');

/**
 * Where {@link checkQseowLoginMethod} keeps the sign-in options as the operator gave them, on the
 * options object. A symbol, because it is not an option: it must not turn up among them in a log,
 * or wherever the options are listed.
 */
const LOGIN_OPTIONS_GIVEN = Symbol('butler-sheet-icons.loginOptionsGiven');

/**
 * @typedef {object} SkipLoginWording
 * @property {string[]} skipOptions - The options that skip the login page, as the operator gave
 *     them.
 * @property {string} skipNamed - The same, as one phrase: `--skip-login and --login-method skip`.
 * @property {string} skipHint - What a run that types into the login page is pointed at, for a
 *     browser signed in without one.
 */

/**
 * How a run's messages name the options that skip the login page.
 *
 * `options.skipLogin` can't say: on QSEoW `--login-method skip` sets it as well, so by the time a
 * sign-in fails at the first app, the options alone no longer tell which one the operator gave
 * (issue #1289). {@link checkQseowLoginMethod} records that on the options, and this reads it.
 * Without a record, `--skip-login` is named: Qlik Sense Cloud's only way, and the one any other
 * caller sets.
 *
 * @param {object} options - Command options. Read, never changed.
 *
 * @returns {SkipLoginWording} The wording.
 */
export const skipLoginWording = (options) => {
    const given = options[LOGIN_OPTIONS_GIVEN];

    const skipOptions = [
        ...(given?.skipLogin ? ['--skip-login'] : []),
        ...(given?.loginMethod === 'skip' ? ['--login-method skip'] : []),
    ];
    if (skipOptions.length === 0) {
        skipOptions.push('--skip-login');
    }

    // The wording of the "Login skipped" log line (#1266): either option does it. Except after an
    // explicit --login-method form, which --skip-login would contradict.
    const eitherOption =
        given?.loginMethod === 'form'
            ? '--login-method skip'
            : '--skip-login or --login-method skip';

    return {
        skipOptions,
        skipNamed: skipOptions.join(' and '),
        skipHint: given === undefined ? '--skip-login' : eitherOption,
    };
};

/**
 * Checks the logon credentials against `--skip-login`, before the run connects to anything.
 *
 * Commander cannot express "required unless another option is set", so the credentials are not
 * mandatory to it and this is where the rule lives. It runs in the worker rather than a Commander
 * hook because the wizard calls the worker directly - a check on the command line alone would let
 * the wizard path start a run with no credentials and fail at the login page instead.
 *
 * - **Without `--skip-login`** every credential is required, as it was when Commander enforced it.
 * - **With `--skip-login`** nothing is typed into a login page, so a credential is at best unused
 *   and at worst a sign the operator expects a different identity than the one the browser will
 *   sign in as. Either way the run is refused. Both platforms refuse it: Qlik Sense Cloud warned
 *   and dropped the values until 6.0.0, because its `--skip-login` predated this check (#1198).
 *
 * The refusal names the skipping option the way the operator gave it, so that its advice to drop
 * it is advice they can follow (issue #1283): on QSEoW `--login-method skip` sets `skipLogin` as
 * well, and a refusal saying "drop --skip-login" to someone who never gave it leaves them stuck.
 * It also names a `.env` file as a place to look: BSI reads one into the environment, and a value
 * left in it is the one an operator is least likely to think of.
 *
 * @param {object} options - Command options. Read, never changed.
 * @param {object} params - Check parameters.
 * @param {LoginCredential[]} params.credentials - The platform's logon credentials.
 * @param {string} params.logPrefix - Log prefix, e.g. `'QSEOW'`.
 * @param {Function} params.ErrorClass - Platform error class to throw.
 *
 * @returns {void}
 *
 * @throws {Error} An instance of `ErrorClass` naming each offending flag and its variable.
 */
export const checkLoginCredentials = (options, { credentials, logPrefix, ErrorClass }) => {
    const { skipOptions, skipNamed, skipHint } = skipLoginWording(options);

    if (options.skipLogin !== true) {
        const given = suppliedCredentials(options, credentials);
        const missing = credentials.filter((credential) => !given.includes(credential));

        if (missing.length > 0) {
            throw new ErrorClass(
                `${logPrefix}: missing ${describeCredentials(missing)}. These are typed into the ` +
                    `Qlik Sense login page. Supply them, or use ${skipHint} if the browser is ` +
                    'signed in without a login page.'
            );
        }

        return;
    }

    const supplied = suppliedCredentials(options, credentials);

    if (supplied.length === 0) {
        return;
    }

    throw new ErrorClass(
        `${logPrefix}: ${skipNamed} ${skipOptions.length === 1 ? 'is' : 'are'} set, so nothing ` +
            `is typed into a login page, but ${describeCredentials(supplied)} ` +
            `${supplied.length === 1 ? 'is' : 'are'} set as well. Remove ` +
            `${supplied.length === 1 ? 'it' : 'them'} - from the command line, the environment ` +
            `and any .env file - or drop ${skipNamed}.`
    );
};

/**
 * The ways a QSEoW run can sign its browser in, as `--login-method` accepts them (issue #1259).
 *
 * - `form` types `--logonuserdir`, `--logonuserid` and `--logonpwd` into the login page.
 * - `skip` types nothing: the virtual proxy signs the browser in by itself. The same as
 *   `--skip-login`, which stays.
 * - `session` makes a Qlik Sense proxy session for the logon user with the client certificate,
 *   and needs no password.
 *
 * Here, not beside the strategy, for the reason {@link QSEOW_LOGON_CREDENTIALS} gives.
 */
export const QSEOW_LOGIN_METHODS = Object.freeze(['form', 'skip', 'session']);

/**
 * Works out which login method a QSEoW run uses, and checks its credentials against it.
 *
 * `--login-method` and `--skip-login` both say something about the same choice. They agree when
 * only one is given, or when `--skip-login` comes with `--login-method skip`; any other pair is
 * an option error, because guessing which one the operator meant would sign in some other way
 * than they expect. The answer is written back to `options`: `loginMethod` always, and
 * `skipLogin: true` for `skip`, which is what everything downstream of the sign-in reads. What the
 * operator gave is kept on `options` as well, for {@link skipLoginWording}.
 *
 * Then the credentials:
 *
 * - `form` and `skip` as {@link checkLoginCredentials} has always checked them;
 * - `session` needs `--logonuserdir` and `--logonuserid`, the user the session is made for, and
 *   refuses `--logonpwd`: nothing is typed, and a password left in the environment is one this
 *   method exists to remove.
 *
 * @param {object} options - Command options. `loginMethod` and `skipLogin` are normalised.
 * @param {object} params - Check parameters.
 * @param {string} params.logPrefix - Log prefix, e.g. `'QSEOW'`.
 * @param {Function} params.ErrorClass - Platform error class to throw.
 *
 * @returns {'form'|'skip'|'session'} The login method.
 *
 * @throws {Error} An instance of `ErrorClass`, naming the flags and variables involved.
 */
export const checkQseowLoginMethod = (options, { logPrefix, ErrorClass }) => {
    const given = isSupplied(options.loginMethod) ? String(options.loginMethod).trim() : undefined;

    if (given !== undefined && !QSEOW_LOGIN_METHODS.includes(given)) {
        throw new ErrorClass(
            `${logPrefix}: --login-method (BSI_QSEOW_CST_LOGIN_METHOD) is "${given}", which is not one of ${QSEOW_LOGIN_METHODS.join(', ')}.`
        );
    }

    if (options.skipLogin === true && given !== undefined && given !== 'skip') {
        throw new ErrorClass(
            `${logPrefix}: --skip-login (BSI_QSEOW_CST_SKIP_LOGIN) and --login-method ${given} (BSI_QSEOW_CST_LOGIN_METHOD) are both set, and they ask for different ways to sign in. --skip-login is the same as --login-method skip. Keep one of them, and remove the other from the command line, the environment and any .env file.`
        );
    }

    // Before `skipLogin` below comes to stand for both options (#1283). Only the first time: on a
    // second call with the same object the options are normalised, and one would read as both.
    options[LOGIN_OPTIONS_GIVEN] ??= {
        skipLogin: options.skipLogin === true,
        loginMethod: given,
    };

    const method = options.skipLogin === true ? 'skip' : (given ?? 'form');
    options.loginMethod = method;
    if (method === 'skip') {
        options.skipLogin = true;
    }

    if (method !== 'session') {
        checkLoginCredentials(options, {
            credentials: QSEOW_LOGON_CREDENTIALS,
            logPrefix,
            ErrorClass,
        });
        return method;
    }

    const [userDir, userId, pwd] = QSEOW_LOGON_CREDENTIALS;
    const missing = [userDir, userId].filter(({ key }) => !isSupplied(options[key]));
    if (missing.length > 0) {
        throw new ErrorClass(
            `${logPrefix}: missing ${describeCredentials(missing)}. With --login-method session they name the user the Qlik Sense session is made for.`
        );
    }

    if (isSupplied(options[pwd.key])) {
        throw new ErrorClass(
            `${logPrefix}: --login-method session signs the browser in without a password, but ${describeCredentials([pwd])} is set as well. Remove it - from the command line, the environment and any .env file - or use --login-method form.`
        );
    }

    return method;
};
