import { InvalidArgumentError, Option } from 'commander';
import { hostOptionParser } from '../util/host-option.js';
import { booleanOptionParser } from '../util/boolean-option.js';

/**
 * Validates that the provided CLI argument represents a non-negative integer within optional bounds.
 *
 * @param {string|number} value - Raw argument value supplied via Commander.
 * @param {object} [options] - Validation options.
 * @param {number} [options.min] - Minimum allowed integer value (inclusive). Defaults to `0`.
 * @param {number} [options.max] - Maximum allowed integer value (inclusive).
 * @param {string} [options.errorMessage] - Custom error message for invalid input.
 * @param {boolean} [options.returnNumber] - When true, return the parsed integer; otherwise return the original string. Defaults to `false`.
 *
 * @returns {string|number} Either the trimmed string or parsed integer, depending on `returnNumber`.
 *
 * @throws {InvalidArgumentError} When the input is not an integer or outside the configured boundaries.
 */
const parsePositiveInteger = (value, { min = 0, max, errorMessage, returnNumber = false } = {}) => {
    const stringValue = `${value}`.trim();
    const messageParts = [];
    if (min !== undefined) {
        messageParts.push(`>= ${min}`);
    }
    if (max !== undefined) {
        messageParts.push(`<= ${max}`);
    }
    const defaultMessage =
        errorMessage ||
        `Value must be an integer${messageParts.length ? ` ${messageParts.join(' and ')}` : ''}.`;

    if (!/^\d+$/.test(stringValue)) {
        throw new InvalidArgumentError(defaultMessage);
    }

    const parsed = Number.parseInt(stringValue, 10);

    if (
        Number.isNaN(parsed) ||
        (min !== undefined && parsed < min) ||
        (max !== undefined && parsed > max)
    ) {
        throw new InvalidArgumentError(defaultMessage);
    }

    return returnNumber ? parsed : stringValue;
};

/**
 * Builds a Commander `argParser` for a **variadic** integer option (`<number...>`).
 *
 * Commander has two ways of producing an array-valued option, and they are mutually
 * exclusive. Declaring the option variadic makes Commander collect the values itself -
 * but only for options with no `argParser`. The moment an `argParser` is attached,
 * Commander switches to calling that parser once per value, passing the accumulated
 * result so far as the second argument, and stores whatever the parser returns. A
 * parser that ignores that second argument therefore throws away everything collected
 * before it, and the option ends up holding a bare string instead of an array.
 *
 * That is not a harmless type difference: every consumer of these options asks
 * `.includes(iSheetNum.toString())`, and `String.prototype.includes` is substring
 * matching. `--exclude-sheet-number 12` left as the string `'12'` matches sheet 1 and
 * sheet 2 as well as sheet 12.
 *
 * This helper closes over the validation options and accumulates, so a variadic option
 * keeps its array while still validating each value.
 *
 * Values are kept as **strings**, matching `parsePositiveInteger`'s default, because
 * consumers compare them against `iSheetNum.toString()`.
 *
 * @param {object} [parseOptions] - Validation options forwarded to `parsePositiveInteger`.
 *
 * @returns {(value: string, previous?: string[]) => string[]} Parser suitable for `Option.argParser()`.
 *
 * @throws {InvalidArgumentError} When any single value is not a non-negative integer.
 *
 * @example
 * new Option('--exclude-sheet-number <number...>', '...')
 *     .argParser(collectPositiveIntegers({ errorMessage: 'Must be a non-negative integer.' }))
 */
const collectPositiveIntegers =
    (parseOptions = {}) =>
    (value, previous = []) => [...previous, parsePositiveInteger(value, parseOptions)];

