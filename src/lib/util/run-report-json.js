import { objectsStillToGiveBack, verdictCounts } from './run-report-render.js';
import { redactSensitivePatterns, redactValue } from './redact-secrets.js';
import { interruptSignal, interruptSource, isInterrupted } from './interrupt.js';
import { APP_OUTCOMES, RUN_OUTCOMES } from './run-outcome.js';
import { unmatchedInEveryApp } from './unmatched-sheet-selectors.js';

/**
 * The run report as JSON, for programs that run Butler Sheet Icons (issue #1090).
 *
 * Under `--outputformat json` a thumbnail or icon-removal run writes JSON lines to stdout: progress
 * while it runs (issue #1257), and when it ends a report of what it did. Everything else - the
 * log - goes to stderr. So
 * `docker run ... --outputformat json | jq` works with no bind mount, and a scheduler can read
 * which apps were updated without parsing log text.
 *
 * ## Newline-delimited, with the report last
 *
 * Stdout in this mode is newline-delimited JSON: one compact object per line, and the report is
 * always the **last** line, with `type: "run.done"`. The lines before it are progress, each with
 * its own `type` from {@link PROGRESS_TYPES}. They are built from the same report the live view
 * and the verdict render from, at the moments that report changes, by the same mappers the report
 * line uses - so a `sheet.done` line and the report's row for that sheet cannot disagree. Every
 * line carries `type`, `schemaVersion` and `time`. This is also why the report is never
 * pretty-printed, unlike `doctor check --outputformat json`: a pretty-printed object is not one
 * line.
 *
 * ## The document is versioned, the run report is not
 *
 * The object this module emits is a public interface: `schemaVersion` says which version of it a
 * consumer is reading. Fields may be added freely. Renaming or removing a field, or changing what
 * a field or one of its values means, bumps the version. The same rule `doctor check`'s JSON
 * document follows (`src/lib/doctor/render-json.js`), so an administrator learns it once.
 *
 * The internal run report in `run-report.js` is not that interface - its layout is internal under
 * issue #1101, and it keeps changing as the renderers need. {@link buildRunReportDocument} is the
 * one place it is mapped onto the document, so the two can move independently.
 *
 * Outcomes, not configuration: the document says what happened to which app. It leaves out the
 * plan's target, authentication and browser sections - the caller passed those in, they are where
 * certificate paths and URLs live, and every field included is one frozen under the version.
 *
 * ## Secrets
 *
 * The human log is redacted because winston's `sanitizeFormat` runs over every line on its way to
 * the console. This document never passes through winston, so redaction here is explicit and
 * unconditional, in the same two layers the doctor document uses: secret-named keys first, then
 * credential patterns inside every string (a password in a URL, a bearer token in an error
 * message).
 *
 * ## Exactly once, from whichever way out comes first
 *
 * A run can end five ways: it returns normally (`runCommand` emits), an extension refuses it before
 * it starts (the entry point emits), a signal ends it on a path that exits from the signal
 * handler - the second signal, the shutdown watchdog, or a signal outside the app loop - or it
 * crashes (`fatal-handlers.js` emits, with `outcome: "failed"` and exit code 1, beside the crash
 * dump). All of them call {@link emitJsonRunReportOnce}, and only the first one writes. The one
 * way out with no report is a command line Commander refused before any of this ran: exit code 1
 * with an empty stdout means that, and only that. A reader that has gone away gets nothing either,
 * but then there is no one left to read it: the run goes on without stdout and exits with its own
 * code (see {@link noteJsonStdoutClosed}), where a text run exits with 141. A closed stderr - the
 * log - is a stop like a signal: the run unwinds, this report says `source: "output"`, and the
 * process exits 141; if the report was already out, it keeps the report's code (issue #1275).
 *
 * ## State
 *
 * Module-level, like the pending verdict in `run-report.js` and the interrupt flag in
 * `interrupt.js`, and for the same reason: the signal handler has to reach it from outside the
 * run. It also deliberately imports nothing from `globals.js`: `run-live.js` and
 * `engine-session.js` read {@link isJsonRun}, and test suites that mock `globals.js` with a few
 * exports would otherwise fail to load. The version is handed in instead.
 */

