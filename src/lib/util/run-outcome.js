import { interruptExitCode } from './interrupt.js';

/**
 * What a run over apps accomplished, and the exit code that says so (issue #1090).
 *
 * Before this, the whole contract with a scheduler or CI pipeline was one bit: the app loop
 * returned `failed === 0`, and `runCommand` turned anything else into exit code 1. A nightly run
 * over 50 apps in which one app was mid-reload and a run in which the certificate had expired were
 * the same event. The loop already counted the failures; they were thrown away at the boundary -
 * the same loss as issue #862, one level up.
 *
 * So the loop now returns its counts as a {@link createRunOutcome run outcome}, and this module is
 * the one place that turns counts into a verdict. `runCommand` reads the exit code from here, and
 * the JSON run report reads the outcome word from here, so the two can never describe one run
 * differently.
 *
 * ## The table is public
 *
 * Exit codes are a versioned public interface (issue #1101): changing what a code means, or moving
 * an existing condition to a different code, is a breaking change. Adding a code for a genuinely
 * new condition is not.
 *
 * | Code | Meaning                                                                              |
 * | ---- | ------------------------------------------------------------------------------------ |
 * | 0    | Every selected app was processed successfully                                        |
 * | 1    | Nothing succeeded: the command line was refused, the run stopped before its first   |
 * |      | app, every app failed, or the run stopped itself because going on was unsafe         |
 * | 2    | Partial success: at least one app was processed, and at least one was not            |
 *
 * An interrupted run keeps the signal convention instead (129, 130, 143; see `interrupt.js`), and
 * a closed output pipe keeps 141 (`fatal-handlers.js`). Neither is a run outcome to grade.
 *
 * "Did not start" deliberately has no code of its own. A code a pipeline could branch on would
 * have to mean "do not retry", and it cannot: an unreachable server fails before the first app
 * just as a bad option does, while a missing browser or a refused sign-in fails inside every app.
 * The JSON report states it precisely instead (`outcome: "not-started"`, `appsAttempted: 0`).
 */

/**
 * The graded exit codes. Frozen, and documented on the doc site: see the table above.
 */
export const RUN_EXIT_CODES = Object.freeze({
    SUCCESS: 0,
    FAILED: 1,
    PARTIAL: 2,
});

/**
 * The run-level outcome words the JSON report carries, one per row of the table plus the two
 * conditions the table does not grade.
 *
 * Listed in full on the doc site. A consumer meeting a word it does not know must treat it as
 * "not success" - that is what lets a later release add one without a schema version bump.
 */
export const RUN_OUTCOMES = Object.freeze({
    SUCCESS: 'success',
    PARTIAL: 'partial',
    FAILED: 'failed',
    NOT_STARTED: 'not-started',
    INTERRUPTED: 'interrupted',
});

/**
 * The per-app outcome words.
 *
 * `partial` - at least one sheet's work landed and at least one sheet failed on its own (issue
 * #1096). Sheets skipped on purpose (`--exclude-sheet-*`, no icon to clear) do not make an app
 * partial. A lost session, an interrupt, or an app in which no sheet could be matched to a
 * thumbnail is never partial, however many sheets were done before it: see
 * {@link markSheetFailure}. It was listed from the start, before anything produced it, so the JSON
 * schema version did not change when it arrived.
 */
export const APP_OUTCOMES = Object.freeze({
    SUCCESS: 'success',
    PARTIAL: 'partial',
    FAILED: 'failed',
    INTERRUPTED: 'interrupted',
});

/**
 * Marks an error as one about individual sheets, not about the app: some sheets failed on
 * their own, and the session, the run and the rest of the app were fine (issue #1096).
 *
 * Only this mark lets an app be reported `partial` rather than `failed`. It goes on the error
 * that is thrown anyway, rather than replacing the throw with a returned value, so that a layer
 * which does not know about partial apps still sees the app fail: a mistake can make a partial
 * app read as failed, never as a success. The report decides partial from it, and only when the
 * app's entry also shows that some sheet's work landed.
 *
 * A lost session, an interrupt and a run in which no sheet could be matched to a thumbnail are
 * never marked. Each stops the app as a whole, however many sheets had succeeded before it.
 *
 * @param {Error} err - The error to mark.
 * @param {number} failed - How many sheets failed.
 *
 * @returns {Error} The same error, marked.
 */
export const markSheetFailure = (err, failed) => {
    err.sheetsFailed = failed;
    return err;
};

/**
 * Whether an error was marked by {@link markSheetFailure}: some sheets failed on their own.
 *
 * Read on the error itself, never down its cause chain. An error that wraps a sheet failure was
 * raised by something that went wrong around the sheets, so it is the app that failed.
 *
 * @param {unknown} err - What an app's processor threw.
 *
 * @returns {boolean} True when the error is a per-sheet failure.
 */
export const isSheetFailure = (err) =>
    err !== null &&
    typeof err === 'object' &&
    Number.isInteger(err.sheetsFailed) &&
    err.sheetsFailed > 0;

