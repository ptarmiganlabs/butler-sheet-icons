import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';

import {
    RUN_REPORT_SCHEMA_VERSION,
    PROGRESS_TYPES,
    beginJsonRun,
    isJsonRun,
    isJsonRunReportOut,
    noteJsonRunReport,
    noteJsonRunError,
    noteJsonStdoutClosed,
    resetJsonRun,
    emitJsonRunReportOnce,
    emitRunStart,
    emitAppStart,
    emitAppOpen,
    emitSheetDone,
    emitAppDone,
    buildRunReportDocument,
} from '../run-report-json.js';
import {
    createRunReport,
    buildAppSelector,
    recordSelection,
    addAppToReport,
    recordAppOwner,
    recordSheetDecision,
} from '../run-report.js';
import { INTERRUPT_SOURCES, markInterrupted, resetInterruptState } from '../interrupt.js';

const T0 = Date.parse('2026-12-15T10:00:00.000Z');
const T1 = Date.parse('2026-12-15T10:05:00.000Z');

/** The tag that both apps of {@link twoAppReport} carry. */
const SELECTOR = buildAppSelector('qliksensetag', [
    { value: 'nightly', appIds: ['app-1', 'app-2'] },
]);

/**
 * Captures what the emitter writes, instead of stdout.
 *
 * @returns {{write: Function, lines: () => string[], text: () => string}} The capture.
 */
const capture = () => {
    const chunks = [];

    return {
        write: (text) => chunks.push(text),
        text: () => chunks.join(''),
        lines: () => chunks.join('').split('\n').filter(Boolean),
    };
};

/**
 * A real run report with two apps: one fully processed, one failed.
 *
 * @returns {object} The report.
 */
const twoAppReport = () => {
    const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
    report.startedAt = T0;
    report.finishedAt = T1;
    recordSelection(report, {
        namedAppIds: ['app-1'],
        selectorAppIds: ['app-1', 'app-2'],
        selector: SELECTOR,
    });

    const ok = addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 2 });
    recordSheetDecision(ok, { n: 1, id: 'sheet-o', title: 'Overview', action: 'update' });
    recordSheetDecision(ok, {
        n: 2,
        id: 'sheet-d',
        title: 'Drafts',
        action: 'skip',
        reason: 'exclude-sheet-tag',
    });
    ok.sheetsUpdated = 1;
    ok.durationMs = 4200;

    addAppToReport(report, { id: 'app-2', name: 'Finance', sheetCount: 3 }).failed = true;

    // The plan carries configuration the document deliberately leaves out.
    report.plan = {
        target: { platform: 'qseow', host: 'sense.example.com' },
        auth: { certFile: '/secret/certs/client.pem' },
    };

    return report;
};

beforeEach(() => {
    resetJsonRun();
    resetInterruptState();
});

afterEach(() => {
    resetJsonRun();
    resetInterruptState();
});

describe('outside a JSON run', () => {
    test('nothing is written, so every other command keeps its stdout', () => {
        const out = capture();

        expect(isJsonRun()).toBe(false);
        expect(emitJsonRunReportOnce({ exitCode: 0, write: out.write })).toBe(false);
        expect(out.text()).toBe('');
    });

    test('noting a report or an error is harmless', () => {
        expect(() => noteJsonRunReport(twoAppReport())).not.toThrow();
        expect(() => noteJsonRunError(new Error('x'))).not.toThrow();
        expect(isJsonRun()).toBe(false);
    });

    test('no report is ever out (issue #1275)', () => {
        expect(isJsonRunReportOut()).toBe(false);
    });
});

describe('whether the report is out (issue #1275)', () => {
    test('not while the run goes on, and from the moment it is written', () => {
        const out = capture();
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', write: out.write });

        expect(isJsonRunReportOut()).toBe(false);
        emitJsonRunReportOnce({ exitCode: 0 });

        expect(isJsonRunReportOut()).toBe(true);
    });

    test('also when it was given up on because stdout had closed: nothing more goes out', () => {
        const stderrWrite = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            beginJsonRun({ command: 'qseow create-sheet-thumbnails', write: discard });
            noteJsonStdoutClosed();
            emitJsonRunReportOnce({ exitCode: 0 });

            expect(isJsonRunReportOut()).toBe(true);
        } finally {
            stderrWrite.mockRestore();
        }
    });

    test('a closed output is the source the report names', () => {
        const out = capture();
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', write: out.write });
        markInterrupted(null, INTERRUPT_SOURCES.OUTPUT);

        emitJsonRunReportOnce({ exitCode: 141, outcome: 'interrupted' });

        expect(JSON.parse(out.text())).toMatchObject({
            outcome: 'interrupted',
            exitCode: 141,
            interrupted: { signal: null, source: 'output' },
        });
    });
});