/**
 * The version of the document this module emits. See the module comment for what bumps it.
 */
export const RUN_REPORT_SCHEMA_VERSION = 1;

/**
 * The `type` of the report line. The progress lines before it carry the types in
 * {@link PROGRESS_TYPES}; this one is always last.
 */
export const RUN_REPORT_TYPE = 'run.done';

/**
 * The `type` of each progress line (issue #1257), in the order a run writes them.
 *
 * - `run.start`: once, when the apps are selected and the plan is made, before the first app.
 * - `app.start`: when work on an app begins, with its position in the run.
 * - `app.open`: when the app is open and its sheets are listed: name and sheet count. Opening can
 *   take tens of seconds, which is why it is a line of its own. An app that fails to open has
 *   `app.start` and `app.done` but no `app.open`.
 * - `sheet.done`: one per row the report records for a sheet, when it records it.
 * - `app.done`: when work on the app ends, whatever the outcome.
 */
export const PROGRESS_TYPES = Object.freeze({
    RUN_START: 'run.start',
    APP_START: 'app.start',
    APP_OPEN: 'app.open',
    SHEET_DONE: 'sheet.done',
    APP_DONE: 'app.done',
});

/**
 * The `tool` field of `run.start` and `run.done`.
 */
const TOOL_NAME = 'butler-sheet-icons';

/**
 * The JSON run in progress, or null when this process is not producing one.
 *
 * `emitted` is set once the report line has been written (or given up on): nothing goes to stdout
 * after it. `stdoutClosed` is set when the reader of stdout has gone away (see
 * {@link noteJsonStdoutClosed}): the run goes on, writing nothing more to stdout.
 * `buildWarned` is set once a progress line could not be built and that was said on stderr.
 *
 * @type {{command: string, dryRun: boolean, toolVersion: string|null, startedAt: number,
 *     report: object|null, error: unknown, emitted: boolean, stdoutClosed: boolean,
 *     buildWarned: boolean, write: (text: string) => unknown}|null}
 */
let jsonRun = null;

/**
 * Start producing a JSON report for this run.
 *
 * Called once, before the command's action runs, by the `--outputformat` hook in
 * `run-output-format-option.js` - early enough that an extension refusing the run before it starts
 * is reported too.
 *
 * @param {object} run - The run.
 * @param {string} run.command - The command path, e.g. `qseow create-sheet-thumbnails`.
 * @param {boolean} [run.dryRun] - Whether this is a dry run.
 * @param {string|null} [run.toolVersion] - The Butler Sheet Icons version.
 * @param {number} [run.now] - Start time, injectable for tests.
 * @param {(text: string) => unknown} [run.write] - Where the run's lines go. Stdout; injectable
 *     for tests.
 *
 * @returns {void}
 */
export const beginJsonRun = ({
    command,
    dryRun = false,
    toolVersion = null,
    now = Date.now(),
    write = (text) => process.stdout.write(text),
}) => {
    jsonRun = {
        command,
        dryRun,
        toolVersion,
        startedAt: now,
        report: null,
        error: null,
        emitted: false,
        stdoutClosed: false,
        buildWarned: false,
        write,
    };
};

/**
 * Whether this process is producing a JSON report, so stdout must carry nothing else.
 *
 * Read by everything that would otherwise write to stdout directly: the rung decision, the live
 * view, the engine traffic dump, the entry point's early-stop line.
 *
 * @returns {boolean} True under `--outputformat json`.
 */
export const isJsonRun = () => jsonRun !== null;

/**
 * Whether this JSON run's report is out: written, or given up on because stdout had closed. From
 * then on the run has said how it ended, and the process exits with the code the report states.
 *
 * @returns {boolean} True once {@link emitJsonRunReportOnce} has run in a JSON run.
 */
export const isJsonRunReportOut = () => jsonRun?.emitted === true;

/**
 * Hand the run report to the JSON output. A no-op unless a JSON run is in progress.
 *
 * @param {object} report - From `createRunReport`.
 *
 * @returns {void}
 */
