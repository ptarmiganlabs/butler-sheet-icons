import { EventEmitter } from 'node:events';

import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';

/**
 * Flow tests for `runOverAppsWithReport` as extended by issue #1073: the plan
 * block must be emitted before the first per-app worker runs (ordering is the
 * safety property - the plan exists to be read before the first write), a
 * real run must close with a verdict, and failures must be counted on the
 * report before the verdict renders.
 *
 * The logger and the per-app workers write into one shared timeline array, so
 * ordering can be asserted rather than inferred.
 */

const timeline = [];

// What the build's extensions describe. Reset to describing nothing - the
// community build's every-run case - before each test; the plan-rows tests
// give it a hook (issue #1232).
const description = { seamVersion: 1, commands: [], options: [], hooks: {} };

jest.unstable_mockModule('#extensions', () => ({ extensions: description }));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn((line) => timeline.push(`LOG ${line}`)),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn((line) => timeline.push(`ERROR ${line}`)),
        warn: jest.fn((line) => timeline.push(`WARN ${line}`)),
    },
    getLoggingLevel: jest.fn().mockReturnValue('info'),
    setLoggingLevel: jest.fn(),
}));

const { runOverAppsWithReport } = await import('../run-report.js');
const { getLoggingLevel, setLoggingLevel } = await import('../../../globals.js');
const {
    emitRunVerdictOnce,
    addAppToReport,
    recordAppOutcome,
    recordSheetDecision,
    recordUnmatchedSheetSelectors,
} = await import('../run-report.js');
const { gradeRun, markSheetFailure } = await import('../run-outcome.js');
const { CLEAR_REASON } = await import('../sheet-decision-reasons.js');
const { beginJsonRun, resetJsonRun } = await import('../run-report-json.js');

/**
 * The exit code a run outcome grades to (issue #1090).
 *
 * @param {object} outcome - From `runOverAppsWithReport`.
 *
 * @returns {number} The exit code.
 */
const exitCodeOf = (outcome) => gradeRun(outcome).exitCode;
const { markInterrupted, resetInterruptState, hasInterruptibleWork } =
    await import('../interrupt.js');
const { installSignalHandlers, resetSignalHandlerState } = await import('../signal-handlers.js');
const { withTemporaryAppOwner, planTemporaryAppOwner } = await import('../temporary-app-owner.js');
const { QseowError } = await import('../errors.js');

/**
 * A minimal but complete run argument bag.
 *
 * @param {object} overrides - Fields to override.
 *
 * @returns {object} Arguments for `runOverAppsWithReport`.
 */
const runArgs = (overrides = {}) => ({
    command: 'qseow create-sheet-thumbnails',
    dryRun: false,
    appIds: ['app-1', 'app-2'],
    namedAppIds: ['app-1', 'app-2'],
    selectorAppIds: [],
    selector: null,
    // The rung is a required argument (workers pass the one emitRunHeader
    // decided); these tests exercise plain-rung behavior explicitly.
    rung: 'plain',
    plan: {
        writes: { kind: 'thumbnails', contentLibrary: 'lib', publishedAppCount: 1 },
    },
    logPrefix: { plan: 'TEST PLAN', process: 'TEST PROCESS' },
    emptySelectionHint: 'hint',
    planApp: jest.fn(async (appId) => {
        timeline.push(`PLANAPP ${appId}`);
    }),
    processApp: jest.fn(async (appId) => {
        timeline.push(`PROCESS ${appId}`);
    }),
    ...overrides,
});

beforeEach(() => {
    timeline.length = 0;
    description.hooks = {};
    jest.clearAllMocks();
    // clearAllMocks clears call records but NOT return values, so a
    // mockReturnValue('warn') set in one describe would silently leak into
    // every later test without this reset.
    getLoggingLevel.mockReturnValue('info');
    // A BSI_OUTPUT inherited from the developer's shell would change which
    // rung the loop selects and route the blocks away from the logger these
    // assertions read. The board rung has its own flow test.
    delete process.env.BSI_OUTPUT;
    resetInterruptState();
});

afterEach(() => {
    resetInterruptState();
});

describe('runOverAppsWithReport - the plan renders before the first write', () => {
    test('on a real run, PLAN precedes every processApp call', async () => {
        await runOverAppsWithReport(runArgs());

        const planIndex = timeline.findIndex((entry) => entry === 'LOG PLAN');
        const firstProcess = timeline.findIndex((entry) => entry.startsWith('PROCESS'));

        expect(planIndex).toBeGreaterThan(-1);
        expect(firstProcess).toBeGreaterThan(-1);
        expect(planIndex).toBeLessThan(firstProcess);
    });

    test('on a dry run, PLAN precedes every planApp call', async () => {
        await runOverAppsWithReport(runArgs({ dryRun: true }));

        const planIndex = timeline.findIndex((entry) => entry === 'LOG PLAN');
        const firstPlanApp = timeline.findIndex((entry) => entry.startsWith('PLANAPP'));

        expect(planIndex).toBeGreaterThan(-1);
        expect(firstPlanApp).toBeGreaterThan(-1);
        expect(planIndex).toBeLessThan(firstPlanApp);
    });
});

