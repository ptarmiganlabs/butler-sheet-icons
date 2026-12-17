import { logger } from '../../globals.js';
import { isInterrupted } from './interrupt.js';
import { isAbortArtifact } from './abort-artifact.js';
import { createRunOutcome } from './run-outcome.js';

/**
 * Runs a per-app worker over a list of app IDs, isolating each app from the others and
 * keeping count of the ones that failed.
 *
 * This replaces four hand-written copies of the same loop. The copies had already
 * drifted - four different log prefixes, and none of them counted anything - so a run in
 * which every app failed was indistinguishable from a run in which every app succeeded.
 *
 * Nothing is thrown for a failed app: the point of the loop is that one bad app does not
 * stop the rest. What happened comes back as the return value instead.
 *
 * That return value is counted here rather than by each caller. All four callers applied the
 * identical rule, and four copies of it - destructure, comment and all - was itself enough
 * duplicated code to fail the quality gate on the very PR that introduced this helper. Since
 * issue #1090 it is the counts themselves, not a boolean: the verdict is `gradeRun`'s, in
 * `run-outcome.js`, so the exit code can say "some apps failed" as well as "all" or "none".
 *
 * The per-app worker is expected to log its own failure in detail before rethrowing; the
 * line logged here names the app and the reason, without repeating the stack.
 *
 * Callers must `return await` this, never a bare `return`. All four sit inside a
 * `try`/`catch`, and returning the promise unawaited hands it back before it settles - so
 * a rejection would skip the caller's own catch entirely rather than being logged there.
 *
 * @param {string[]} appIds - App IDs to process. Duplicates are removed, so an app named
 *     by both `--appid` and a collection is processed once.
 * @param {object} ctx - Logging context.
 * @param {string} ctx.logPrefix - Prefix for the per-app failure lines, e.g. `'CLOUD PROCESS APP'`.
 * @param {string} [ctx.action] - Verb for the per-app banner line, e.g. `plan` for a dry
 *     run. Defaults to `process`, so a dry run's log never claims to be processing.
 * @param {string} [ctx.emptySelectionHint] - Extra guidance logged when the list is empty,
 *     e.g. which options to check. An empty list is reported as an error, because it means
 *     the operator asked for work that did not happen.
 * @param {(appId: string, position: {n: number, total: number}) => Promise<unknown>} processApp -
 *     Worker invoked once per app. The position is the same 1-based `n` and
 *     total this loop prints in its `app n/total` line - handed to the worker
 *     so the log line, the live view's block and the committed board row all
 *     read one number from one owner (issue #1110), instead of each keeping
 *     a counter that agrees by convention.
 *
 * @returns {Promise<Readonly<object>>} The run outcome from `run-outcome.js`: how many apps
 *     were selected, started, failed, partly done and abandoned, and whether the loop stopped itself or was
 *     interrupted. Counts, not a verdict (issue #1090): this used to return `failed === 0`, and
 *     everything between "every app" and "no app" was lost at this boundary. `gradeRun` turns
 *     the counts into the exit code. An empty selection comes back with nothing attempted, which
 *     grades as a run that did not start - a failure, not a no-op.
 */