// The progress lines a report's own building writes (issue #1257) go nowhere in the tests that
// read only the report line, which they hand their own writer.
const discard = () => {};

describe('the report line', () => {
    beforeEach(() => {
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            toolVersion: '6.0.0',
            now: T0,
            write: discard,
        });
    });

    test('is exactly one line of JSON, newline-terminated, never pretty-printed', () => {
        const out = capture();
        noteJsonRunReport(twoAppReport());

        emitJsonRunReportOnce({ exitCode: 2, outcome: 'partial', write: out.write, now: T1 });

        expect(out.text().endsWith('\n')).toBe(true);
        expect(out.lines()).toHaveLength(1);
        expect(() => JSON.parse(out.lines()[0])).not.toThrow();
    });

    test('is written once, whichever way out of the run gets there first', () => {
        const out = capture();

        expect(emitJsonRunReportOnce({ exitCode: 1, write: out.write })).toBe(true);
        expect(emitJsonRunReportOnce({ exitCode: 130, write: out.write })).toBe(false);
        expect(out.lines()).toHaveLength(1);
    });

    test('carries the header and schema version a consumer checks first', () => {
        const out = capture();
        noteJsonRunReport(twoAppReport());

        emitJsonRunReportOnce({ exitCode: 2, outcome: 'partial', write: out.write, now: T1 });
        const doc = JSON.parse(out.lines()[0]);

        expect(doc).toMatchObject({
            type: 'run.done',
            schemaVersion: RUN_REPORT_SCHEMA_VERSION,
            // When the line was written, as on every progress line (issue #1257).
            time: '2026-12-15T10:05:00.000Z',
            tool: 'butler-sheet-icons',
            toolVersion: '6.0.0',
            command: 'qseow create-sheet-thumbnails',
            dryRun: false,
            startedAt: '2026-12-15T10:00:00.000Z',
            finishedAt: '2026-12-15T10:05:00.000Z',
            outcome: 'partial',
            exitCode: 2,
        });
        expect(RUN_REPORT_SCHEMA_VERSION).toBe(1);
    });

    test('a write that throws is swallowed: the end of a run must never become a crash', () => {
        const write = () => {
            throw Object.assign(new Error('write after end'), { code: 'ERR_STREAM_DESTROYED' });
        };

        expect(emitJsonRunReportOnce({ exitCode: 0, write })).toBe(false);
    });

    test('a report that cannot be built says so on stderr instead of throwing', () => {
        const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            noteJsonRunReport({ apps: null });
            const out = capture();

            expect(emitJsonRunReportOnce({ exitCode: 1, write: out.write })).toBe(false);
            expect(out.text()).toBe('');
            expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain(
                'could not build the JSON run report'
            );
        } finally {
            stderr.mockRestore();
        }
    });
});