describe('runOverAppsWithReport - rows the build contributes (issue #1232)', () => {
    const planLines = () =>
        timeline.filter((entry) => entry.startsWith('LOG ')).map((entry) => entry.slice(4));

    test('the hook is called once, with the command and the options, before PLAN is logged', async () => {
        const options = { watermarkText: 'DRAFT' };
        description.hooks = {
            planRows: jest.fn((path, seen) => {
                timeline.push(`HOOK ${path}`);

                return [{ label: 'watermark', value: `"${seen.watermarkText}"` }];
            }),
        };

        await runOverAppsWithReport(runArgs({ options }));

        expect(description.hooks.planRows).toHaveBeenCalledTimes(1);
        expect(description.hooks.planRows).toHaveBeenCalledWith(
            'qseow create-sheet-thumbnails',
            options
        );
        expect(timeline.indexOf('HOOK qseow create-sheet-thumbnails')).toBeLessThan(
            timeline.indexOf('LOG PLAN')
        );

        const lines = planLines();
        const row = lines.indexOf('  watermark     "DRAFT"');
        expect(row).toBeGreaterThan(lines.indexOf('  uploads to    content library "lib"'));
        expect(row).toBeLessThan(lines.findIndex((line) => line.includes('WILL OVERWRITE')));
    });

    test('a hook that throws costs its rows and a warning, never the run', async () => {
        description.hooks = {
            planRows: () => {
                throw new Error('cannot describe that');
            },
        };

        const result = await runOverAppsWithReport(runArgs());

        expect(exitCodeOf(result)).toBe(0);
        expect(timeline).toContain('PROCESS app-2');
        const { logger } = await import('../../../globals.js');
        expect(logger.warn.mock.calls.some(([line]) => line.includes('cannot describe that'))).toBe(
            true
        );
    });

    test('a worker without a plan never calls the hook', async () => {
        description.hooks = { planRows: jest.fn(() => []) };

        await runOverAppsWithReport(runArgs({ plan: null }));

        expect(description.hooks.planRows).not.toHaveBeenCalled();
    });

    test("the worker's own plan object is left as the worker built it", async () => {
        description.hooks = { planRows: () => [{ label: 'watermark', value: 'DRAFT' }] };
        const plan = {
            writes: { kind: 'thumbnails', contentLibrary: 'lib', publishedAppCount: 1 },
        };

        await runOverAppsWithReport(runArgs({ plan }));

        expect(plan).not.toHaveProperty('extensionRows');
    });

    test('without a hook the logged plan is the one core renders alone', async () => {
        await runOverAppsWithReport(runArgs());
        const withoutHook = planLines();

        timeline.length = 0;
        description.hooks = { planRows: () => [] };
        await runOverAppsWithReport(runArgs());

        expect(planLines()).toEqual(withoutHook);
    });
});

describe('runOverAppsWithReport - the verdict', () => {
    test('a clean real run closes with RESULT ok after the last app', async () => {
        const result = await runOverAppsWithReport(runArgs());

        expect(exitCodeOf(result)).toBe(0);
        const verdictIndex = timeline.findIndex((entry) => entry === 'LOG RESULT  ok');
        const lastProcess = timeline.map((e) => e.startsWith('PROCESS')).lastIndexOf(true);
        expect(verdictIndex).toBeGreaterThan(lastProcess);
        expect(timeline).toContain('LOG   apps          2 ok, 0 failed');
    });

    test('a failed app is counted on the report, and the verdict says PARTIAL', async () => {
        const args = runArgs({
            processApp: jest.fn(async (appId) => {
                if (appId === 'app-2') {
                    throw new Error('boom');
                }
                timeline.push(`PROCESS ${appId}`);
            }),
        });

        const result = await runOverAppsWithReport(args);

        // One of two apps failed: partial success, exit code 2 (issue #1090).
        expect(exitCodeOf(result)).toBe(2);
        expect(result).toMatchObject({ attempted: 2, succeeded: 1, failed: 1 });
        // Headed by the same grading as the exit code, not FAILED (issue #1268).
        expect(timeline).toContain('LOG RESULT  PARTIAL');
        expect(timeline).not.toContain('LOG RESULT  FAILED');
        expect(timeline).toContain('LOG   apps          1 ok, 1 failed');
    });

    test('an empty real selection still gets a verdict naming the emptiness', async () => {
        const result = await runOverAppsWithReport(
            runArgs({ appIds: [], namedAppIds: [], selectorAppIds: [] })
        );

        // Nothing selected, so nothing started: exit code 1 (issue #1090).
        expect(exitCodeOf(result)).toBe(1);
        expect(result).toMatchObject({ selected: 0, attempted: 0 });
        expect(timeline).toContain('LOG RESULT  FAILED');
        expect(timeline).toContain('LOG   apps          0 selected - nothing was done');
    });

    test('a dry run renders the dry-run report, never a RESULT block', async () => {
        await runOverAppsWithReport(runArgs({ dryRun: true }));

        expect(timeline.some((entry) => entry.startsWith('LOG RESULT'))).toBe(false);
        expect(timeline.some((entry) => entry.includes('DRY RUN of'))).toBe(true);
    });

    test('a planner that fails is marked on the dry-run report, and the apply invite is withheld', async () => {
        // A planner failure after (or before) its rows are recorded must not
        // render as a clean plan that invites re-running without --dry-run.
        const result = await runOverAppsWithReport(
            runArgs({
                dryRun: true,
                planApp: jest.fn(async (appId) => {
                    if (appId === 'app-2') {
                        throw new Error('media list read failed');
                    }
                    timeline.push(`PLANAPP ${appId}`);
                }),
            })
        );

        // A dry run is graded on its planning: one of two apps planned (issue #1090).
        expect(exitCodeOf(result)).toBe(2);
        expect(timeline.some((entry) => entry.includes('could not be fully planned'))).toBe(true);
        expect(
            timeline.some((entry) => entry.includes('Fix the errors above before applying'))
        ).toBe(true);
        expect(timeline.some((entry) => entry.includes('Re-run without --dry-run to apply'))).toBe(
            false
        );
    });
});

