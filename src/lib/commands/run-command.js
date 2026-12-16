import { logger } from '../../globals.js';
import { logError } from '../util/log-error.js';
import { restoreLiveTerminal } from '../util/run-live.js';
import { isInterrupted, interruptExitCode } from '../util/interrupt.js';
import { gradeRun, isRunOutcome, RUN_OUTCOMES } from '../util/run-outcome.js';
import { emitJsonRunReportOnce, noteJsonRunError } from '../util/run-report-json.js';
import { releaseStdinStop } from '../util/stdin-stop.js';

/**
 * Runs a command implementation on behalf of a Commander action handler, and makes its
 * outcome visible in the process exit code.
 *
 * Every command in Butler Sheet Icons returns a boolean saying whether it succeeded, and
 * before this existed every handler threw that boolean away. `process.exitCode` was set
 * nowhere in the codebase, so a run in which every app failed exited 0 - indistinguishable
 * from a clean run to any scheduler, CI job or shell script.
 *
 * A thrown error is treated the same as `false`: logged, exit code 1, no rethrow. Letting
 * it escape would reach the `unhandledRejection` handler in `butler-sheet-icons.js`, which
 * writes a crash dump - the wrong response to an operational failure such as an
 * unreachable server.
 *
 * The four commands that run over apps return more than a boolean: a run outcome with the
 * app loop's counts (`run-outcome.js`, issue #1090). Those are graded here into the exit-code
 * table - 0 every app processed, 1 nothing succeeded, 2 some apps failed - instead of being
 * collapsed to pass/fail on the way, which is the loss issue #862 fixed one level down.
 *
 * Under `--outputformat json` this is also where a normal end writes the JSON run report, in
 * the `finally`, once the exit code is final. A no-op for every other command.
 *
 * @param {string} logPrefix - Prefix for error lines, e.g. `'CLOUD MAIN 3'`. Kept
 *     per-handler so existing log output stays greppable.
 * @param {() => Promise<boolean>} run - The command implementation to invoke.
 * @param {(err: unknown) => void} [onError] - Replaces the default error logging. Used by
 *     handlers whose command already explained the failure, where repeating it made the
 *     output unreadable (issue #785).
 *
 * @returns {Promise<unknown>} What the command returned, or `false` if it threw. A run outcome
 *     is returned as a boolean instead: `true` exactly when its exit code is 0.
 */
export const runCommand = async (logPrefix, run, onError) => {
    // The run's outcome word for the JSON report, when the command graded one. Left null for a
    // plain `false` or a throw, which the report infers from how far the run got.
    let outcome = null;

    try {
        const result = await run();

        if (isRunOutcome(result)) {
            const graded = gradeRun(result);
            outcome = graded.outcome;

            // Set only when non-zero, like every other path here: a run that succeeded must not
            // clear a code something else in the process had a reason to set.
            if (graded.exitCode !== 0) {
                process.exitCode = graded.exitCode;
            }
            logger.verbose(
                `${logPrefix}: run outcome ${graded.outcome}, exit code ${graded.exitCode}`
            );

            return graded.exitCode === 0;
        }

        if (result === false) {
            process.exitCode = 1;
            logger.verbose(`${logPrefix}: command reported failure, exit code set to 1`);
            return false;
        }

        logger.debug(`${logPrefix}: command completed successfully`);
        return result;
    } catch (err) {
        process.exitCode = 1;
        noteJsonRunError(err);

        if (onError) {
            onError(err);
            return false;
        }

        logError(logPrefix, err);

        return false;
    } finally {
        // First: the run is over, so `--stop-on-stdin` stops reading standard input (issue
        // #1258). Left open, the pipe would keep the process alive until the parent closed it,
        // and the close would then count as a stop - a run that did its job would exit 143. A
        // no-op unless the option started a reader.
        releaseStdinStop();

        // The completion half of the live view's terminal-restore hook
        // (issue #1075): whatever the command did or threw, the cursor and
        // the console transport are back before control returns to the
        // shell. A no-op for every command that never started a live view;
        // the crash half lives in installFatalHandlers.
        restoreLiveTerminal();

        // In the `finally`, and last, so it wins over both branches above
        // (issue #1107). An interrupted run can legitimately report success -
        // the app loop stops at a boundary, so nothing need have failed - and
        // exiting 0 there would tell a scheduler the run did its job when the
        // operator had just stopped it. 130 for SIGINT, 143 for SIGTERM.
        if (isInterrupted()) {
            process.exitCode = interruptExitCode();
            outcome = RUN_OUTCOMES.INTERRUPTED;
        }

        // After the exit code is final, so the report states the code the process ends with.
        // Never throws: a `finally` that throws would turn the end of a run into a crash report.
        emitJsonRunReportOnce({ exitCode: process.exitCode ?? 0, outcome });
    }
};