export const noteJsonRunReport = (report) => {
    if (jsonRun) {
        jsonRun.report = report;
    }
};

/**
 * Record the error that stopped the run, for the report's `error` field.
 *
 * The first one wins: it is the cause, and anything after it is usually its consequence. A no-op
 * unless a JSON run is in progress.
 *
 * @param {unknown} err - The error.
 *
 * @returns {void}
 */
export const noteJsonRunError = (err) => {
    if (jsonRun?.error === null && err !== null && err !== undefined) {
        jsonRun.error = err;
    }
};

/**
 * Forget the JSON run. For tests, which run many commands in one process.
 *
 * @returns {void}
 */
export const resetJsonRun = () => {
    jsonRun = null;
};

/**
 * Applies pattern redaction to every string in a value, however deeply nested.
 *
 * The second layer, after {@link redactValue} has blanked secret-named keys: this one catches the
 * credential inside an ordinary string. The same walk `doctor check`'s JSON uses.
 *
 * @param {unknown} value - The value to walk.
 *
 * @returns {unknown} The same shape, with every string redacted.
 */
const redactStrings = (value) => {
    if (typeof value === 'string') {
        return redactSensitivePatterns(value);
    }

    if (Array.isArray(value)) {
        return value.map(redactStrings);
    }

    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, redactStrings(entry)])
        );
    }

    return value;
};

/**
 * An epoch-millisecond time as ISO 8601, or null when there is none.
 *
 * @param {number|null|undefined} ms - The time.
 *
 * @returns {string|null} The ISO string.
 */
const isoTime = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * The message of whatever was thrown, without its stack: a stack is support material for the
 * log, not interface.
 *
 * @param {unknown} err - What was thrown.
 *
 * @returns {string} The message.
 */
const errorMessage = (err) => {
    if (err instanceof Error) {
        return err.message;
    }

    // A rejection with a plain object, which some libraries use, usually still carries a message:
    // read it as the crash dump does, rather than reporting `[object Object]`.
    if (typeof err?.message === 'string') {
        return err.message;
    }

    if (err !== null && (typeof err === 'object' || typeof err === 'function')) {
        return 'an object without a message was thrown';
    }

    // What is left is a primitive - a string, a number, undefined - which has a plain text form.
    return String(/** @type {string|number|boolean|bigint|symbol|null|undefined} */ (err));
};

/**
 * One app's outcome word, from the flags the app loop recorded on its entry.
 *
 * @param {object} entry - The app's report entry.
 * @param {object} run - Run facts.
 * @param {boolean} run.interrupted - Whether the run was interrupted.
 * @param {string|null} run.inFlightAppId - The app the loop was inside, if any.
 *
 * @returns {string} A word from {@link APP_OUTCOMES}.
 */
const appOutcome = (entry, { interrupted, inFlightAppId }) => {
    if (entry.failed) {
        return APP_OUTCOMES.FAILED;
    }

    // Set by the app loop when some sheets failed on their own and others' work landed (issue
    // #1096). Before the interrupt check: an app that was partly done when a signal arrived was
    // still partly done, and its failed sheets must not be filed as merely abandoned.
    if (entry.partial) {
        return APP_OUTCOMES.PARTIAL;
    }

    // The second clause is the forced exit (a second signal or the watchdog) on a dry run, where
    // nothing stamped the app the loop was still inside: it did not finish, so it is not a success.
    if (entry.interrupted || (interrupted && entry.id === inFlightAppId)) {
        return APP_OUTCOMES.INTERRUPTED;
    }

    return APP_OUTCOMES.SUCCESS;
};

/**
 * The report's app entries, plus the in-flight app when a forced exit caught it before it had an
 * entry of its own.
 *
 * @param {object|null} report - The run report.
 * @param {boolean} interrupted - Whether the run was interrupted.
 *
 * @returns {object[]} The entries.
 */
const appEntries = (report, interrupted) => {
    if (!report) {
        return [];
    }

    const entries = [...report.apps];
    const inFlight = report.inFlightAppId;

    if (interrupted && inFlight && !entries.some((entry) => entry.id === inFlight)) {
        entries.push({ id: inFlight, name: null, sheetCount: null, sheets: [] });
    }

    return entries;
};