describe('runOverAppsWithReport - afterApps (issue #1312)', () => {
    const verdictAt = () => timeline.findIndex((entry) => entry.startsWith('LOG RESULT'));
    const afterApps = () =>
        jest.fn(async () => {
            timeline.push(`AFTER interruptible=${hasInterruptibleWork()}`);
        });

    test('runs once, after the last app, before the verdict, while a stop is still graceful', async () => {
        const after = afterApps();

        await runOverAppsWithReport(runArgs({ afterApps: after }));

        expect(after).toHaveBeenCalledTimes(1);
        const at = timeline.indexOf('AFTER interruptible=true');
        expect(at).toBeGreaterThan(timeline.indexOf('PROCESS app-2'));
        expect(at).toBeLessThan(verdictAt());
        expect(hasInterruptibleWork()).toBe(false);
    });

    test('a failure in it is logged, and costs neither the verdict nor the outcome', async () => {
        const result = await runOverAppsWithReport(
            runArgs({ afterApps: jest.fn().mockRejectedValue(new Error('sign-out exploded')) })
        );

        expect(exitCodeOf(result)).toBe(0);
        expect(timeline.some((entry) => /^ERROR .*sign-out exploded/.test(entry))).toBe(true);
        expect(timeline).toContain('LOG RESULT  ok');
        expect(hasInterruptibleWork()).toBe(false);
    });

    test('runs when an interrupt ended the loop', async () => {
        const after = afterApps();
        const processApp = jest.fn(async () => {
            markInterrupted('SIGINT');
        });

        const result = await runOverAppsWithReport(runArgs({ processApp, afterApps: after }));

        expect(processApp).toHaveBeenCalledTimes(1);
        expect(after).toHaveBeenCalledTimes(1);
        expect(result.interrupted).toBe(true);
    });

    test('runs when an app stopped the run', async () => {
        const after = afterApps();
        const processApp = jest.fn(async () => {
            throw Object.assign(new Error('owner not restored'), { stopsRun: true });
        });

        await runOverAppsWithReport(runArgs({ processApp, afterApps: after }));

        expect(processApp).toHaveBeenCalledTimes(1);
        expect(after).toHaveBeenCalledTimes(1);
        expect(verdictAt()).toBeGreaterThan(-1);
    });
});

describe('runOverAppsWithReport - visibility at quiet log levels', () => {
    test('a dry run forces the plan visible at warn', async () => {
        getLoggingLevel.mockReturnValue('warn');

        await runOverAppsWithReport(runArgs({ dryRun: true }));

        expect(setLoggingLevel).toHaveBeenCalledWith('info');
        expect(setLoggingLevel).toHaveBeenCalledWith('warn');
    });

    test("a real run respects the operator's quiet level", async () => {
        // A real run at warn asked for a quiet log; the run card must not
        // override that the way the dry-run report deliberately does.
        getLoggingLevel.mockReturnValue('warn');

        await runOverAppsWithReport(runArgs());

        expect(setLoggingLevel).not.toHaveBeenCalled();
    });
});

describe('runOverAppsWithReport - apps that use section access (issue #1105)', () => {
    /**
     * A processor or planner that finds section access in the first app, and gives each app one
     * thumbnail.
     *
     * @param {string} appId - The app.
     * @param {object} report - The run report.
     *
     * @returns {Promise<void>}
     */
    const openApp = async (appId, report) => {
        const entry = addAppToReport(report, {
            id: appId,
            sheetCount: 1,
            sectionAccess: appId === 'app-1',
        });
        recordSheetDecision(entry, { n: 1, title: 'Overview', action: 'update' });
        recordAppOutcome(entry, { sheetsUpdated: 1, imagesDir: '/none', imageFileNames: [] });
    };

    const notes = () => timeline.filter((entry) => /section access/.test(entry));

    test('one note in the summary, as information: every app is processed, and the run is ok', async () => {
        const processApp = jest.fn(openApp);

        const result = await runOverAppsWithReport(runArgs({ processApp }));

        expect(notes()).toEqual([
            'LOG   note          1 app(s) with section access got thumbnails made with the data access of the account that the browser is signed in as, seen by everybody who opens the app: "app-1"',
        ]);
        expect(processApp.mock.calls.map(([appId]) => appId)).toEqual(['app-1', 'app-2']);
        expect(timeline).toContain('LOG RESULT  ok');
        expect(exitCodeOf(result)).toBe(0);
        // An operator who chose the user on purpose would get a warning at every run.
        expect(timeline.filter((entry) => /^(WARN|ERROR)/.test(entry))).toEqual([]);
    });

    test('BSI_OUTPUT=off leaves the note out together with the summary', async () => {
        await runOverAppsWithReport(runArgs({ rung: 'off', processApp: openApp }));

        expect(notes()).toEqual([]);
    });

    test('a dry run says it before anything has been made', async () => {
        const result = await runOverAppsWithReport(runArgs({ dryRun: true, planApp: openApp }));

        expect(notes()).toEqual([
            'LOG   uses section access',
            'LOG Note: 1 app(s) with section access would get thumbnails made with the data access of the account that the browser is signed in as, seen by everybody who opens the app: "app-1".',
        ]);
        expect(exitCodeOf(result)).toBe(0);
    });
});

