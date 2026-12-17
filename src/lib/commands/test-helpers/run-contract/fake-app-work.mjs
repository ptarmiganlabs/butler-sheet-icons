/**
 * What the faked per-app functions do in place of opening an app (issue #1090 run-contract tests).
 *
 * Driven by the environment of the spawned CLI:
 * - `BSI_FAKE_FAIL_APPS`: app ids that fail, comma separated.
 * - `BSI_FAKE_FAIL_MESSAGE`: the message they fail with - the secrets probe puts credentials here.
 * - `BSI_FAKE_PARTIAL_APPS`: app ids that are only partly done (issue #1096): of their two sheets,
 *   one gets its thumbnail and one fails, so the app throws a marked sheet failure after recording
 *   the one that landed - as a real app does.
 * - `BSI_FAKE_SLOW_APPS`: app ids that keep working until the run is interrupted (or 20 s pass),
 *   for the signal tests. Interrupted, they reject the way a real app does when shutdown closes
 *   its browser.
 * - `BSI_FAKE_APP_DELAY_MS`: how long every app takes, so a test can act while the run is going.
 * - `BSI_FAKE_SHUTDOWN_DELAY_MS`: how long a slow app takes to unwind once interrupted, as a real
 *   browser close does, so a test can act while the run is shutting down (issue #1258).
 * - `BSI_FAKE_LOG_EVERY_MS`: how often a slow app writes a log line while it works, as a real app
 *   logs per sheet, so a log stream closed mid-app is noticed mid-app (issue #1275).
 * - `BSI_FAKE_UNCAUGHT_EPIPE_APPS`: app ids whose work waits on a callback that throws an uncaught
 *   `EPIPE` before it can settle that wait, so the app never finishes and nothing is left to keep
 *   the process alive (issue #1275, a Copilot review case).
 *
 * Every app writes `FAKE-APP-START <id>` to stderr as it starts, so a test knows when to signal,
 * and `FAKE-APP-END <id>` when it is done, failed or not.
 *
 * An app that does not fail records one sheet, the same one in a real run and a dry run, as a
 * real run records a sheet only once its images exist (issue #1257's tests compare the two).
 */
import { addAppToReport, recordAppOutcome, recordPlannedSheet } from '../../../util/run-report.js';
import { isInterrupted } from '../../../util/interrupt.js';
import { markSheetFailure } from '../../../util/run-outcome.js';
import { logger } from '../../../../globals.js';

const listFrom = (name) =>
    (process.env[name] ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The one sheet every fake app has, as a planner or processor hands it to the report.
 *
 * @param {string} appId - The app.
 *
 * @returns {object} The planned sheet.
 */
const fakeSheet = (appId) => ({
    n: 1,
    id: `${appId}-sheet-1`,
    title: 'Fake sheet',
    excludeSheet: false,
    excludeReason: null,
    blurSheet: false,
    blurReason: null,
});

/**
 * Stands in for processing one app.
 *
 * @param {string} appId - The app.
 * @param {object|null} report - The run report.
 *
 * @returns {Promise<void>} Resolves when the app is done; rejects for a failing app.
 */
export const fakeProcessApp = async (appId, report) => {
    process.stderr.write(`FAKE-APP-START ${appId}\n`);
    try {
        if (listFrom('BSI_FAKE_UNCAUGHT_EPIPE_APPS').includes(appId)) {
            await waitOnACallbackThatThrows();
        }

        await fakeAppWork(appId, report);
    } finally {
        process.stderr.write(`FAKE-APP-END ${appId}\n`);
    }
};

/**
 * A wait that never ends: the timer callback that would settle it throws an uncaught `EPIPE`
 * first, as a write that bypasses the stream objects can. Once the timer has fired, nothing in
 * it keeps the process alive.
 *
 * @returns {Promise<void>} Never settles.
 */
const waitOnACallbackThatThrows = () =>
    new Promise(() => {
        setTimeout(() => {
            throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' });
        }, 50);
    });

/**
 * The work {@link fakeProcessApp} stands in for.
 *
 * @param {string} appId - The app.
 * @param {object|null} report - The run report.
 *
 * @returns {Promise<void>} Resolves when the app is done; rejects for a failing app.
 */
const fakeAppWork = async (appId, report) => {
    const partial = listFrom('BSI_FAKE_PARTIAL_APPS').includes(appId);
    const entry = report
        ? addAppToReport(report, {
              id: appId,
              name: `Fake app ${appId}`,
              sheetCount: partial ? 2 : 1,
          })
        : null;

    const delayMs = Number(process.env.BSI_FAKE_APP_DELAY_MS ?? 0);
    if (delayMs > 0) {
        await sleep(delayMs);
    }

    if (listFrom('BSI_FAKE_SLOW_APPS').includes(appId)) {
        const until = Date.now() + 20000;
        const logEveryMs = Number(process.env.BSI_FAKE_LOG_EVERY_MS ?? 0);
        let nextLogAt = Date.now() + logEveryMs;
        while (!isInterrupted() && Date.now() < until) {
            if (logEveryMs > 0 && Date.now() >= nextLogAt) {
                logger.info(`Fake app ${appId}: still capturing sheets`);
                nextLogAt = Date.now() + logEveryMs;
            }

            await sleep(25);
        }

        // What a real app's last await rejects with when shutdown closes its browser under it.
        if (isInterrupted()) {
            const shutdownMs = Number(process.env.BSI_FAKE_SHUTDOWN_DELAY_MS ?? 0);
            if (shutdownMs > 0) {
                process.stderr.write(`FAKE-APP-UNWINDING ${appId}\n`);
                await sleep(shutdownMs);
            }

            throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
        }
    }

    if (listFrom('BSI_FAKE_FAIL_APPS').includes(appId)) {
        throw new Error(process.env.BSI_FAKE_FAIL_MESSAGE || `fake failure in app ${appId}`);
    }

    if (entry) {
        recordPlannedSheet(entry, fakeSheet(appId));
    }

    recordAppOutcome(entry, {
        sheetsUpdated: 1,
        imagesDir: `fake-images/${appId}`,
        imageFileNames: ['sheet-1.png'],
    });

    if (partial) {
        throw markSheetFailure(new Error(`Failed to update 1 of 2 sheet(s) in app ${appId}`), 1);
    }
};

/**
 * Stands in for planning one app under `--dry-run`.
 *
 * @param {string} appId - The app.
 * @param {object} report - The run report.
 *
 * @returns {Promise<void>} Resolves when the app's plan is recorded; rejects for a failing app.
 */
export const fakePlanApp = async (appId, report) => {
    const entry = addAppToReport(report, { id: appId, name: `Fake app ${appId}`, sheetCount: 1 });

    if (listFrom('BSI_FAKE_FAIL_APPS').includes(appId)) {
        throw new Error(process.env.BSI_FAKE_FAIL_MESSAGE || `fake failure in app ${appId}`);
    }

    recordPlannedSheet(entry, fakeSheet(appId));
};
