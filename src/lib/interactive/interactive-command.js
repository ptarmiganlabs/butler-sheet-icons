import { Command, Option } from 'commander';
import { logger, appVersion } from '../../globals.js';
import { runCommand } from '../commands/run-command.js';
import { assertInteractiveCapable } from './tty.js';
import { isPromptCancellation } from './prompt-runtime.js';
import { runSelfTest } from './self-test.js';
import { runMenu } from './menu.js';
import { runInteractive } from './index.js';
import { leafCommandIn } from './command-tree.js';
import { withQuietLogging } from './quiet.js';
import { noteVersionShown } from '../util/early-stop.js';

/**
 * Run the self-test, treating a cancelled prompt as a normal way to leave.
 *
 * Ctrl-C during the prompt gallery is how a reviewer stops once they have seen
 * enough. Without this the library's own wording surfaces - "User force closed
 * the prompt with 0 null", verified by driving the gallery through a pty - and
 * a deliberate exit reads like a crash.
 *
 * @returns {Promise<boolean>} `true`, whether the gallery finished or was cancelled.
 */
const runSelfTestUnlessCancelled = async () => {
    try {
        return await runSelfTest();
    } catch (err) {
        if (isPromptCancellation(err)) {
            logger.info('Self-test cancelled.');

            return true;
        }

        throw err;
    }
};

/**
 * Show the menu and run whatever is chosen, treating Ctrl-C as leaving.
 *
 * The chosen command is looked up on the live root when there is one, so the wizard sees the
 * command as registered - including options a build contributed through the extension point
 * (#1159) - rather than a copy rebuilt from the builders that never heard of them.
 *
 * The console logger is pinned while questions are on screen, because winston
 * and the prompts share stdout and a log line landing mid-redraw corrupts it.
 * It is restored before the chosen command runs, so the worker's own output -
 * and `browser install`'s progress bar - behave exactly as they do from the
 * plain CLI.
 *
 * @param {import('commander').Command} [root] - The live root command, when the caller has it.
 *
 * @returns {Promise<boolean|object>} `true` when nothing was chosen or the wizard was cancelled.
 *     Otherwise what {@link runInteractive} returns: a boolean, or for the four run commands the
 *     run outcome (`run-outcome.js`) that `runCommand` grades into the exit code (issue #1090).
 */
const runWizardUnlessCancelled = async (root) => {
    try {
        const path = await withQuietLogging(() => runMenu());

        if (!path) {
            return true;
        }

        return await runInteractive({
            path,
            command: root ? leafCommandIn(root, path) : undefined,
        });
    } catch (err) {
        if (isPromptCancellation(err)) {
            logger.info('Cancelled. Nothing was changed.');

            return true;
        }

        throw err;
    }
};

/**
 * Handle the `interactive` command.
 *
 * @param {object} [options] - Parsed command options.
 * @param {import('commander').Command} [cmd] - The `interactive` command itself. Its parent is the
 *     live root, which is where a chosen command is looked up so the wizard sees it as registered.
 *
 * @returns {Promise<boolean>} `true` on success, `false` on failure.
 */
const handleInteractive = async (options = {}, cmd) => {
    // One unframed line, not logRunHeader: since the run headers moved into
    // the workers, a wizard-launched run prints the real header (wordmark
    // frame included, on the board rung) when it starts - a second framed
    // banner here would double the branding on every wizard session. The
    // version stays, because a wizard session that never runs a command is
    // still a support artefact.
    logger.info(`Butler Sheet Icons ${appVersion} - interactive wizard`);
    noteVersionShown();

    return runCommand(
        'INTERACTIVE MAIN 11',
        async () => {
            if (options.selfTest) {
                return runSelfTestUnlessCancelled();
            }

            // Fail fast rather than blocking on a stdin that will never
            // deliver. A wizard hanging inside a scheduled container run is an
            // outage, not a cosmetic problem, so this is checked before
            // anything else happens.
            assertInteractiveCapable();

            return runWizardUnlessCancelled(cmd?.parent);
        },
        // The guidance from assertInteractiveCapable is already a complete
        // explanation, so print it alone. The default handler would add the
        // error twice more and a stack trace, which is the noise issue #785
        // was about.
        (err) => {
            logger.error(err.message);
        }
    );
};

/**
 * Build the `interactive` command.
 *
 * A separate top-level `Command` with no required options, which is what lets
 * it sidestep the mandatory-option problem entirely: Commander checks for
 * missing mandatory options before any action handler runs, so putting an
 * interactive flag on a leaf command would hard-fail before reaching any
 * interactive code. Nothing about any existing command's parsing changes.
 *
 * @returns {Command} The configured command.
 */
export const buildInteractiveCommand = () => {
    const command = new Command('interactive');

    command
        .description(
            'Answer questions instead of assembling a command line.\nButler Sheet Icons asks what it needs, checks each answer as it is given, and shows the equivalent command line before running anything.'
        )
        .action(handleInteractive)
        .addOption(
            // Hidden because it is a diagnostic, not a feature: it exists to be
            // named in a support reply ("run this and paste the output") rather
            // than found in --help.
            new Option(
                '--self-test',
                'Report what this terminal supports and render every prompt type, without connecting to anything.'
            ).hideHelp()
        );

    return command;
};

export { handleInteractive };