describe('runOverAppsWithReport - sheet numbers and titles that match nothing (issue #1280)', () => {
    const TITLES = { 'app-1': ['Overview', 'Margins'], 'app-2': ['Overview'] };

    // `Margins` and sheet 2 are in one app only, `Salse` and sheet 9 in neither.
    const options = { blurSheetTitle: ['Margins', 'Salse'], excludeSheetNumber: ['2', '9'] };

    /**
     * What a processor and a planner both do once they have an app's sheets.
     *
     * @param {string} appId - The app.
     * @param {object} report - The run report.
     *
     * @returns {Promise<void>}
     */
    const openApp = async (appId, report) => {
        const sheets = TITLES[appId].map((title) => ({ qMeta: { title } }));
        const entry = addAppToReport(report, { id: appId, sheetCount: sheets.length });
        recordUnmatchedSheetSelectors(entry, sheets, options);
    };

    const lineIndex = (text) => timeline.findIndex((entry) => entry.includes(text));

    test('each app names its own, and the summary only those that no app has', async () => {
        const result = await runOverAppsWithReport(runArgs({ processApp: openApp }));

        expect(timeline.filter((entry) => entry.includes('no sheet matches'))).toEqual([
            'LOG   no sheet matches --blur-sheet-title "Salse" or --exclude-sheet-number 9',
            'LOG   no sheet matches --blur-sheet-title "Margins", "Salse" or --exclude-sheet-number 2, 9',
        ]);
        expect(timeline.filter((entry) => entry.includes('NO MATCH'))).toEqual([
            'WARN   NO MATCH      --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked',
            'WARN   NO MATCH      --exclude-sheet-number 9 matched no sheet in any of the 2 apps checked',
        ]);
        expect(lineIndex('NO MATCH')).toBeGreaterThan(lineIndex('RESULT  ok'));
        // Said, not punished: the run did what it could and is a success.
        expect(exitCodeOf(result)).toBe(0);
    });

    test('those rows are the only warnings, so a quiet run prints them and nothing more', async () => {
        await runOverAppsWithReport(runArgs({ processApp: openApp }));

        expect(timeline.filter((entry) => entry.startsWith('WARN'))).toHaveLength(2);
        expect(timeline).toContain('LOG   apps          2 ok, 0 failed');
    });

    test('BSI_OUTPUT=off leaves out the summary, but not these warnings', async () => {
        await runOverAppsWithReport(runArgs({ rung: 'off', processApp: openApp }));

        expect(timeline.some((entry) => entry.includes('RESULT'))).toBe(false);
        expect(timeline.filter((entry) => entry.includes('NO MATCH'))).toEqual([
            'WARN NO MATCH: --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked.',
            'WARN NO MATCH: --exclude-sheet-number 9 matched no sheet in any of the 2 apps checked.',
        ]);
    });

    test('a dry run with BSI_OUTPUT=off says it once, in its report', async () => {
        await runOverAppsWithReport(runArgs({ rung: 'off', dryRun: true, planApp: openApp }));

        expect(timeline.filter((entry) => entry.includes('--blur-sheet-title "Salse" m'))).toEqual([
            'LOG NO MATCH: --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked.',
        ]);
    });

    test('an app that could not be opened is not counted as checked', async () => {
        const result = await runOverAppsWithReport(
            runArgs({
                processApp: async (appId, report) => {
                    if (appId === 'app-1') {
                        throw new Error('no such app');
                    }
                    await openApp(appId, report);
                },
            })
        );

        // `Margins` is in app-1, which nobody could look into: the row says how far it goes.
        expect(timeline).toContain(
            'WARN   NO MATCH      --blur-sheet-title "Margins", "Salse" matched no sheet in the 1 app checked'
        );
        expect(exitCodeOf(result)).toBe(2);
    });

    test('a dry run says it at the end of its report, just above the invitation to apply', async () => {
        const result = await runOverAppsWithReport(runArgs({ dryRun: true, planApp: openApp }));

        const summary = lineIndex('Summary: 2 app(s)');
        expect(timeline.slice(summary + 1, summary + 4)).toEqual([
            'LOG NO MATCH: --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked.',
            'LOG NO MATCH: --exclude-sheet-number 9 matched no sheet in any of the 2 apps checked.',
            'LOG Nothing was changed. Re-run without --dry-run to apply.',
        ]);
        expect(exitCodeOf(result)).toBe(0);
    });
});

describe('runOverAppsWithReport - countable app lines', () => {
    test('each app is announced as i/n before its worker runs', async () => {
        await runOverAppsWithReport(runArgs());

        const first = timeline.indexOf('LOG app 1/2  app-1');
        const firstProcess = timeline.indexOf('PROCESS app-1');
        expect(first).toBeGreaterThan(-1);
        expect(first).toBeLessThan(firstProcess);
        expect(timeline).toContain('LOG app 2/2  app-2');
    });

    test('a dry run keeps its verb in the app line', async () => {
        await runOverAppsWithReport(runArgs({ dryRun: true }));

        expect(timeline).toContain('LOG plan app 1/2  app-1');
    });
});

describe('runOverAppsWithReport - an interrupted run (issue #1107)', () => {
    /**
     * Everything the logger was given, joined.
     *
     * @returns {string} All log lines, newline separated.
     */
    const logged = () => timeline.filter((entry) => entry.startsWith('LOG ')).join('\n');

    test('emits a verdict covering the apps already completed', async () => {
        const processApp = jest.fn(async (appId) => {
            timeline.push(`PROCESS ${appId}`);
            if (appId === 'app-1') markInterrupted('SIGINT');
        });

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2', 'app-3'], processApp }));

        // The one thing an operator needs after a Ctrl-C: which apps were
        // already written, and how much is left to re-run.
        expect(logged()).toContain('RESULT  INTERRUPTED');
        expect(logged()).toContain('1 ok');
        expect(logged()).toContain('2 not started');
    });

    test('reports failure, whatever the app loop counted', async () => {
        // The loop can legitimately count zero failures - it stopped at a
        // boundary - and exiting 0 there would tell a scheduler the run did
        // its job.
        const processApp = jest.fn(async () => markInterrupted('SIGINT'));

        const result = await runOverAppsWithReport(
            runArgs({ appIds: ['app-1', 'app-2'], processApp })
        );

        expect(result.interrupted).toBe(true);
        expect(exitCodeOf(result)).toBe(130);
    });

    test('the app in flight is recorded as interrupted, not failed', async () => {
        const processApp = jest.fn(async () => {
            markInterrupted('SIGINT');
            throw new Error('Protocol error: Target closed');
        });

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2'], processApp }));

        expect(logged()).toContain('1 interrupted');
        expect(logged()).not.toContain('1 failed');
    });

    test('a genuine failure is still a failure when a later signal arrives', async () => {
        const processApp = jest.fn(async (appId) => {
            if (appId === 'app-1') throw new Error('server unreachable');
            markInterrupted('SIGINT');
        });

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2', 'app-3'], processApp }));

        expect(logged()).toContain('1 failed');
    });

    test('the verdict is emitted exactly once, whichever path reaches it first', async () => {
        const processApp = jest.fn(async () => markInterrupted('SIGINT'));

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2'], processApp }));

        const verdicts = timeline.filter((entry) => entry.includes('RESULT')).length;
        expect(verdicts).toBe(1);

        // The signal handler's second-signal and watchdog paths both call
        // this. Neither may print a second verdict.
        expect(emitRunVerdictOnce()).toBe(false);
        expect(timeline.filter((entry) => entry.includes('RESULT')).length).toBe(1);
    });

    test('the interruptible region is closed even when the loop throws', async () => {
        const planApp = jest.fn(async () => {
            throw new Error('planner exploded');
        });

        await runOverAppsWithReport(runArgs({ dryRun: true, planApp })).catch(() => {});

        // Left open, every later signal would wait eight seconds for a run
        // that had already finished.
        expect(hasInterruptibleWork()).toBe(false);
    });

    test('a dry run discards the pending verdict rather than printing two reports', async () => {
        await runOverAppsWithReport(runArgs({ dryRun: true }));

        expect(emitRunVerdictOnce()).toBe(false);
    });

    test('an uninterrupted run still says ok', async () => {
        await runOverAppsWithReport(runArgs());

        expect(logged()).toContain('RESULT  ok');
        expect(logged()).not.toContain('not started');
    });
});