/**
 * One sheet row of the report, as the document shows it: in `run.done`'s `apps[].sheets[]`, and,
 * with the app's id beside it, in a `sheet.done` line. One mapper for both, so they cannot differ.
 *
 * @param {object} sheet - A row from the app entry's `sheets`.
 *
 * @returns {{n: number, id: string|null, title: string, action: string, reason: string|null}}
 *     The row.
 */
const sheetDocument = (sheet) => ({
    n: sheet.n,
    id: sheet.id ?? null,
    title: sheet.title,
    action: sheet.action,
    reason: sheet.reason ?? null,
});

/**
 * One app of the report without its sheet rows, as the document shows it: in `run.done`'s
 * `apps[]`, and in an `app.done` line. One mapper for both.
 *
 * @param {object} entry - The app's report entry.
 * @param {object} run - Run facts, for {@link appOutcome}.
 * @param {boolean} run.interrupted - Whether the run was interrupted.
 * @param {string|null} run.inFlightAppId - The app the loop was inside, if any.
 *
 * @returns {object} The app.
 */
const appSummaryDocument = (entry, run) => ({
    id: entry.id,
    name: entry.name ?? null,
    outcome: appOutcome(entry, run),
    sheetCount: entry.sheetCount ?? null,
    // Null when it is not known (issue #1105), which is not the same as false.
    sectionAccess: entry.sectionAccess ?? null,
    sheetsUpdated: entry.sheetsUpdated ?? null,
    durationMs: entry.durationMs ?? null,
});

/**
 * The run's app selection, as the document shows it: in `run.start` and in `run.done`.
 *
 * @param {object|null|undefined} selection - The report's `selection`.
 *
 * @returns {object|null} The selection, or null when the run has none.
 */
const selectionDocument = (selection) => {
    if (!selection) {
        return null;
    }

    const selector = selection.selector ?? null;

    return {
        named: selection.named,
        fromSelector: selection.fromSelector,
        total: selection.total,
        selector: selector
            ? {
                  option: selector.option,
                  // A string whatever the number of values, as it was before there could be several.
                  value: selector.value,
                  values: selector.values.map(({ value, apps }) => ({ value, apps })),
              }
            : null,
    };
};

/**
 * What `--change-app-owner` did with each app's owner, as the document shows it (issue #1277).
 *
 * A run that is ended while an app has its temporary owner cannot give the app back, and a program
 * that has stopped reading the log never sees the line that says who owned it. So each entry holds
 * what giving the app back takes: who owned it (`from`), who may own it now (`to`), and which of
 * `to`'s own objects to give back afterwards. The log's instructions for the QMC are left out:
 * they are the same facts, written for a person.
 *
 * @param {object|null} report - The run report.
 *
 * @returns {object[]|null} One entry per app whose owner was looked at, in run order. Null when
 *     the run did not use the option, or ended before it had a plan.
 */
const appOwnersDocument = (report) => {
    const owners = report?.appOwners ?? [];

    if (owners.length === 0 && !report?.plan?.appOwner) {
        return null;
    }

    return owners.map((owner) => ({
        appId: owner.appId,
        appName: owner.appName,
        state: owner.state,
        from: owner.from,
        // Null on a dry run that cannot tell: with --skip-login only a sign-in shows who it is.
        to: owner.to,
        notGivenBack: objectsStillToGiveBack(owner).map(({ id, name, objectType }) => ({
            id,
            // The load script and the data model, for example, have no name.
            name: name || null,
            objectType,
        })),
    }));
};

/**
 * Build the JSON report document. Pure: the caller supplies everything, including the time.
 *
 * @param {object} input - The run.
 * @param {string} input.command - The command path, used when the run has no report.
 * @param {boolean} input.dryRun - Whether this is a dry run, likewise.
 * @param {string|null} input.toolVersion - The Butler Sheet Icons version.
 * @param {number} input.startedAt - When the command started, epoch ms.
 * @param {object|null} input.report - The run report, or null when the run stopped before it
 *     had one.
 * @param {unknown} input.error - The error that stopped the run, if any.
 * @param {string} input.outcome - A word from {@link RUN_OUTCOMES}.
 * @param {number} input.exitCode - The process exit code.
 * @param {number} input.now - The current time, epoch ms.
 *
 * @returns {object} The document, redacted.
 */