describe('the document', () => {
    const build = (overrides = {}) =>
        buildRunReportDocument({
            command: 'qseow create-sheet-thumbnails',
            dryRun: false,
            toolVersion: '6.0.0',
            startedAt: T0,
            report: twoAppReport(),
            error: null,
            outcome: 'partial',
            exitCode: 2,
            now: T1,
            ...overrides,
        });

    test('states each app with its outcome, counts and sheet decisions', () => {
        const doc = build();

        expect(doc.appsAttempted).toBe(2);
        expect(doc.apps).toEqual([
            {
                id: 'app-1',
                name: 'Sales',
                outcome: 'success',
                sheetCount: 2,
                sectionAccess: null,
                sheetsUpdated: 1,
                durationMs: 4200,
                sheets: [
                    { n: 1, id: 'sheet-o', title: 'Overview', action: 'update', reason: null },
                    {
                        n: 2,
                        id: 'sheet-d',
                        title: 'Drafts',
                        action: 'skip',
                        reason: 'exclude-sheet-tag',
                    },
                ],
            },
            {
                id: 'app-2',
                name: 'Finance',
                outcome: 'failed',
                sheetCount: 3,
                sectionAccess: null,
                sheetsUpdated: null,
                durationMs: null,
                sheets: [],
            },
        ]);
    });

    test('counts apps and sheets, so a caller need not', () => {
        const doc = build();

        expect(doc.counts.apps).toEqual({
            selected: 2,
            attempted: 2,
            succeeded: 1,
            partial: 0,
            failed: 1,
            interrupted: 0,
            notStarted: 0,
        });
        expect(doc.counts.sheets).toMatchObject({ seen: 2, captured: 1, excluded: 1 });
    });

    test.each([
        [true, true],
        [false, false],
        [null, null],
        // Nobody asked, as when removing icons.
        [undefined, null],
    ])('section access %s is %s for the app (issue #1105)', (sectionAccess, expected) => {
        const report = twoAppReport();
        report.apps[0].sectionAccess = sectionAccess;
        const doc = build({ report });

        expect(doc.apps[0].sectionAccess).toBe(expected);
        // A new field, not a new layout: see the versioning rule at the top of the module.
        expect(doc.schemaVersion).toBe(1);
    });

    describe('sheet numbers and titles that match nothing (issue #1280)', () => {
        const SALSE = { option: 'blur-sheet-title', value: 'Salse' };
        const MARGINS = { option: 'blur-sheet-title', value: 'Margins' };

        /**
         * The document for a run whose two apps have these unmatched values.
         *
         * @param {Array<object[]|undefined>} lists - One list per app.
         *
         * @returns {object} The document.
         */
        const buildWith = (...lists) => {
            const report = twoAppReport();
            lists.forEach((list, index) => {
                report.apps[index].unmatchedSheetSelectors = list;
            });

            return build({ report });
        };

        test('lists those that no app has a sheet for', () => {
            const doc = buildWith([MARGINS, SALSE], [SALSE]);

            expect(doc.unmatchedSheetSelectors).toEqual([SALSE]);
            // A new field, not a new layout: see the versioning rule at the top of the module.
            expect(doc.schemaVersion).toBe(1);
        });

        test('is an empty list when everything matched', () => {
            expect(buildWith([MARGINS], []).unmatchedSheetSelectors).toEqual([]);
        });

        test.each([
            ['no app could be opened', () => buildWith(undefined, undefined)],
            ['the run stopped before its first app', () => build({ report: null })],
        ])('is null when %s, which is not the same as empty', (_when, doc) => {
            expect(doc().unmatchedSheetSelectors).toBeNull();
        });
    });

    describe('app owners under --change-app-owner (issue #1277)', () => {
        const NOTES = { id: 'o-1', name: "Joe's notes", objectType: 'sheet' };
        const SCRIPT = { id: 'o-2', name: '', objectType: 'app_appscript' };

        /**
         * The document's `appOwners`, for a run that used the option.
         *
         * @param {object} [fields] - What the run recorded for its one app; nothing when left out.
         *
         * @returns {object[]|null} The field.
         */
        const ownersFor = (fields) => {
            const report = twoAppReport();
            report.plan.appOwner = { target: 'ACME\\joe', waitSeconds: 3, givesObjectsBack: true };
            if (fields) {
                recordAppOwner(report, 'app-1', {
                    appName: 'Sales',
                    from: 'ACME\\anna',
                    to: 'ACME\\joe',
                    ...fields,
                });
            }

            return build({ report }).appOwners;
        };

        test('says what became of the owner, without the instructions that are in the log', () => {
            expect(ownersFor({ state: 'restored', manualFix: 'In the QMC, …' })).toEqual([
                {
                    appId: 'app-1',
                    appName: 'Sales',
                    state: 'restored',
                    from: 'ACME\\anna',
                    to: 'ACME\\joe',
                    notGivenBack: [],
                },
            ]);
        });

        test.each(['changing', 'changed', 'restore-failed'])(
            'an app that may still have the temporary owner lists all of its own objects: %s',
            (state) => {
                // Giving the app back by hand moves every one of them to the app's owner.
                expect(ownersFor({ state, ownObjects: [NOTES, SCRIPT] })[0].notGivenBack).toEqual([
                    NOTES,
                    { ...SCRIPT, name: null },
                ]);
            }
        );

        test.each(['giving-back', 'give-back-failed'])(
            'an app that is back lists only the objects that are not: %s',
            (state) => {
                expect(
                    ownersFor({ state, ownObjects: [NOTES, SCRIPT], notGivenBack: [NOTES] })[0]
                        .notGivenBack
                ).toEqual([NOTES]);
            }
        );

        test.each(['changing', 'changed', 'restore-failed', 'giving-back', 'give-back-failed'])(
            'no objects to give back is an empty list, not a lost report: %s',
            (state) => {
                // As recorded when the temporary owner had no objects of its own in the app.
                expect(ownersFor({ state })[0].notGivenBack).toEqual([]);
            }
        );

        test.each(['restored', 'changed-elsewhere', 'change-failed', 'planned'])(
            'nothing is left to give back: %s',
            (state) => {
                expect(ownersFor({ state, ownObjects: [NOTES] })[0].notGivenBack).toEqual([]);
            }
        );

        test('a dry run that cannot tell who would own the apps says so', () => {
            expect(ownersFor({ state: 'planned', to: null })[0].to).toBeNull();
        });

        test('is an empty list when the run ended before it looked at an owner', () => {
            expect(ownersFor()).toEqual([]);
        });

        test('is null without the option, and for a run that never had a report', () => {
            expect(build().appOwners).toBeNull();
            expect(build({ report: null }).appOwners).toBeNull();
        });
    });

    test('says how the selection resolved', () => {
        expect(build().selection).toEqual({
            named: 1,
            fromSelector: 2,
            total: 2,
            selector: {
                option: 'qliksensetag',
                value: 'nightly',
                values: [{ value: 'nightly', apps: 2 }],
            },
        });
    });

    test('several tags: `value` stays a string, and `values` has them one by one', () => {
        const report = twoAppReport();
        report.selection.selector = buildAppSelector('qliksensetag', [
            { value: 'nightly', appIds: ['app-1', 'app-2'] },
            { value: 'Monthly, first', appIds: ['app-1'] },
            { value: 'unused', appIds: [] },
        ]);

        // The same version: a program that reads `value` finds what it always did.
        expect(build({ report }).schemaVersion).toBe(1);
        expect(build({ report }).selection.selector).toEqual({
            option: 'qliksensetag',
            value: 'nightly,Monthly, first,unused',
            values: [
                { value: 'nightly', apps: 2 },
                { value: 'Monthly, first', apps: 1 },
                { value: 'unused', apps: 0 },
            ],
        });
    });

    test('leaves the plan out: certificate paths and hosts are configuration, not outcome', () => {
        const text = JSON.stringify(build());

        expect(text).not.toContain('client.pem');
        expect(text).not.toContain('/secret/certs');
        expect(text).not.toContain('sense.example.com');
        expect(build()).not.toHaveProperty('plan');
    });

    test('a run that never had a report is not started, with nothing attempted', () => {
        const doc = build({
            report: null,
            outcome: 'not-started',
            exitCode: 1,
            error: new Error('Content library does not exist'),
        });

        expect(doc).toMatchObject({
            command: 'qseow create-sheet-thumbnails',
            outcome: 'not-started',
            exitCode: 1,
            appsAttempted: 0,
            selection: null,
            apps: [],
            error: { message: 'Content library does not exist' },
            startedAt: '2026-12-15T10:00:00.000Z',
            finishedAt: '2026-12-15T10:05:00.000Z',
        });
        expect(doc.counts.apps).toMatchObject({ selected: 0, attempted: 0, notStarted: 0 });
    });

    test('a run that stopped itself says which app and why', () => {
        const report = twoAppReport();
        report.stopped = { appId: 'app-2', reason: 'the owner could not be restored' };

        expect(build({ report, outcome: 'failed', exitCode: 1 }).stopped).toEqual({
            appId: 'app-2',
            reason: 'the owner could not be restored',
        });
    });

    test('a partly-done app has the outcome partial, and is counted so (issue #1096)', () => {
        const report = twoAppReport();
        Object.assign(report.apps[1], { failed: false, partial: true, sheetsUpdated: 2 });

        const doc = build({ report });

        expect(doc.apps[1]).toMatchObject({ id: 'app-2', outcome: 'partial', sheetsUpdated: 2 });
        expect(doc.counts.apps).toMatchObject({ succeeded: 1, partial: 1, failed: 0 });
    });

    test('a partly-done app stays partial when the run is then interrupted inside it', () => {
        // Its failed sheets must not be filed as merely abandoned.
        markInterrupted('SIGINT');
        const report = twoAppReport();
        Object.assign(report.apps[1], { failed: false, partial: true, interrupted: true });

        const doc = build({ report, outcome: 'interrupted', exitCode: 130 });

        expect(doc.apps[1].outcome).toBe('partial');
    });

    test('an interrupted run names the signal, and counts the apps it never started', () => {
        markInterrupted('SIGTERM');
        const report = twoAppReport();
        report.selection.total = 5;
        report.interrupted = { signal: 'SIGTERM', source: 'signal' };

        const doc = build({ report, outcome: 'interrupted', exitCode: 143 });

        expect(doc.interrupted).toEqual({ signal: 'SIGTERM', source: 'signal' });
        expect(doc.counts.apps.notStarted).toBe(3);
    });

    test('a run stopped on standard input says so, with no signal (issue #1258)', () => {
        markInterrupted(null, INTERRUPT_SOURCES.STDIN);
        const report = twoAppReport();
        report.interrupted = { signal: null, source: 'stdin' };

        const doc = build({ report, outcome: 'interrupted', exitCode: 143 });

        expect(doc.interrupted).toEqual({ signal: null, source: 'stdin' });
    });

    test('a forced exit on standard input, before the report was stamped, still names it', () => {
        // The second stop: the report has no `interrupted` yet, so the document reads the state.
        markInterrupted(null, INTERRUPT_SOURCES.STDIN);

        const doc = build({ report: twoAppReport(), outcome: 'interrupted', exitCode: 143 });

        expect(doc.interrupted).toEqual({ signal: null, source: 'stdin' });
    });

    test('a forced exit counts the in-flight app as interrupted, even before it had an entry', () => {
        // The second signal or the watchdog on a dry run: nothing stamped the app the loop was
        // inside, and it never finished.
        markInterrupted('SIGINT');
        const report = twoAppReport();
        report.inFlightAppId = 'app-3';

        const doc = build({ report, outcome: 'interrupted', exitCode: 130 });

        expect(doc.apps.find((app) => app.id === 'app-3')).toMatchObject({
            outcome: 'interrupted',
        });
        expect(doc.interrupted).toEqual({ signal: 'SIGINT', source: 'signal' });
        expect(doc.appsAttempted).toBe(3);
    });

    test('a finished app that was in flight is interrupted, not a success, on a forced exit', () => {
        markInterrupted('SIGINT');
        const report = twoAppReport();
        report.inFlightAppId = 'app-1';

        const doc = build({ report, outcome: 'interrupted', exitCode: 130 });

        expect(doc.apps.find((app) => app.id === 'app-1').outcome).toBe('interrupted');
    });

    test('an app the loop marked interrupted reads as interrupted', () => {
        const report = twoAppReport();
        report.apps[0].interrupted = true;

        expect(build({ report }).apps[0].outcome).toBe('interrupted');
    });
});