describe('runOverAppsWithReport - --change-app-owner (issue #1209)', () => {
    const ANNA = { id: 'u-anna', label: 'ACME\\anna' };
    const JOE = { id: 'u-joe', label: 'ACME\\joe' };

    /**
     * A platform half whose restores always fail, keeping each app's owner in memory.
     *
     * @param {object} [behaviour] - How it behaves.
     * @param {boolean} [behaviour.restoreFails] - Whether giving an app back fails.
     *
     * @returns {object} The fake.
     */
    const fakeOwners = ({ restoreFails = false } = {}) => {
        const owners = new Map();

        return {
            inspect: async (appId) => ({
                appName: `App ${appId}`,
                owner: owners.get(appId) ?? ANNA,
                keepReason: null,
            }),
            currentOwnerId: async (appId) => (owners.get(appId) ?? ANNA).id,
            change: async (appId, owner) => {
                if (restoreFails && owner === ANNA) {
                    throw new Error('Received error code: 500::boom');
                }
                owners.set(appId, owner);
            },
            manualFix: (appId, owner) => `give ${appId} back to ${owner.label}`,
        };
    };

    /**
     * A platform half whose owner change moves objects, as QRS does, with one sheet of Joe's in
     * every app.
     *
     * @param {object} [behaviour] - How it behaves.
     * @param {boolean} [behaviour.giveBackFails] - Whether giving an object back fails.
     *
     * @returns {object} The fake.
     */
    const fakeObjectOwners = ({ giveBackFails = false } = {}) => {
        const base = fakeOwners();
        const sheetOwners = new Map();
        const sheetOwner = (appId) => sheetOwners.get(appId) ?? JOE;

        return {
            ...base,
            change: async (appId, owner) => {
                if (sheetOwner(appId) === (await base.inspect(appId)).owner) {
                    sheetOwners.set(appId, owner);
                }
                await base.change(appId, owner);
            },
            objectsOwnedBy: async (appId, ownerId) =>
                sheetOwner(appId).id === ownerId
                    ? [{ id: `${appId}-sheet`, name: "Joe's notes", objectType: 'sheet' }]
                    : [],
            changeObjectOwner: async (objectId, owner) => {
                if (giveBackFails) {
                    throw new Error('Received error code: 500::boom');
                }
                sheetOwners.set(objectId.replace(/-sheet$/, ''), owner);
            },
            manualObjectFix: (objectList, owner) => `give ${objectList} back to ${owner.label}`,
        };
    };

    const waits = { settle: async () => {}, pause: async () => {} };

    /**
     * The processApp a worker builds with the option on.
     *
     * @param {object} owners - The platform half.
     *
     * @returns {Function} processApp.
     */
    const processWithOwner = (owners) =>
        jest.fn((appId, report) =>
            withTemporaryAppOwner(
                {
                    appId,
                    owners,
                    target: JOE,
                    waitSeconds: 0,
                    report,
                    logPrefix: 'TEST OWNER',
                    ErrorClass: QseowError,
                },
                async () => timeline.push(`PROCESS ${appId}`),
                waits
            )
        );

    test('a failed restore stops the run, and the verdict says what was left undone', async () => {
        const processApp = processWithOwner(fakeOwners({ restoreFails: true }));

        const result = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1', 'app-2', 'app-3'],
                namedAppIds: ['app-1', 'app-2', 'app-3'],
                processApp,
            })
        );

        // A run that stopped itself exits 1, whatever came before (issue #1090).
        expect(exitCodeOf(result)).toBe(1);
        expect(result.stopped).toBe(true);
        expect(processApp).toHaveBeenCalledTimes(1);

        const log = timeline.join('\n');
        expect(log).toContain('RESULT  FAILED');
        expect(log).toContain('apps          0 ok, 1 failed, 2 not started');
        expect(log).toContain('stopped       an app owner could not be restored');
        expect(log).toContain(
            'NOT RESTORED  app app-1 "App app-1" may still be owned by ACME\\joe - its owner was ACME\\anna'
        );
    });

    test('a failed give-back of objects stops the run, and the verdict names them', async () => {
        const processApp = processWithOwner(fakeObjectOwners({ giveBackFails: true }));

        const result = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1', 'app-2'],
                namedAppIds: ['app-1', 'app-2'],
                processApp,
            })
        );

        expect(exitCodeOf(result)).toBe(1);
        expect(result.stopped).toBe(true);
        expect(processApp).toHaveBeenCalledTimes(1);

        const log = timeline.join('\n');
        expect(log).toContain('apps          0 ok, 1 failed, 1 not started');
        expect(log).toContain(
            'stopped       objects in an app could not be given back to their owner'
        );
        expect(log).toContain(
            `NOT RETURNED  app app-1 "App app-1": 1 object(s) ACME\\joe owned before the run may now be owned by the app's owner - sheet "Joe's notes"`
        );
    });

    test('a run that gave objects back counts them in the verdict', async () => {
        const result = await runOverAppsWithReport(
            runArgs({ processApp: processWithOwner(fakeObjectOwners()) })
        );

        expect(exitCodeOf(result)).toBe(0);
        expect(timeline.join('\n')).toContain(
            'app owner     2 changed and restored, 2 object(s) given back to ACME\\joe'
        );
    });

    test('a dry run names the objects a real run would give back', async () => {
        const owners = fakeObjectOwners();
        const planApp = jest.fn((appId, report) =>
            planTemporaryAppOwner(
                { appId, owners, target: JOE, report, ErrorClass: QseowError },
                async () => {
                    report.apps.push({
                        id: appId,
                        name: `App ${appId}`,
                        sheetCount: null,
                        sheets: [],
                    });
                }
            )
        );

        await runOverAppsWithReport(runArgs({ dryRun: true, planApp }));

        expect(timeline.join('\n')).toContain(
            `ACME\\joe already owns 1 object(s) in the app, which the change back would move to ACME\\anna; they would be given back to ACME\\joe after: sheet "Joe's notes"`
        );
    });

    test('a run whose owners all came back says so and stays ok', async () => {
        const result = await runOverAppsWithReport(
            runArgs({ processApp: processWithOwner(fakeOwners()) })
        );

        expect(exitCodeOf(result)).toBe(0);

        const log = timeline.join('\n');
        expect(log).toContain('RESULT  ok');
        expect(log).toContain('app owner     2 changed and restored');
    });

    test('a dry run shows each app owner and what would happen to it', async () => {
        const owners = fakeOwners();
        const planApp = jest.fn((appId, report) =>
            planTemporaryAppOwner(
                { appId, owners, target: JOE, report, ErrorClass: QseowError },
                async () => {
                    report.apps.push({
                        id: appId,
                        name: `App ${appId}`,
                        sheetCount: null,
                        sheets: [],
                    });
                }
            )
        );

        await runOverAppsWithReport(runArgs({ dryRun: true, planApp }));

        expect(timeline.join('\n')).toContain(
            'Owner: ACME\\anna would be changed to ACME\\joe while the app is processed, then restored'
        );
    });

    test('a second Ctrl-C mid-app still names the app left with the temporary owner', async () => {
        const owners = fakeOwners();
        const processApp = jest.fn((appId, report) =>
            withTemporaryAppOwner(
                {
                    appId,
                    owners,
                    target: JOE,
                    waitSeconds: 0,
                    report,
                    logPrefix: 'TEST OWNER',
                    ErrorClass: QseowError,
                },
                async () => {
                    // The process is about to be force-exited: the signal path renders the
                    // verdict while the app is still between its change and its restore.
                    markInterrupted('SIGINT');
                    emitRunVerdictOnce();
                },
                waits
            )
        );

        await runOverAppsWithReport(
            runArgs({ appIds: ['app-1'], namedAppIds: ['app-1'], processApp })
        );

        expect(timeline.join('\n')).toContain(
            'NOT RESTORED  app app-1 "App app-1" may still be owned by ACME\\joe - its owner was ACME\\anna'
        );
        // The app that line names was in flight, not untouched. Before issue #1211 the counts
        // beside it said `0 ok, 1 not started`.
        expect(timeline).toContain('LOG   apps          0 ok, 1 interrupted');
    });
});