export const buildRunReportDocument = ({
    command,
    dryRun,
    toolVersion,
    startedAt,
    report,
    error,
    outcome,
    exitCode,
    now,
}) => {
    const interrupted = outcome === RUN_OUTCOMES.INTERRUPTED;
    const inFlightAppId = report?.inFlightAppId ?? null;
    const apps = appEntries(report, interrupted).map((entry) => ({
        ...appSummaryDocument(entry, { interrupted, inFlightAppId }),
        sheets: (entry.sheets ?? []).map(sheetDocument),
    }));

    const countApps = (word) => apps.filter((app) => app.outcome === word).length;
    const selected = report?.selection?.total ?? 0;

    const document = {
        type: RUN_REPORT_TYPE,
        schemaVersion: RUN_REPORT_SCHEMA_VERSION,
        time: isoTime(now),
        tool: TOOL_NAME,
        toolVersion,
        command: report?.command ?? command,
        dryRun: report?.dryRun ?? dryRun,
        startedAt: isoTime(report?.startedAt ?? startedAt),
        finishedAt: isoTime(report?.finishedAt ?? now),
        outcome,
        exitCode,
        appsAttempted: apps.length,
        interrupted: interrupted
            ? {
                  signal: report?.interrupted?.signal ?? interruptSignal() ?? null,
                  // `signal`, or `stdin` for a stop requested on standard input (issue #1258),
                  // whose signal is null.
                  source: report?.interrupted?.source ?? interruptSource() ?? null,
              }
            : null,
        stopped: report?.stopped
            ? { appId: report.stopped.appId, reason: report.stopped.reason ?? null }
            : null,
        error: error === null || error === undefined ? null : { message: errorMessage(error) },
        selection: selectionDocument(report?.selection),
        counts: {
            apps: {
                selected,
                attempted: apps.length,
                succeeded: countApps(APP_OUTCOMES.SUCCESS),
                partial: countApps(APP_OUTCOMES.PARTIAL),
                failed: countApps(APP_OUTCOMES.FAILED),
                interrupted: countApps(APP_OUTCOMES.INTERRUPTED),
                notStarted: Math.max(0, selected - apps.length),
            },
            sheets: verdictCounts({ apps: report?.apps ?? [] }),
        },
        // Null rather than an empty list when no app's sheets were checked (issue #1280): an empty
        // list tells a program that every value matched, which such a run cannot know.
        unmatchedSheetSelectors: unmatchedInEveryApp(report?.apps ?? []).selectors,
        appOwners: appOwnersDocument(report),
        apps,
    };

    return redactStrings(redactValue(document));
};

/**
 * The outcome word when the caller had no graded outcome to give: a command that returned
 * `false` or threw. Decided from what the run got as far as.
 *
 * @param {number} exitCode - The exit code already decided.
 * @param {object|null} report - The run report, if the run got far enough to have one.
 *
 * @returns {string} A word from {@link RUN_OUTCOMES}.
 */
const inferOutcome = (exitCode, report) => {
    if (isInterrupted()) {
        return RUN_OUTCOMES.INTERRUPTED;
    }

    if (exitCode === 0) {
        return RUN_OUTCOMES.SUCCESS;
    }

    return report?.apps?.length > 0 ? RUN_OUTCOMES.FAILED : RUN_OUTCOMES.NOT_STARTED;
};

/**
 * Say something on stderr without the logger, which this module cannot import (see the module
 * comment). Never throws.
 *
 * @param {string} message - What to say.
 *
 * @returns {void}
 */
const warnOnStderr = (message) => {
    try {
        process.stderr.write(`butler-sheet-icons: ${redactSensitivePatterns(message)}\n`);
    } catch {
        // Nowhere left to say it.
    }
};