export const runOverApps = async (
    appIds,
    { logPrefix, emptySelectionHint, action = 'process' },
    processApp
) => {
    // An app named by both --appid and a collection must still be processed once.
    const uniqueAppIds = [...new Set(appIds)];

    logger.debug('Will process these app IDs:');
    uniqueAppIds.forEach((appId) => {
        logger.debug(appId);
    });

    if (uniqueAppIds.length === 0) {
        // Not the same as "nothing to do": the operator asked for apps and got none. An
        // unresolvable collection used to end here reporting success.
        logger.error(`No apps to process.${emptySelectionHint ? ` ${emptySelectionHint}` : ''}`);
        return createRunOutcome({ selected: 0, attempted: 0, failed: 0 });
    }

    let failed = 0;
    let partial = 0;
    let appNumber = 0;
    let abandoned = 0;
    let stopped = false;

    for (const appId of uniqueAppIds) {
        // The app boundary is where an interrupted run stops (issue #1107).
        // Checked before the banner line, so the log never announces an app
        // that was never touched - and before any write, which is the whole
        // point: every app past this line is one the operator can be told was
        // left exactly as it was.
        if (isInterrupted()) {
            const notStarted = uniqueAppIds.length - appNumber;
            logger.info('');
            logger.info(
                `Interrupted: stopping here. ${notStarted} of ${uniqueAppIds.length} app(s) were not started.`
            );
            break;
        }

        appNumber += 1;
        try {
            // Countable, and printed before the worker runs, so a run that
            // hangs hangs somewhere nameable: `app 3/7 <id>` with no line
            // after it says exactly where. A dry run keeps its verb - `plan
            // app 3/7` - so its log stays distinguishable from a real run.
            logger.info('');
            logger.info(
                `${action === 'process' ? 'app' : `${action} app`} ${appNumber}/${uniqueAppIds.length}  ${appId}`
            );

            await processApp(appId, { n: appNumber, total: uniqueAppIds.length });

            logger.verbose(`Done processing app ${appId}`);
        } catch (err) {
            // An app that was in flight when the signal arrived lands here
            // too: shutdown closes the browser under it, so its next await
            // rejects exactly like a real failure. It is not one, and must not
            // be counted as one - an operator who pressed Ctrl-C and reads
            // `1 failed` goes looking for a broken app that does not exist.
            // Reported at `info` with the cause still attached, because the
            // detail is occasionally worth having and never worth an error
            // line.
            //
            // Both halves of the condition matter. The flag alone said "any
            // error that happens to be unwinding when a signal lands is the
            // signal's doing" - so an app failing on a real server error at the
            // moment `docker stop` arrived was filed as abandoned, and its
            // failure vanished from the verdict entirely. `isAbortArtifact`
            // asks whether THIS error is one we caused.
            if (isInterrupted() && isAbortArtifact(err)) {
                abandoned += 1;
                logger.info(
                    `Interrupted while processing app ${appId} - it was abandoned: ${err?.message ?? err}`
                );
                continue;
            }

            // Partly done (issue #1096): the report marked it, having seen that some of the
            // app's work landed while some sheets failed on their own. Counted apart from a
            // failure, at warn: the per-sheet error lines above already say which sheets. A
            // failure that stops the run is never partial, whatever it carries.
            if (err?.appPartial && !err?.stopsRun) {
                partial += 1;
                logger.warn(
                    `${logPrefix}: App ${appId} was only partly processed: ${err?.message ?? err}`
                );
                continue;
            }

            failed += 1;
            logger.error(`${logPrefix}: Failed to process app ${appId}: ${err?.message ?? err}`);

            // The one exception to "one bad app does not stop the rest": a failure that makes
            // going on unsafe. Today that is only a failed owner restore under
            // --change-app-owner (issue #1209) - whatever broke it would most likely break the
            // next app's restore too, leaving another app with the wrong owner.
            if (err?.stopsRun) {
                stopped = true;
                const notStarted = uniqueAppIds.length - appNumber;
                logger.error(
                    `Stopping the run: ${err.stopReason ?? 'an app failed in a way that makes going on unsafe'}. ${notStarted} of ${uniqueAppIds.length} app(s) were not started.`
                );
                break;
            }
        }
    }

    if (failed > 0) {
        logger.error(`Failed to process ${failed} of ${uniqueAppIds.length} app(s)`);
    }

    if (partial > 0) {
        logger.warn(`Only partly processed ${partial} of ${uniqueAppIds.length} app(s)`);
    }

    if (abandoned > 0) {
        logger.info(`Abandoned ${abandoned} app(s) that were being processed when the run stopped`);
    }

    return createRunOutcome({
        selected: uniqueAppIds.length,
        attempted: appNumber,
        failed,
        partial,
        abandoned,
        stopped,
        interrupted: isInterrupted(),
    });
};
