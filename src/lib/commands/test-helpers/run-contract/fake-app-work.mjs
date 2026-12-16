/**
 * What the faked per-app functions do in place of opening an app (issue #1090 run-contract tests).
 *
 * Driven by the environment of the spawned CLI:
 * - `BSI_FAKE_FAIL_APPS`: app ids that fail, comma separated.
 * - `BSI_FAKE_FAIL_MESSAGE`: the message they fail with - the secrets probe puts credentials here.
 * - `BSI_FAKE_SLOW_APPS`: app ids that keep working until the run is interrupted (or 20 s pass),
 *   for the signal tests. Interrupted, they reject the way a real app does when shutdown closes
 *   its browser.
 *
 * Every app writes `FAKE-APP-START <id>` to stderr as it starts, so a test knows when to signal.
 */
import { addAppToReport, recordAppOutcome, recordPlannedSheet } from '../../../util/run-report.js';
import { isInterrupted } from '../../../util/interrupt.js';

const listFrom = (name) =>
    (process.env[name] ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
    const entry = report
        ? addAppToReport(report, { id: appId, name: `Fake app ${appId}`, sheetCount: 1 })
        : null;

    if (listFrom('BSI_FAKE_SLOW_APPS').includes(appId)) {
        const until = Date.now() + 20000;
        while (!isInterrupted() && Date.now() < until) {
            await sleep(25);
        }

        // What a real app's last await rejects with when shutdown closes its browser under it.
        if (isInterrupted()) {
            throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
        }
    }

    if (listFrom('BSI_FAKE_FAIL_APPS').includes(appId)) {
        throw new Error(process.env.BSI_FAKE_FAIL_MESSAGE || `fake failure in app ${appId}`);
    }

    recordAppOutcome(entry, {
        sheetsUpdated: 1,
        imagesDir: `fake-images/${appId}`,
        imageFileNames: ['sheet-1.png'],
    });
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

    recordPlannedSheet(entry, {
        n: 1,
        title: 'Fake sheet',
        excludeSheet: false,
        excludeReason: null,
        blurSheet: false,
        blurReason: null,
    });
};