/**
 * Note that the reader of stdout has gone away, and keep the run going.
 *
 * Called by `fatal-handlers.js` when stdout reports a broken pipe. Outside a JSON run that ends the
 * process with exit code 141 (issue #1019). In a JSON run stdout carries only these lines, so a
 * reader that stops reading - `| head -n 1`, or a monitor that disconnects - is no reason to stop
 * the work halfway through an app, or to skip signing out of Qlik Sense. The run finishes, writes
 * nothing more to stdout, and exits with its own code. It is said once, on stderr, where the log
 * is.
 *
 * @returns {boolean} True when a JSON run took the closed stdout over; false otherwise, so the
 *     caller ends the process as before.
 */
export const noteJsonStdoutClosed = () => {
    if (!jsonRun) {
        return false;
    }

    if (!jsonRun.stdoutClosed) {
        jsonRun.stdoutClosed = true;
        warnOnStderr(
            'standard output was closed by its reader. The run goes on, and its remaining JSON lines, the run report included, are not written.'
        );
    }

    return true;
};

/**
 * Write one line to stdout for the JSON run: redacted, compact, never throwing.
 *
 * Built by the same mappers as the report and redacted the same two ways, so a progress line can
 * carry nothing the report would not. Nothing is written once the report is out (`emitted`) or
 * the reader has gone (`stdoutClosed`).
 *
 * The line is built here, inside the guard, not by the caller: the emitters run in the run loop's
 * `finally` blocks, where a throw would replace the app's own error, and in every text run, which
 * has no use for the line at all.
 *
 * @param {() => object} buildLine - Builds the line, `type` first. Called only when the line is
 *     to be written.
 *
 * @returns {boolean} True if the line was written.
 */
const writeJsonLine = (buildLine) => {
    if (!jsonRun || jsonRun.emitted || jsonRun.stdoutClosed) {
        return false;
    }

    let text;
    try {
        text = `${JSON.stringify(redactStrings(redactValue(buildLine())))}\n`;
    } catch (err) {
        // Said once: a defect that breaks one line usually breaks them all, and one warning per
        // sheet would bury the log.
        if (!jsonRun.buildWarned) {
            jsonRun.buildWarned = true;
            warnOnStderr(`could not build a JSON progress line: ${errorMessage(err)}`);
        }
        return false;
    }

    try {
        jsonRun.write(text);
    } catch {
        // A stdout that cannot be written has nobody reading it; the closed-pipe case reaches
        // noteJsonStdoutClosed through the stream's own `error` event.
        return false;
    }

    return true;
};

/**
 * Write a progress line (issue #1257). A no-op unless a JSON run is in progress, and never
 * throwing: the fields are built only then, inside {@link writeJsonLine}'s guard.
 *
 * @param {string} type - A word from {@link PROGRESS_TYPES}.
 * @param {() => object} buildFields - Builds what the line says besides its type, version and
 *     time.
 *
 * @returns {void}
 */
const emitProgress = (type, buildFields) => {
    writeJsonLine(() => ({
        type,
        schemaVersion: RUN_REPORT_SCHEMA_VERSION,
        time: isoTime(Date.now()),
        ...buildFields(),
    }));
};

/**
 * `run.start`: the apps are selected and the plan is made, and the first app is next.
 *
 * Sheet counts are not known yet: each app's arrives with its `app.open`.
 *
 * @param {object} report - The run report, with its selection recorded.
 * @param {string[]} appIds - The apps in the order the run will work on them, each once.
 *
 * @returns {void}
 */
export const emitRunStart = (report, appIds) => {
    emitProgress(PROGRESS_TYPES.RUN_START, () => ({
        tool: TOOL_NAME,
        toolVersion: jsonRun?.toolVersion ?? null,
        command: report.command,
        dryRun: report.dryRun,
        selection: selectionDocument(report.selection),
        appIds: [...appIds],
    }));
};

/**
 * `app.start`: work on an app begins.
 *
 * @param {string} appId - The app.
 * @param {{n: number, total: number}} [position] - Its 1-based place in the run, and the run's
 *     size. `runOverApps` always passes it.
 *
 * @returns {void}
 */
export const emitAppStart = (appId, position) => {
    emitProgress(PROGRESS_TYPES.APP_START, () => ({
        appId,
        n: position?.n ?? null,
        total: position?.total ?? null,
    }));
};