describe('secrets never reach the document', () => {
    const buildWith = ({
        error = null,
        title = 'Overview',
        name = 'Sales',
        report = twoAppReport(),
    }) => {
        report.apps[0].sheets[0].title = title;
        report.apps[0].name = name;

        return JSON.stringify(
            buildRunReportDocument({
                command: 'qseow create-sheet-thumbnails',
                dryRun: false,
                toolVersion: '6.0.0',
                startedAt: T0,
                report,
                error,
                outcome: 'failed',
                exitCode: 1,
                now: T1,
            })
        );
    };

    test('a password in a URL inside an error message', () => {
        const text = buildWith({
            error: new Error('connect failed for https://admin:Hunter2pass@sense.example.com/qrs'),
        });

        expect(text).not.toContain('Hunter2pass');
        expect(text).toContain('[REDACTED]@');
    });

    test('a key=value secret and a bearer token inside an error message', () => {
        const text = buildWith({
            error: new Error(
                'login refused: password=Hunter2pass, Authorization: Bearer fake-token-for-tests'
            ),
        });

        expect(text).not.toContain('Hunter2pass');
        expect(text).not.toContain('fake-token-for-tests');
    });

    test('a credential pattern in a sheet title or app name', () => {
        const text = buildWith({ title: 'apikey: SECRETKEY123', name: 'token=TOKEN456' });

        expect(text).not.toContain('SECRETKEY123');
        expect(text).not.toContain('TOKEN456');
    });

    test('a credential pattern in the name of an app or an object under --change-app-owner', () => {
        const report = twoAppReport();
        recordAppOwner(report, 'app-1', {
            appName: 'token=TOKEN456',
            from: 'ACME\\anna',
            to: 'ACME\\joe',
            state: 'changed',
            ownObjects: [{ id: 'o-1', name: 'apikey: SECRETKEY123', objectType: 'sheet' }],
        });

        const text = buildWith({ report });

        expect(text).not.toContain('SECRETKEY123');
        expect(text).not.toContain('TOKEN456');
        expect(text).toContain(String.raw`"from":"ACME\\anna","to":"ACME\\joe"`);
    });

    test('an error that is not an Error is reported by its text, redacted', () => {
        const text = buildWith({ error: 'secret=plain-string-secret' });

        expect(text).not.toContain('plain-string-secret');
    });

    test('a plain object thrown with a message is reported by that message, redacted', () => {
        // Some libraries reject with an object rather than an Error.
        const text = buildWith({
            error: { code: 'ECONN', message: 'connect https://ops:hunter2@sense.example.com/qrs' },
        });

        expect(JSON.parse(text).error.message).toContain('connect https://');
        expect(text).not.toContain('[object Object]');
        expect(text).not.toContain('hunter2');
    });

    test('an object thrown without a message says so, rather than [object Object]', () => {
        const text = buildWith({ error: { code: 'ECONN' } });

        expect(JSON.parse(text).error).toEqual({
            message: 'an object without a message was thrown',
        });
    });

    test('a thrown function is not reported by its source code, and a number by its value', () => {
        const fromFunction = buildWith({ error: function token() {} });
        const fromNumber = buildWith({ error: 42 });

        expect(JSON.parse(fromFunction).error).toEqual({
            message: 'an object without a message was thrown',
        });
        expect(JSON.parse(fromNumber).error).toEqual({ message: '42' });
    });

    test('a stack trace is support material, not interface: it is left out', () => {
        const err = new Error('Missing certificate file(s)');
        err.stack = 'Error: Missing certificate file(s)\n    at /home/ops/bsi/certs/check.js:1:1';

        const text = buildWith({ error: err });

        expect(text).toContain('Missing certificate file(s)');
        expect(text).not.toContain('/home/ops/bsi');
    });
});