describe('runOverAppsWithReport - a forced exit mid-app (issue #1211)', () => {
    /**
     * Installs the real signal handlers on a stand-in for `process`, so a test sends the signals
     * an operator would and the force-exit paths run for real - everything but the exit itself.
     *
     * @param {object} [overrides] - Dependency overrides, e.g. a short `watchdogMs`.
     *
     * @returns {{target: EventEmitter, flushAndExit: Function}} The emitter to signal, and the
     *     stand-in for the exit.
     */
    const installHandlers = (overrides = {}) => {
        const target = new EventEmitter();
        const flushAndExit = jest.fn();
        installSignalHandlers({
            target,
            flushAndExit,
            exit: jest.fn(),
            restoreTerminal: jest.fn(),
            stdout: { isTTY: false, write: jest.fn() },
            logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
            ...overrides,
        });

        return { target, flushAndExit };
    };

    /**
     * The `apps` line of every verdict printed - not the plan block's, which has one of its own -
     * so the counts and "exactly once" are asserted together.
     *
     * @returns {string[]} The lines.
     */
    const appsLines = () => timeline.filter((entry) => /^LOG {3}apps +\d+ ok/.test(entry));

    afterEach(() => {
        resetSignalHandlerState();
    });

    test.each([
        ['a second Ctrl-C', {}, (target) => target.emit('SIGINT')],
        [
            'the shutdown watchdog',
            { watchdogMs: 5 },
            () => new Promise((resolve) => setTimeout(resolve, 50)),
        ],
    ])(
        '%s counts the app in flight as interrupted, not ok',
        async (_label, overrides, forceExit) => {
            const { target, flushAndExit } = installHandlers(overrides);
            const processApp = jest.fn(async (appId, report) => {
                // Recorded the way the processors record it: after the app is open, well after the
                // loop marked it in flight.
                addAppToReport(report, { id: appId, name: `App ${appId}`, sheetCount: 3 });
                target.emit('SIGINT');
                await forceExit(target);
            });

            await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2'], processApp }));

            expect(appsLines()).toEqual(['LOG   apps          0 ok, 1 interrupted, 1 not started']);
            expect(flushAndExit.mock.calls[0][0]).toBe(130);
        }
    );

    test('an app caught before it recorded anything is counted as interrupted too', async () => {
        // Still reading the repository or opening the app - but on Qlik Cloud the app's old
        // thumbnails may already be deleted by then, and under --change-app-owner its owner
        // changed. `not started` would tell the operator it was never touched.
        const { target } = installHandlers();
        const processApp = jest.fn(async () => {
            target.emit('SIGINT');
            target.emit('SIGINT');
        });

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2'], processApp }));

        expect(appsLines()).toEqual(['LOG   apps          0 ok, 1 interrupted, 1 not started']);
    });

    test('an app that finished before the forced exit stays ok', async () => {
        const { target } = installHandlers();
        const processApp = jest.fn(async (appId, report) => {
            addAppToReport(report, { id: appId, name: `App ${appId}`, sheetCount: 1 });
            if (appId === 'app-2') {
                target.emit('SIGINT');
                target.emit('SIGINT');
            }
        });

        await runOverAppsWithReport(runArgs({ appIds: ['app-1', 'app-2', 'app-3'], processApp }));

        expect(appsLines()).toEqual(['LOG   apps          1 ok, 1 interrupted, 1 not started']);
    });
});