/**
 * `app.open`: the app is open and its sheets are listed.
 *
 * @param {object} entry - The app's new report entry.
 *
 * @returns {void}
 */
export const emitAppOpen = (entry) => {
    emitProgress(PROGRESS_TYPES.APP_OPEN, () => ({
        appId: entry.id,
        name: entry.name ?? null,
        sheetCount: entry.sheetCount ?? null,
        sectionAccess: entry.sectionAccess ?? null,
    }));
};

/**
 * `sheet.done`: the report has recorded a row for a sheet. The row as `run.done` shows it, with
 * the app's id beside it; the sheet's own id is `sheetId` on this line, so that `id` never means
 * two things on one line.
 *
 * @param {object} appEntry - The app's report entry.
 * @param {object} row - The row just recorded.
 *
 * @returns {void}
 */
export const emitSheetDone = (appEntry, row) => {
    emitProgress(PROGRESS_TYPES.SHEET_DONE, () => {
        const { id, ...sheet } = sheetDocument(row);
        return { appId: appEntry.id, sheetId: id, ...sheet };
    });
};

/**
 * `app.done`: work on the app has ended. The app as `run.done` shows it, without its sheet rows,
 * which went out as `sheet.done` lines; the app's id is `appId` here, as on every other app line.
 *
 * Written once the app is no longer in flight, so its outcome is decided the way `run.done` will
 * decide it: `failed`, `interrupted`, or `success`.
 *
 * @param {object} entry - The app's report entry.
 *
 * @returns {void}
 */
export const emitAppDone = (entry) => {
    emitProgress(PROGRESS_TYPES.APP_DONE, () => {
        const { id, ...app } = appSummaryDocument(entry, {
            interrupted: false,
            inFlightAppId: null,
        });
        return { appId: id, ...app };
    });
};

/**
 * Write the JSON report line to stdout, at most once per run, and only for a JSON run.
 *
 * Never throws. It is called from `finally` blocks and the signal handler's exit path, where a
 * throw would turn an ordinary end into a crash report; and a stdout that can no longer be
 * written to has nobody reading it. When the reader has already gone ({@link
 * noteJsonStdoutClosed}) nothing is written, and the call says so by returning false.
 *
 * @param {object} [end] - How the run ended.
 * @param {number} end.exitCode - The exit code the process will end with.
 * @param {string} [end.outcome] - A word from {@link RUN_OUTCOMES}, when the caller graded the
 *     run; inferred from the exit code and the report otherwise.
 * @param {(text: string) => void} [end.write] - Where the line goes. The run's own writer
 *     (stdout) by default; injectable for tests.
 * @param {number} [end.now] - The current time, injectable for tests.
 *
 * @returns {boolean} True if this call wrote the report.
 */
export const emitJsonRunReportOnce = ({
    exitCode,
    outcome = null,
    write = null,
    now = Date.now(),
} = {}) => {
    if (!jsonRun || jsonRun.emitted) {
        return false;
    }

    // Set first, so no progress line can follow the report - not even one from code still
    // unwinding after a signal handler wrote it.
    jsonRun.emitted = true;

    if (jsonRun.stdoutClosed) {
        return false;
    }

    let line;
    try {
        const document = buildRunReportDocument({
            command: jsonRun.command,
            dryRun: jsonRun.dryRun,
            toolVersion: jsonRun.toolVersion,
            startedAt: jsonRun.startedAt,
            report: jsonRun.report,
            error: jsonRun.error,
            outcome: outcome ?? inferOutcome(exitCode, jsonRun.report),
            exitCode,
            now,
        });
        line = `${JSON.stringify(document)}\n`;
    } catch (err) {
        // A report that cannot be built is a defect, and the caller is about to see an empty
        // stdout with no explanation - so it is said, on the stream the log is on.
        warnOnStderr(`could not build the JSON run report: ${errorMessage(err)}`);
        return false;
    }

    try {
        (write ?? jsonRun.write)(line);
    } catch {
        // See the function comment: a stdout that cannot be written has nobody reading it.
        return false;
    }

    return true;
};