/**
 * Commander `argParser` for a **variadic** option whose values are ids (`<id...>`): `--appid`, and
 * `--collectionid` on Qlik Cloud.
 *
 * Accumulates for the reason spelled out above `collectPositiveIntegers`: a variadic
 * option paired with a non-accumulating parser keeps only the last value, so
 * `--appid a b c` would yield `['c']`.
 *
 * It also splits on commas, which is not cosmetic. Commander wraps an environment
 * variable's value in a one-element array **without splitting it**, so
 * `BSI_QSEOW_CST_APP_ID=a,b,c` would otherwise become a single app whose id contains
 * commas. Every option in this codebase has an `.env()` binding, so the environment is a
 * first-class way to drive it and cannot be left broken. Commas are accepted on the
 * command line too, so the separator does not depend on where the value came from - neither
 * an app id nor a collection id ever has a comma in it. A tag name can, so `--qliksensetag`
 * uses {@link collectNames} instead.
 *
 * Empty entries are dropped, which makes a set-but-empty variable mean "none supplied"
 * rather than one app with a blank id.
 *
 * @param {string} value - One raw value supplied by Commander.
 * @param {string[]} [previous] - Ids accumulated so far.
 *
 * @returns {string[]} Every id collected so far, including this value's.
 *
 * @example
 * new Option('--appid <id...>', '...').argParser(collectAppIds)
 */
const collectAppIds = (value, previous = []) => [
    ...previous,
    ...`${value}`
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
];

/**
 * Commander `argParser` for a **variadic** option whose values are names that may contain commas:
 * `--qliksensetag`.
 *
 * Accumulates, for the reason spelled out above `collectPositiveIntegers`, and drops blank values.
 * Without that, a set-but-empty variable or `--qliksensetag ""` would arrive as `['']`: a list with
 * something in it, which reads as a tag that was named.
 *
 * It does not split at commas, because here that takes the server: `a,b` is one tag where a tag has
 * that name, and otherwise a list. `resolveAppTags` in `qseow-preflight.js` decides it.
 *
 * @param {string} value - One raw value supplied by Commander.
 * @param {string[]} [previous] - Names accumulated so far.
 *
 * @returns {string[]} Every name collected so far, as given, including this one unless it is blank.
 *
 * @example
 * new Option('--qliksensetag <value...>', '...').argParser(collectNames)
 */
const collectNames = (value, previous = []) => [
    ...previous,
    ...(`${value}`.trim().length > 0 ? [value] : []),
];

/**
 * Builds a Commander `argParser` for a **variadic** option limited to a fixed set of values.
 *
 * `.choices()` would do the validation on its own, and for a scalar option it should be used
 * instead. It is not enough here for two reasons, both of which this repo has already paid for:
 *
 * - **Commas.** Commander wraps an environment variable's value in a one-element array without
 *   splitting it, so `BSI_DOCTOR_C_AREA=browser,environment` would be one value named
 *   `browser,environment`, matching no choice and failing the command outright.
 *   `collectAppIds` solves the same problem for `--appid`.
 * - **Set-but-empty.** Commander runs `parseArg` on environment values too, so a bare
 *   `BSI_DOCTOR_C_AREA=` line in a unit file reaches this as `''`. Everywhere else in the CLI that
 *   means "unset"; under `.choices()` alone it is a hard error before any handler runs.
 *
 * Declare the option `.choices(values)` first - which is what puts the list in `--help` and turns
 * the wizard's question into a checkbox - and then `.argParser(collectChoices(values))` to replace
 * the parser it installed.
 *
 * @param {string[]} values - The permitted values.
 *
 * @returns {(value: string, previous?: string[]) => string[]} Parser for `Option.argParser()`.
 *
 * @throws {InvalidArgumentError} When any single value is not one of `values`.
 *
 * @example
 * new Option('--area <area...>', '...').choices(CHECK_AREAS).argParser(collectChoices(CHECK_AREAS))
 */
const collectChoices =
    (values) =>
    (value, previous = []) => {
        const entries = `${value}`
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);

        for (const entry of entries) {
            if (!values.includes(entry)) {
                throw new InvalidArgumentError(`Allowed choices are ${values.join(', ')}.`);
            }
        }

        return [...previous, ...entries];
    };