describe('runOverAppsWithReport - JSON progress lines (issue #1257)', () => {
    /**
     * Start a JSON run whose lines land on the timeline, beside the log.
     *
     * @returns {() => object[]} Reads the lines written so far, parsed.
     */
    const jsonLines = () => {
        const lines = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => {
                for (const line of text.split('\n').filter(Boolean)) {
                    const parsed = JSON.parse(line);
                    lines.push(parsed);
                    timeline.push(`JSON ${parsed.type}${parsed.appId ? ` ${parsed.appId}` : ''}`);
                }
            },
        });
        return () => lines;
    };

    afterEach(() => {
        resetJsonRun();
    });

    test('run.start comes after the plan is settled and before the first app is touched', async () => {
        jsonLines();

        await runOverAppsWithReport(runArgs());

        const start = timeline.indexOf('JSON run.start');
        expect(start).toBeGreaterThan(timeline.findIndex((line) => line.startsWith('LOG PLAN')));
        expect(start).toBeLessThan(timeline.indexOf('PROCESS app-1'));
        expect(timeline.indexOf('JSON app.start app-1')).toBeLessThan(
            timeline.indexOf('PROCESS app-1')
        );
    });

    test('run.start names each app once, in the order the loop works in', async () => {
        const lines = jsonLines();

        await runOverAppsWithReport(
            runArgs({ appIds: ['app-2', 'app-1', 'app-2'], namedAppIds: ['app-2', 'app-1'] })
        );

        expect(lines()[0]).toMatchObject({ type: 'run.start', appIds: ['app-2', 'app-1'] });
        expect(lines().filter((line) => line.type === 'app.start')).toMatchObject([
            { appId: 'app-2', n: 1, total: 2 },
            { appId: 'app-1', n: 2, total: 2 },
        ]);
    });

    test('an app that fails before it opens has app.start and app.done, but no app.open', async () => {
        const lines = jsonLines();
        const processApp = jest.fn(async (appId, report) => {
            if (appId === 'app-2') {
                throw new Error('could not open the app');
            }
            addAppToReport(report, { id: appId, name: `App ${appId}`, sheetCount: 1 });
        });

        await runOverAppsWithReport(runArgs({ processApp }));

        expect(lines().map((line) => [line.type, line.appId ?? null])).toEqual([
            ['run.start', null],
            ['app.start', 'app-1'],
            ['app.open', 'app-1'],
            ['app.done', 'app-1'],
            ['app.start', 'app-2'],
            ['app.done', 'app-2'],
        ]);
        expect(lines().at(-1)).toMatchObject({ outcome: 'failed', name: null });
        expect(lines()[3]).toMatchObject({ outcome: 'success', durationMs: expect.any(Number) });
    });

    test('a dry run writes the same app lines, from the planner', async () => {
        const lines = jsonLines();
        const planApp = jest.fn(async (appId, report) => {
            addAppToReport(report, { id: appId, name: `App ${appId}`, sheetCount: 0 });
        });

        await runOverAppsWithReport(runArgs({ dryRun: true, planApp }));

        expect(lines().map((line) => [line.type, line.appId ?? null])).toEqual([
            ['run.start', null],
            ['app.start', 'app-1'],
            ['app.open', 'app-1'],
            ['app.done', 'app-1'],
            ['app.start', 'app-2'],
            ['app.open', 'app-2'],
            ['app.done', 'app-2'],
        ]);
        expect(lines()[0]).toMatchObject({ dryRun: true });
    });

    test('outside a JSON run the loop writes no JSON at all', async () => {
        await runOverAppsWithReport(runArgs());

        expect(timeline.some((line) => line.startsWith('JSON'))).toBe(false);
    });
});