describe('noteJsonRunError', () => {
    test('keeps the first error: the cause, not its consequences', () => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', now: T0, write: discard });
        noteJsonRunError(new Error('first'));
        noteJsonRunError(new Error('second'));
        const out = capture();

        emitJsonRunReportOnce({ exitCode: 1, write: out.write, now: T1 });

        expect(JSON.parse(out.lines()[0]).error).toEqual({ message: 'first' });
    });
});

describe('the outcome a caller did not grade', () => {
    const emitted = (exitCode, report = null) => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', now: T0, write: discard });
        if (report) {
            noteJsonRunReport(report);
        }
        const out = capture();
        emitJsonRunReportOnce({ exitCode, write: out.write, now: T1 });

        return JSON.parse(out.lines()[0]).outcome;
    };

    test('a failure before any app started is not-started', () => {
        expect(emitted(1)).toBe('not-started');
    });

    test('a failure after apps were attempted is failed', () => {
        expect(emitted(1, twoAppReport())).toBe('failed');
    });

    test('exit 0 is success', () => {
        expect(emitted(0, twoAppReport())).toBe('success');
    });

    test('an interrupted process is interrupted, whatever the code', () => {
        markInterrupted('SIGINT');

        expect(emitted(130)).toBe('interrupted');
    });
});