/**
 * The `--tenanturl` option, for the three qscloud commands.
 *
 * A factory rather than a shared instance: Commander registers an Option with the command it
 * is added to, and each command binds its own environment variable - the one thing each
 * caller supplies.
 *
 * Declared once because the promise and the behaviour have to travel together. The help text
 * offering both a URL and a bare host was written in three places while the tolerance for the
 * URL form existed in one, which is issue #1148: the description and the parser that honours it
 * now live in the same declaration, and the wizard derives its prompt and its validator from
 * that same Option.
 *
 * @param {string} envVar - The command's own environment variable, e.g. `BSI_QSCLOUD_CST_TENANTURL`.
 *
 * @returns {Option} A new `--tenanturl` option.
 */
const buildTenantUrlOption = (envVar) =>
    new Option(
        '--tenanturl <url>',
        'URL or host of Qlik Sense cloud tenant. Example: "https://tenant.eu.qlikcloud.com" or "tenant.eu.qlikcloud.com"'
    )
        .argParser(hostOptionParser({ example: 'tenant.eu.qlikcloud.com' }))
        .makeOptionMandatory()
        .env(envVar);

/**
 * The `--browser-cache-dir` option, for the commands that read or write the browser cache.
 *
 * A factory rather than a shared instance, because Commander stores parsed values on the
 * Option object and six commands cannot share one.
 *
 * Declared once for all of them on purpose. Where the browser lives is a property of the
 * machine, not of a command: the directory `browser install` writes to has to be the one
 * `create-sheet-thumbnails` reads from, so one environment variable is shared across commands
 * rather than following the per-command `BSI_BROWSER_I_*` convention. `BSI_BROWSER_PAGE_TIMEOUT`,
 * already shared by both thumbnail commands, is the precedent.
 *
 * Two things are deliberately absent:
 *
 * - **No `.default()`.** The default lives in the resolver, which has tiers below this one -
 *   `PUPPETEER_CACHE_DIR`, and a folder beside the executable for standalone builds. A
 *   Commander default would make the value always truthy and those tiers unreachable.
 * - **No `argParser`.** Commander runs `parseArg` on values that came from the environment too,
 *   so a validator rejecting the empty string would turn a bare `BSI_BROWSER_CACHE_DIR=` line in
 *   a unit file into a hard CLI error. Empty means unset, which is what
 *   `PUPPETEER_EXECUTABLE_PATH=""` has always meant to Docker users, and the resolver trims and
 *   ignores it.
 *
 * @returns {Option} A new `--browser-cache-dir` option.
 */
const buildBrowserCacheDirOption = () =>
    new Option(
        '--browser-cache-dir <directory>',
        'Directory where Butler Sheet Icons keeps downloaded browsers. Defaults to a "browser-cache" folder next to the Butler Sheet Icons executable for standalone builds, and to the .cache/puppeteer folder in the current user\'s home directory otherwise.'
    ).env('BSI_BROWSER_CACHE_DIR');

/**
 * The `--browser-executable-path` option, for the commands that launch a browser.
 *
 * A factory for the same reason as {@link buildBrowserCacheDirOption}: Commander stores parsed
 * values on the Option object, so commands cannot share one instance.
 *
 * The environment variable is shared across commands rather than per-command prefixed, because
 * where the browser is installed is a property of the machine, not of one command.
 *
 * Neither a `.default()` nor an `argParser`, for the reasons spelled out on the cache directory
 * option: the tiers below this one live in the resolver, and Commander runs `parseArg` on
 * environment values too, so rejecting the empty string would turn `PUPPETEER_EXECUTABLE_PATH=""`
 * - a documented Docker idiom - into a hard CLI error.
 *
 * @returns {Option} A new `--browser-executable-path` option.
 */
const buildBrowserExecutablePathOption = () =>
    new Option(
        '--browser-executable-path <path>',
        'Full path to a browser executable to use, for example a Microsoft Edge or Google Chrome already installed on this machine. Butler Sheet Icons then neither downloads nor manages a browser. Takes precedence over PUPPETEER_EXECUTABLE_PATH. If the file does not exist the run stops rather than downloading a browser instead.'
    ).env('BSI_BROWSER_EXECUTABLE_PATH');