describe('runOverAppsWithReport - a partly-done app (issue #1096)', () => {
    /**
     * A processor that opens the app, lands `updated` thumbnails and then throws.
     *
     * @param {object} spec - What the app does.
     * @param {number} spec.updated - Sheets given a new thumbnail before the throw.
     * @param {Error} spec.error - What it throws.
     *
     * @returns {Function} A processApp for `runArgs`.
     */
    const landsThenThrows =
        ({ updated, error }) =>
        async (appId, report) => {
            const entry = addAppToReport(report, { id: appId, sheetCount: 12 });
            recordAppOutcome(entry, {
                sheetsUpdated: updated,
                imagesDir: '/nonexistent',
                imageFileNames: [],
            });
            throw error;
        };

    /**
     * A per-sheet failure, marked as the processors' sheet loops mark it.
     *
     * @param {string} appId - The app.
     *
     * @returns {Error} The marked error.
     */
    const sheetFailure = (appId) =>
        markSheetFailure(new QseowError(`Failed to update 1 of 12 sheet(s) in app ${appId}`), 1);

    /**
     * The JSON lines a run writes, collected.
     *
     * @returns {() => object[]} A getter for the lines written so far.
     */
    const jsonLines = () => {
        const lines = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => {
                for (const line of text.split('\n').filter(Boolean)) {
                    lines.push(JSON.parse(line));
                }
            },
        });
        return () => lines;
    };

    afterEach(() => {
        resetJsonRun();
    });

    test('11 of 12 sheets done is partial: the 11 are reported, and the run exits 2', async () => {
        let seen;
        const outcome = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: async (appId, report) => {
                    seen = report;
                    return landsThenThrows({ updated: 11, error: sheetFailure(appId) })(
                        appId,
                        report
                    );
                },
            })
        );

        expect(outcome).toMatchObject({ attempted: 1, partial: 1, failed: 0, succeeded: 0 });
        expect(exitCodeOf(outcome)).toBe(2);
        expect(seen.apps[0]).toMatchObject({ id: 'app-1', partial: true, sheetsUpdated: 11 });
        expect(seen.apps[0].failed).toBe(false);
    });

    test('a run of only partly-done apps says PARTIAL, never ok', async () => {
        await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: landsThenThrows({ updated: 3, error: sheetFailure('app-1') }),
            })
        );

        const verdict = timeline.filter((line) => line.startsWith('LOG RESULT'));
        expect(verdict).toEqual(['LOG RESULT  PARTIAL']);
    });

    test('a sheet failure with nothing landed is a failed app, exit 1', async () => {
        const outcome = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: landsThenThrows({ updated: 0, error: sheetFailure('app-1') }),
            })
        );

        expect(outcome).toMatchObject({ partial: 0, failed: 1 });
        expect(exitCodeOf(outcome)).toBe(1);
    });

    test('a lost session after sheets landed stays failed', async () => {
        const outcome = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: landsThenThrows({ updated: 5, error: new Error('Socket closed') }),
            })
        );

        expect(outcome).toMatchObject({ partial: 0, failed: 1 });
        expect(exitCodeOf(outcome)).toBe(1);
    });

    test('a failed app before it opens stays failed even with a sheet-failure mark', async () => {
        const outcome = await runOverAppsWithReport(
            runArgs({
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: async (appId) => {
                    throw sheetFailure(appId);
                },
            })
        );

        expect(outcome).toMatchObject({ partial: 0, failed: 1 });
    });

    test('a removal with icons cleared and one sheet failed is partial; no-icon rows do not count', async () => {
        const clears = (rows) => async (appId, report) => {
            const entry = addAppToReport(report, { id: appId, sheetCount: rows.length + 1 });
            rows.forEach((reason, i) =>
                recordSheetDecision(entry, {
                    n: i + 1,
                    title: `s${i + 1}`,
                    action: 'clear',
                    reason,
                })
            );
            throw markSheetFailure(
                new QseowError(`Failed to remove icons for 1 of ${rows.length + 1} sheet(s)`),
                1
            );
        };

        const cleared = await runOverAppsWithReport(
            runArgs({
                command: 'qseow remove-sheet-icons',
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: clears([null, null]),
            })
        );
        expect(cleared).toMatchObject({ partial: 1, failed: 0 });

        const nothingToClear = await runOverAppsWithReport(
            runArgs({
                command: 'qseow remove-sheet-icons',
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                processApp: clears([CLEAR_REASON.NO_ICON, CLEAR_REASON.NO_ICON]),
            })
        );
        expect(nothingToClear).toMatchObject({ partial: 0, failed: 1 });
    });

    test('the JSON report gives the app the outcome partial and counts it', async () => {
        const lines = jsonLines();

        await runOverAppsWithReport(
            runArgs({
                processApp: async (appId, report) => {
                    if (appId === 'app-2') {
                        return landsThenThrows({ updated: 11, error: sheetFailure(appId) })(
                            appId,
                            report
                        );
                    }
                    addAppToReport(report, { id: appId, sheetCount: 1 });
                    return undefined;
                },
            })
        );

        const done = lines().filter((line) => line.type === 'app.done');
        expect(done.map((line) => [line.appId, line.outcome])).toEqual([
            ['app-1', 'success'],
            ['app-2', 'partial'],
        ]);
    });

    test('a dry run never makes an app partial: an incomplete plan stays failed', async () => {
        const outcome = await runOverAppsWithReport(
            runArgs({
                dryRun: true,
                appIds: ['app-1'],
                namedAppIds: ['app-1'],
                planApp: landsThenThrows({ updated: 3, error: sheetFailure('app-1') }),
            })
        );

        expect(outcome).toMatchObject({ partial: 0, failed: 1 });
    });
});

describe('runOverAppsWithReport - tags and collections that match no app (issue #1093)', () => {
    const selector = {
        option: 'qliksensetag',
        value: 'Sales,Old',
        values: [
            { value: 'Sales', apps: 2 },
            { value: 'Old', apps: 0 },
        ],
    };
    const selection = { namedAppIds: [], selectorAppIds: ['app-1', 'app-2'], selector };

    const noMatch = () => timeline.filter((entry) => entry.includes('NO MATCH'));

    test.each(['qseow create-sheet-thumbnails', 'qseow remove-sheet-icons'])(
        '%s warns about it in the summary, and the run is a success',
        async (command) => {
            const result = await runOverAppsWithReport(runArgs({ ...selection, command }));

            expect(noMatch()).toEqual(['WARN   NO MATCH      --qliksensetag "Old" matched no app']);
            expect(exitCodeOf(result)).toBe(0);
        }
    );

    test('BSI_OUTPUT=off leaves out the summary, but not the warning', async () => {
        await runOverAppsWithReport(runArgs({ ...selection, rung: 'off' }));

        expect(noMatch()).toEqual(['WARN NO MATCH: --qliksensetag "Old" matched no app.']);
    });

    test('a dry run says it after its summary', async () => {
        const result = await runOverAppsWithReport(runArgs({ ...selection, dryRun: true }));

        expect(noMatch()).toEqual(['LOG NO MATCH: --qliksensetag "Old" matched no app.']);
        expect(timeline.findIndex((entry) => entry.includes('NO MATCH'))).toBeGreaterThan(
            timeline.findIndex((entry) => entry.includes('Summary: '))
        );
        expect(exitCodeOf(result)).toBe(0);
    });
});