describe('progress lines (issue #1257)', () => {
    let out;

    beforeEach(() => {
        out = capture();
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            toolVersion: '6.0.0',
            now: T0,
            write: out.write,
        });
    });

    const parsed = () => out.lines().map((line) => JSON.parse(line));

    test('every line is one compact JSON object with its type, the schema version and the time', () => {
        const report = twoAppReport();
        emitRunStart(report, ['app-1', 'app-2']);
        emitAppStart('app-1', { n: 1, total: 2 });
        emitAppDone(report.apps[0]);

        expect(out.text().endsWith('\n')).toBe(true);
        expect(out.text()).not.toMatch(/\n\s/);
        const types = Object.values(PROGRESS_TYPES);
        for (const line of parsed()) {
            expect(types).toContain(line.type);
            expect(line.schemaVersion).toBe(RUN_REPORT_SCHEMA_VERSION);
            expect(line.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        }
        // The report's own building wrote app.open twice and sheet.done twice.
        expect(parsed().map((line) => line.type)).toEqual([
            'app.open',
            'sheet.done',
            'sheet.done',
            'app.open',
            'run.start',
            'app.start',
            'app.done',
        ]);
    });

    test('run.start states the selection as run.done does, and the apps in run order', () => {
        const report = twoAppReport();
        emitRunStart(report, ['app-1', 'app-2']);
        const doc = buildRunReportDocument({
            command: report.command,
            dryRun: false,
            toolVersion: '6.0.0',
            startedAt: T0,
            report,
            error: null,
            outcome: 'partial',
            exitCode: 2,
            now: T1,
        });

        const [start] = parsed().filter((line) => line.type === 'run.start');
        expect(start).toMatchObject({
            tool: 'butler-sheet-icons',
            toolVersion: '6.0.0',
            command: 'qseow create-sheet-thumbnails',
            dryRun: false,
            appIds: ['app-1', 'app-2'],
        });
        expect(start.selection).toEqual(doc.selection);
    });

    test('app.start and app.open say where the run is and what the app holds', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
        emitAppStart('app-1', { n: 1, total: 3 });
        addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 4 });

        expect(parsed()).toMatchObject([
            { type: 'app.start', appId: 'app-1', n: 1, total: 3 },
            { type: 'app.open', appId: 'app-1', name: 'Sales', sheetCount: 4 },
        ]);
    });

    test('app.open and app.done say whether the app uses section access (issue #1105)', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
        for (const [index, sectionAccess] of [true, false, null, undefined].entries()) {
            emitAppDone(
                addAppToReport(report, { id: `app-${index}`, sheetCount: 1, sectionAccess })
            );
        }

        const answers = (type) =>
            parsed()
                .filter((line) => line.type === type)
                .map((line) => line.sectionAccess);
        expect(answers('app.open')).toEqual([true, false, null, null]);
        expect(answers('app.done')).toEqual([true, false, null, null]);
    });

    test('sheet.done is the report row with the app beside it, the sheet id as sheetId', () => {
        const report = twoAppReport();
        const doc = buildRunReportDocument({
            command: report.command,
            dryRun: false,
            toolVersion: null,
            startedAt: T0,
            report,
            error: null,
            outcome: 'partial',
            exitCode: 2,
            now: T1,
        });

        const sheetLines = parsed()
            .filter((line) => line.type === 'sheet.done')
            // eslint-disable-next-line no-unused-vars
            .map(({ type, schemaVersion, time, ...rest }) => rest);
        expect(sheetLines).toEqual(
            doc.apps[0].sheets.map(({ id, ...sheet }) => ({
                appId: 'app-1',
                sheetId: id,
                ...sheet,
            }))
        );
    });

    test('app.done is the report app without its sheets, so the two cannot disagree', () => {
        const report = twoAppReport();
        out = capture();
        beginJsonRun({ command: report.command, now: T0, write: out.write });
        report.apps.forEach(emitAppDone);
        const doc = buildRunReportDocument({
            command: report.command,
            dryRun: false,
            toolVersion: null,
            startedAt: T0,
            report,
            error: null,
            outcome: 'partial',
            exitCode: 2,
            now: T1,
        });

        expect(
            parsed()
                // eslint-disable-next-line no-unused-vars
                .map(({ type, schemaVersion, time, ...rest }) => rest)
        ).toEqual(
            // eslint-disable-next-line no-unused-vars
            doc.apps.map(({ id, sheets, ...app }) => ({ appId: id, ...app }))
        );
        expect(parsed().map((line) => line.outcome)).toEqual(['success', 'failed']);
    });

    test('an app the loop marked interrupted says so on its app.done', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
        const entry = addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 1 });
        entry.interrupted = true;

        emitAppDone(entry);

        expect(parsed().at(-1)).toMatchObject({ type: 'app.done', outcome: 'interrupted' });
    });

    test('a credential pattern in a title or an app name is redacted on these lines too', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
        const entry = addAppToReport(report, {
            id: 'app-1',
            name: 'token=TOKEN456',
            sheetCount: 1,
        });
        recordSheetDecision(entry, { n: 1, title: 'apikey: SECRETKEY123', action: 'update' });
        emitAppDone(entry);

        expect(out.lines()).toHaveLength(3);
        expect(out.text()).not.toContain('TOKEN456');
        expect(out.text()).not.toContain('SECRETKEY123');
    });

    test('nothing follows the report, not even a line from code still unwinding', () => {
        emitJsonRunReportOnce({ exitCode: 130, outcome: 'interrupted', now: T1 });
        emitAppStart('app-2', { n: 2, total: 2 });
        emitSheetDone({ id: 'app-1' }, { n: 1, title: 'Late', action: 'update' });

        expect(parsed().map((line) => line.type)).toEqual(['run.done']);
    });

    test('a line that cannot be built is dropped, and said once on stderr, not once per line', () => {
        const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            // A BigInt is what JSON.stringify refuses.
            emitAppOpen({ id: 'app-1', name: 1n, sheetCount: 1 });
            emitAppOpen({ id: 'app-2', name: 2n, sheetCount: 1 });

            expect(out.lines()).toHaveLength(0);
            expect(stderr).toHaveBeenCalledTimes(1);
            expect(String(stderr.mock.calls[0][0])).toContain(
                'could not build a JSON progress line'
            );
        } finally {
            stderr.mockRestore();
        }
    });

    test('an entry that cannot even be read is dropped too, never thrown into the run loop', () => {
        // The emitters run in the loop's `finally` blocks: a throw there would replace the app's
        // own error.
        const unreadable = {
            get id() {
                throw new Error('unreadable entry');
            },
        };
        const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
        try {
            expect(() => emitAppDone(unreadable)).not.toThrow();
            expect(() => emitAppOpen(unreadable)).not.toThrow();
            expect(() => emitSheetDone(unreadable, { n: 1, title: 'Sheet' })).not.toThrow();

            expect(out.lines()).toHaveLength(0);
            expect(stderr).toHaveBeenCalledTimes(1);
            expect(String(stderr.mock.calls[0][0])).toContain('unreadable entry');
        } finally {
            stderr.mockRestore();
        }
    });

    test('a line that cannot be written is dropped quietly, and the run goes on', () => {
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: () => {
                throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
            },
        });

        expect(() => emitAppStart('app-1', { n: 1, total: 1 })).not.toThrow();
        expect(() => emitAppOpen({ id: 'app-1', name: 'Sales', sheetCount: 1 })).not.toThrow();
    });
});