/**
 * The `--browser-gpu` option, for every command that launches a browser (issue #1235).
 *
 * A factory for the same reason as {@link buildBrowserCacheDirOption}: Commander stores parsed
 * values on the Option object, so commands cannot share one instance.
 *
 * The environment variable is shared across commands rather than per-command prefixed, like the
 * cache directory's. Whether the browser can use the GPU on this machine is a property of the
 * machine, and `browser check` and `doctor check` exist to predict what a real run will do - so
 * they must read the same variable the run reads, or the check reports on a browser the run never
 * starts.
 *
 * The argument is optional, not absent, for the reason {@link buildSkipLoginOption} spells out: a
 * bare flag would be set by the mere presence of `BSI_BROWSER_GPU`, so `BSI_BROWSER_GPU=false`
 * would turn it **on**. A bare `--browser-gpu` on the command line still means true.
 *
 * Stored under `browserGpu`.
 *
 * @returns {Option} A new `--browser-gpu` option.
 */
const buildBrowserGpuOption = () =>
    new Option(
        '--browser-gpu [true|false]',
        'Let the browser use the GPU, so charts drawn with WebGL (for example the Network.qs extension) appear in thumbnails instead of an error message. Where there is no GPU, as on most servers and in containers, WebGL is drawn in software instead. Off by default, because GPU drivers on servers and in containers can make the browser unstable.'
    )
        .default(false)
        .argParser(booleanOptionParser({ whenEmpty: false }))
        .env('BSI_BROWSER_GPU');

/**
 * The `--skip-login` option, for the two create-sheet-thumbnails commands.
 *
 * A factory for the same reason as {@link buildTenantUrlOption}: each command binds its own
 * environment variable, and Commander stores parsed values on the Option object.
 *
 * Declared once because the two platforms' copies had already drifted into the same bug. The
 * argument is optional, not absent: declared as a bare flag, Commander sets it from the
 * mere *presence* of the environment variable and never reads the value, so
 * `BSI_QSCLOUD_CST_SKIP_LOGIN=false` turned skip-login **on** - the trap `--skip-launch` fell into
 * first. With an optional argument the value reaches `argParser`, which Commander also runs on
 * environment values, so the command line and the environment agree. A bare `--skip-login` still
 * means true: Commander stores boolean `true` for an optional-argument option given without one.
 *
 * Stored under `skipLogin`, which is what every reader must use - see issue #890.
 *
 * @param {object} params - Per-command parts.
 * @param {string} params.envVar - The command's own environment variable.
 * @param {string} params.description - Help text, which says what signs the browser in instead.
 *
 * @returns {Option} A new `--skip-login` option.
 */
const buildSkipLoginOption = ({ envVar, description }) =>
    new Option('--skip-login [true|false]', description)
        .default(false)
        .argParser(booleanOptionParser({ whenEmpty: false }))
        .env(envVar);

/**
 * The `--change-app-owner` option, for `qseow create-sheet-thumbnails` (issue #1209). Qlik Cloud
 * does not have it: there the owner change did not make public sheets updatable.
 *
 * Declared exactly like {@link buildSkipLoginOption}, and for the same reason: with an optional
 * argument Commander hands the environment value to `argParser`, so
 * `BSI_QSEOW_CST_CHANGE_APP_OWNER=false` is off. As a bare flag, the variable's mere presence
 * would have turned it on - and this switch changes who owns the apps.
 *
 * Stored under `changeAppOwner`.
 *
 * @param {object} params - Per-command parts.
 * @param {string} params.envVar - The command's own environment variable.
 * @param {string} params.description - Help text, which names the account that becomes the owner.
 *
 * @returns {Option} A new `--change-app-owner` option.
 */
const buildChangeAppOwnerOption = ({ envVar, description }) =>
    new Option('--change-app-owner [true|false]', description)
        .default(false)
        .argParser(booleanOptionParser({ whenEmpty: false }))
        .env(envVar);

