import { Option } from 'commander';
import { beginJsonRun } from '../util/run-report-json.js';
import { INTERACTIVE_OPTION_ATTRIBUTE } from '../interactive/interactive-option.js';
import { DRY_RUN_OPTION_ATTRIBUTE } from './dry-run-option.js';

/**
 * `--outputformat` for the four commands that run over apps (issue #1090): both
 * `create-sheet-thumbnails` and both `remove-sheet-icons`.
 *
 * The name is the one `qscloud list-collections` and `doctor check` already use, so an
 * administrator learns one spelling for the idea. What `json` means differs, because a run is not
 * a single answer: it logs for minutes and then has a result. So here `json` means:
 *
 * - **stdout carries the JSON run report and nothing else** - one line, written when the run ends
 *   (`run-report-json.js`);
 * - **the whole log goes to stderr**, in plain text: no run card and no live view, since both draw
 *   on stdout.
 *
 * `text`, the default, changes nothing about where output goes. Which stream output lands on is
 * something pipelines depend on (issue #1101), so the split applies only when asked for.
 *
 * Imports nothing from `globals.js`: the wizard's option introspection reads
 * {@link isRunOutputFormatOption}, and suites that mock `globals.js` with a few exports would fail
 * to load. The entry point hands the logger switch and the version to the hook instead.
 */

/** The accepted values. `text` first: it is the default. */
export const RUN_OUTPUT_FORMATS = Object.freeze(['text', 'json']);

/**
 * Marks the run commands' `--outputformat`, so it can be told apart from the other two commands'
 * option of the same name. A property set on every instance, because command builders re-create
 * their options on every call and an identity check would miss the copy.
 */
const RUN_OUTPUT_FORMAT_MARK = 'bsiRunOutputFormat';

/**
 * Whether an option is the run commands' `--outputformat`.
 *
 * The wizard asks no question for it (`option-introspect.js`): the wizard asks its questions on
 * stdout, where the JSON would go, so the combination is refused outright rather than offered.
 *
 * @param {import('commander').Option} option - The option to test.
 *
 * @returns {boolean} True for the run commands' `--outputformat`.
 */
export const isRunOutputFormatOption = (option) => option?.[RUN_OUTPUT_FORMAT_MARK] === true;

/**
 * Add `--outputformat` to a run command.
 *
 * A shared helper, like `addDryRunOption`, so the flag, its values and its description cannot
 * drift across the four commands that offer it.
 *
 * @param {import('commander').Command} command - The command to extend.
 * @param {string} envName - The environment variable that may supply the value, e.g.
 *     `BSI_QSEOW_CST_OUTPUTFORMAT`.
 *
 * @returns {import('commander').Command} The same command, for chaining.
 */
export const addRunOutputFormatOption = (command, envName) => {
    const option = new Option(
        '--outputformat <text|json>',
        'Output format. "json" writes a JSON report of the run to stdout when it ends, and sends the whole log to stderr.'
    )
        .choices([...RUN_OUTPUT_FORMATS])
        .default('text')
        .env(envName);
    option[RUN_OUTPUT_FORMAT_MARK] = true;

    return command.addOption(option);
};

/**
 * The command's path below the program, e.g. `qseow create-sheet-thumbnails`.
 *
 * @param {import('commander').Command} command - The acting command.
 *
 * @returns {string} The space-separated path.
 */
const commandPath = (command) => {
    const names = [];
    for (let current = command; current?.parent; current = current.parent) {
        names.unshift(current.name());
    }

    return names.join(' ');
};

/**
 * Switch the process into JSON output for a run command started with `--outputformat json`.
 * Does nothing for any other command or value.
 *
 * Refuses `-i` together with `json`, the way Commander refuses conflicting options: exit 1, the
 * message on stderr, nothing on stdout. The wizard asks its questions on stdout, which would
 * corrupt the very document the option asks for.
 *
 * @param {import('commander').Command} actionCommand - The command about to run.
 * @param {object} deps - What switching needs.
 * @param {() => void} deps.sendLogToStderr - Routes the console log to stderr.
 * @param {string|null} deps.toolVersion - The version the report states.
 * @param {(run: object) => void} [deps.begin] - Starts the JSON run. Injectable for tests.
 *
 * @returns {boolean} True if JSON output was switched on.
 */
export const applyRunOutputFormat = (
    actionCommand,
    { sendLogToStderr, toolVersion, begin = beginJsonRun }
) => {
    if (!actionCommand.options.some(isRunOutputFormatOption)) {
        return false;
    }

    const options = actionCommand.opts();
    if (options.outputformat !== 'json') {
        return false;
    }

    if (options[INTERACTIVE_OPTION_ATTRIBUTE] === true) {
        // Exits, through Commander's own error path: the same stream, code and version stamp as
        // any other refused command line. Named by where the value came from: set in the
        // environment (or a `.env` file), it is a variable the operator never typed here.
        const envName = actionCommand.options.find(isRunOutputFormatOption)?.envVar;
        actionCommand.error(
            actionCommand.getOptionValueSource('outputformat') === 'env' && envName
                ? `error: environment variable ${envName}=json cannot be used with option '-i, --interactive'. The wizard asks its questions on stdout, where the JSON report goes. Unset ${envName} (or remove it from the .env file) for the wizard run.`
                : "error: option '--outputformat json' cannot be used with option '-i, --interactive'. The wizard asks its questions on stdout, where the JSON report goes. Run the wizard without --outputformat, then add --outputformat json to the command line it shows."
        );
    }

    // First: from here on, nothing the run logs may reach stdout.
    sendLogToStderr();
    begin({
        command: commandPath(actionCommand),
        dryRun: options[DRY_RUN_OPTION_ATTRIBUTE] === true,
        toolVersion,
    });

    return true;
};

/**
 * Install the hook that applies `--outputformat json` before any command runs.
 *
 * On the program, not on each command, and **before `applyExtensions()`**: Commander runs
 * `preAction` hooks from the root down, in the order they were registered, and an extension's
 * `beforeAction` hook is a root hook too. Installed after it, a JSON run that an extension refused
 * would have logged its refusal to stdout before JSON mode existed.
 *
 * @param {import('commander').Command} program - The root command.
 * @param {object} deps - What switching needs; see {@link applyRunOutputFormat}.
 * @param {() => void} deps.sendLogToStderr - Routes the console log to stderr.
 * @param {string|null} deps.toolVersion - The version the report states.
 *
 * @returns {void}
 */
export const installRunOutputFormatHook = (program, { sendLogToStderr, toolVersion }) => {
    program.hook('preAction', (_hookedCommand, actionCommand) => {
        applyRunOutputFormat(actionCommand, { sendLogToStderr, toolVersion });
    });
};