describe('progress outside a JSON run', () => {
    test('writes nothing, so a text run keeps its stdout', () => {
        const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            const report = twoAppReport();
            emitRunStart(report, ['app-1']);
            emitAppStart('app-1', { n: 1, total: 1 });
            emitAppDone(report.apps[0]);

            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
    });

    test('builds nothing either, so a text run cannot be broken by a line it never writes', () => {
        const unreadable = {
            get id() {
                throw new Error('unreadable entry');
            },
        };

        expect(() => emitAppDone(unreadable)).not.toThrow();
        expect(() => emitAppOpen(unreadable)).not.toThrow();
        expect(() => emitSheetDone(unreadable, { n: 1, title: 'Sheet' })).not.toThrow();
        expect(() => emitRunStart(unreadable, ['app-1'])).not.toThrow();
    });
});

describe('a reader that goes away (issue #1257)', () => {
    let stderr;

    beforeEach(() => {
        stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
        stderr.mockRestore();
    });

    test('outside a JSON run it is not taken over, so the caller exits as before', () => {
        expect(noteJsonStdoutClosed()).toBe(false);
        expect(stderr).not.toHaveBeenCalled();
    });

    test('a JSON run takes it over and says so on stderr once, however often stdout reports it', () => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', write: discard });

        expect(noteJsonStdoutClosed()).toBe(true);
        expect(noteJsonStdoutClosed()).toBe(true);

        expect(stderr).toHaveBeenCalledTimes(1);
        expect(String(stderr.mock.calls[0][0])).toContain(
            'standard output was closed by its reader'
        );
    });

    test('nothing more is written to stdout: no progress, and no report', () => {
        const out = capture();
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', write: out.write });
        emitAppStart('app-1', { n: 1, total: 2 });
        noteJsonStdoutClosed();

        emitAppStart('app-2', { n: 2, total: 2 });
        expect(emitJsonRunReportOnce({ exitCode: 0, now: T1 })).toBe(false);
        // Settled, not pending: a later way out does not try again.
        expect(emitJsonRunReportOnce({ exitCode: 0, now: T1 })).toBe(false);

        expect(out.lines().map((line) => JSON.parse(line).type)).toEqual(['app.start']);
    });
});