/**
 * The longest `--change-app-owner-wait` accepted, in seconds.
 *
 * The wait runs once per app while the app has a temporary owner, so a mistyped value - 3000
 * for 3 - would leave every app in the run with the wrong owner for most of an hour.
 */
const CHANGE_APP_OWNER_WAIT_MAX_SECONDS = 300;

/**
 * The `--change-app-owner-wait` option, for `qseow create-sheet-thumbnails`.
 *
 * Parsed to a number whatever its source, unlike `--pagewait`, whose supplied value stays a
 * string while its default is a number.
 *
 * Stored under `changeAppOwnerWait`.
 *
 * @param {object} params - Per-command parts.
 * @param {string} params.envVar - The command's own environment variable.
 *
 * @returns {Option} A new `--change-app-owner-wait` option.
 */
const buildChangeAppOwnerWaitOption = ({ envVar }) =>
    new Option(
        '--change-app-owner-wait <seconds>',
        `Seconds to wait after changing an app's owner before processing the app, so the change has reached every Qlik Sense service. Used only with --change-app-owner. 0 to ${CHANGE_APP_OWNER_WAIT_MAX_SECONDS}`
    )
        .argParser((value) =>
            parsePositiveInteger(value, {
                max: CHANGE_APP_OWNER_WAIT_MAX_SECONDS,
                returnNumber: true,
                errorMessage: `The owner change wait must be a whole number of seconds from 0 to ${CHANGE_APP_OWNER_WAIT_MAX_SECONDS}.`,
            })
        )
        .default(3)
        .env(envVar);

/** The long name of `--stop-on-stdin`, which the wizard leaves out. */
const STOP_ON_STDIN_OPTION_LONG = '--stop-on-stdin';

/**
 * Whether an option is `--stop-on-stdin`. The wizard leaves it out: it reads its answers from
 * standard input, where the stop line would go, and the command line refuses the two together.
 *
 * @param {object} option - A Commander option.
 *
 * @returns {boolean} True for `--stop-on-stdin`.
 */
const isStopOnStdinOption = (option) => option?.long === STOP_ON_STDIN_OPTION_LONG;

/**
 * The `--stop-on-stdin` option, for the four run commands (issue #1258): the run stops cleanly
 * when the line `stop` arrives on standard input, or when standard input closes. For a program
 * that starts a run and has to be able to stop it - on Windows, where it cannot send a signal.
 *
 * Declared like {@link buildChangeAppOwnerOption}, with an optional argument, so that
 * `BSI_..._STOP_ON_STDIN=false` is off. As a bare flag the variable's mere presence would turn it
 * on, and a run would then stop the moment it was started without a pipe on standard input.
 *
 * Stored under `stopOnStdin`, and applied by `applyStopOnStdin` in `util/stdin-stop.js`.
 *
 * @param {string} envVar - The command's own environment variable.
 *
 * @returns {Option} A new `--stop-on-stdin` option.
 */
const buildStopOnStdinOption = (envVar) =>
    new Option(
        `${STOP_ON_STDIN_OPTION_LONG} [true|false]`,
        'Stop the run cleanly when the line "stop" arrives on standard input, or when standard input is closed: for a program that starts this run and has to be able to stop it, as on Windows, where it cannot send Ctrl-C or SIGTERM. The run finishes the report for what it did and exits with 143. A second "stop" exits at once. Standard input must be a pipe, not a terminal.'
    )
        .default(false)
        .argParser(booleanOptionParser({ whenEmpty: false }))
        .env(envVar);

export {
    parsePositiveInteger,
    collectPositiveIntegers,
    collectAppIds,
    collectNames,
    collectChoices,
    buildTenantUrlOption,
    buildBrowserCacheDirOption,
    buildBrowserExecutablePathOption,
    buildBrowserGpuOption,
    buildSkipLoginOption,
    buildChangeAppOwnerOption,
    buildChangeAppOwnerWaitOption,
    buildStopOnStdinOption,
    isStopOnStdinOption,
};