/**
 * Marks an object as a run outcome, so `runCommand` can tell one from the plain `true`/`false`
 * every other command returns. A string rather than a symbol so the mark survives a spread copy.
 */
const RUN_OUTCOME_KIND = 'bsi-run-outcome';

/**
 * Build a run outcome: the app loop's counts, carried to the exit code intact.
 *
 * @param {object} counts - What the loop did.
 * @param {number} counts.selected - Distinct apps the run was asked to process.
 * @param {number} counts.attempted - Apps the loop started. Zero when the run stopped before its
 *     first app - an empty selection included.
 * @param {number} counts.failed - Started apps that failed.
 * @param {number} [counts.partial] - Started apps that were partly done (issue #1096): some
 *     sheets' work landed and some sheets failed on their own.
 * @param {number} [counts.abandoned] - Started apps abandoned because the run was interrupted.
 * @param {boolean} [counts.stopped] - Whether the loop stopped itself because going on was unsafe
 *     (a failed owner restore under `--change-app-owner`, issue #1209).
 * @param {boolean} [counts.interrupted] - Whether a signal interrupted the run.
 *
 * @returns {Readonly<object>} The outcome. `succeeded` is derived, never passed, so it cannot
 *     disagree with the other counts.
 */
export const createRunOutcome = ({
    selected,
    attempted,
    failed,
    partial = 0,
    abandoned = 0,
    stopped = false,
    interrupted = false,
}) =>
    Object.freeze({
        kind: RUN_OUTCOME_KIND,
        selected,
        attempted,
        succeeded: Math.max(0, attempted - failed - partial - abandoned),
        partial,
        failed,
        abandoned,
        stopped,
        interrupted,
    });

/**
 * Whether a command's return value is a run outcome rather than a plain boolean.
 *
 * @param {unknown} value - What a command returned.
 *
 * @returns {boolean} True for a value built by {@link createRunOutcome}.
 */
export const isRunOutcome = (value) =>
    value !== null && typeof value === 'object' && value.kind === RUN_OUTCOME_KIND;

/**
 * Grade a run outcome: the outcome word and the exit code, decided together.
 *
 * The order of the checks is the table's precedence, and each one is a decision recorded in
 * issue #1090:
 *
 * 1. Interrupted wins over everything: the run did not finish, so there is nothing to grade, and
 *    the signal's own code (130, 143, 129) says who stopped it.
 * 2. No app started: the run did not start. Exit 1 - there is no separate code, see above.
 * 3. The run stopped itself because going on was unsafe: exit 1 even when earlier apps succeeded.
 *    An app may have been left with a temporary owner, and someone has to look.
 * 4. Nothing accomplished - no app succeeded or was partly done: exit 1.
 * 5. Every started app succeeded: exit 0.
 * 6. Anything in between: exit 2. A run whose apps were all only partly done lands here too.
 *
 * @param {object} outcome - From {@link createRunOutcome}.
 *
 * @returns {{outcome: string, exitCode: number}} A word from {@link RUN_OUTCOMES} and the code.
 */
export const gradeRun = (outcome) => {
    if (outcome.interrupted) {
        return { outcome: RUN_OUTCOMES.INTERRUPTED, exitCode: interruptExitCode() };
    }

    if (outcome.attempted === 0) {
        return { outcome: RUN_OUTCOMES.NOT_STARTED, exitCode: RUN_EXIT_CODES.FAILED };
    }

    if (outcome.stopped) {
        return { outcome: RUN_OUTCOMES.FAILED, exitCode: RUN_EXIT_CODES.FAILED };
    }

    if (outcome.succeeded + outcome.partial === 0) {
        return { outcome: RUN_OUTCOMES.FAILED, exitCode: RUN_EXIT_CODES.FAILED };
    }

    if (outcome.failed === 0 && outcome.partial === 0) {
        return { outcome: RUN_OUTCOMES.SUCCESS, exitCode: RUN_EXIT_CODES.SUCCESS };
    }

    return { outcome: RUN_OUTCOMES.PARTIAL, exitCode: RUN_EXIT_CODES.PARTIAL };
};

/**
 * The exit code any command's result stands for, before a signal is considered.
 *
 * A run outcome is graded by {@link gradeRun}. Every other result keeps its old meaning: `false`
 * is a failure, exit 1; anything else is success, exit 0. `runCommand` applies the same mapping
 * and then lets an interrupt win; the wizard uses this for its closing line, so the two never
 * disagree on whether a run succeeded.
 *
 * @param {unknown} result - What a command's run function returned.
 *
 * @returns {number} 0, 1 or 2 - or the interrupt code, for an outcome that says it was interrupted.
 */
export const resultExitCode = (result) => {
    if (isRunOutcome(result)) {
        return gradeRun(result).exitCode;
    }

    return result === false ? RUN_EXIT_CODES.FAILED : RUN_EXIT_CODES.SUCCESS;
};
