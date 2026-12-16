import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
}));

jest.unstable_mockModule('../../util/log-error.js', () => ({ logError: jest.fn() }));

const restoreLiveTerminal = jest.fn();
jest.unstable_mockModule('../../util/run-live.js', () => ({ restoreLiveTerminal }));

const { runCommand } = await import('../run-command.js');
const { markInterrupted, resetInterruptState, INTERRUPT_SOURCES } =
    await import('../../util/interrupt.js');
const { startStdinStop, releaseStdinStop, isStdinStopActive } =
    await import('../../util/stdin-stop.js');
const { PassThrough } = await import('node:stream');
const { createRunOutcome } = await import('../../util/run-outcome.js');
const { beginJsonRun, noteJsonRunReport, resetJsonRun } =
    await import('../../util/run-report-json.js');

/**
 * The exit code the process had before this suite ran, so a test that sets it
 * cannot make the Jest worker itself exit non-zero.
 */
let originalExitCode;

beforeEach(() => {
    jest.clearAllMocks();
    resetInterruptState();
    resetJsonRun();
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
});

afterEach(() => {
    releaseStdinStop();
    resetInterruptState();
    resetJsonRun();
    process.exitCode = originalExitCode;
});

describe('runCommand exit codes', () => {
    test('a successful command leaves the exit code alone', async () => {
        await runCommand('TEST', async () => true);

        expect(process.exitCode).toBeUndefined();
    });

    test('a command reporting failure exits 1', async () => {
        await runCommand('TEST', async () => false);

        expect(process.exitCode).toBe(1);
    });

    test('a throwing command exits 1 without rethrowing', async () => {
        await expect(
            runCommand('TEST', async () => {
                throw new Error('server unreachable');
            })
        ).resolves.toBe(false);

        expect(process.exitCode).toBe(1);
    });
});

describe('runCommand when the run is interrupted (issue #1107)', () => {
    test('SIGINT exits 130 even though nothing failed', async () => {
        // The app loop stops at a boundary, so an interrupted run can report
        // success. Exiting 0 there would tell a scheduler the run did its job
        // when the operator had just stopped it.
        await runCommand('TEST', async () => {
            markInterrupted('SIGINT');
            return true;
        });

        expect(process.exitCode).toBe(130);
    });

    test('SIGTERM exits 143', async () => {
        await runCommand('TEST', async () => {
            markInterrupted('SIGTERM');
            return true;
        });

        expect(process.exitCode).toBe(143);
    });

    test('the signal code wins over the ordinary failure code', async () => {
        await runCommand('TEST', async () => {
            markInterrupted('SIGINT');
            return false;
        });

        // "A person stopped this" is the more useful thing to tell a
        // scheduler than "something went wrong".
        expect(process.exitCode).toBe(130);
    });

    test('the signal code wins even when the command threw on the way out', async () => {
        await runCommand('TEST', async () => {
            markInterrupted('SIGINT');
            throw new Error('Protocol error: Target closed');
        });

        expect(process.exitCode).toBe(130);
    });

    test('the terminal is still restored on the interrupt path', async () => {
        await runCommand('TEST', async () => {
            markInterrupted('SIGINT');
            return true;
        });

        expect(restoreLiveTerminal).toHaveBeenCalled();
    });
});

describe('runCommand releasing a --stop-on-stdin reader (issue #1258)', () => {
    // Read, standard input keeps the process alive until the parent closes it, and that close
    // would then count as a stop. So every way out of a run lets go of it.
    test.each([
        ['a run that succeeded', async () => true],
        ['a run that failed', async () => false],
        [
            'a run that threw before its first app',
            async () => {
                throw new Error('server unreachable');
            },
        ],
        [
            'a run that was stopped',
            async () => {
                markInterrupted(null, INTERRUPT_SOURCES.STDIN);
                return true;
            },
        ],
    ])('%s', async (_label, run) => {
        const stream = new PassThrough();
        startStdinStop({ stream, onStop: jest.fn(), logger: { warn: jest.fn() } });

        await runCommand('TEST', run);

        expect(isStdinStopActive()).toBe(false);
        expect(stream.destroyed).toBe(true);
    });

    test('before the exit code is decided, so a close after the run cannot become a stop', async () => {
        const onStop = jest.fn();
        const stream = new PassThrough();
        startStdinStop({ stream, onStop, logger: { warn: jest.fn() } });

        await runCommand('TEST', async () => true);
        stream.emit('end');

        expect(onStop).not.toHaveBeenCalled();
        expect(process.exitCode).toBeUndefined();
    });

    test('a stop on standard input exits 143', async () => {
        await runCommand('TEST', async () => {
            markInterrupted(null, INTERRUPT_SOURCES.STDIN);
            return true;
        });

        expect(process.exitCode).toBe(143);
    });

    test('without a reader it does nothing', async () => {
        await runCommand('TEST', async () => true);

        expect(isStdinStopActive()).toBe(false);
    });
});

describe('runCommand grading a run outcome (issue #1090)', () => {
    const outcome = (counts) => async () => createRunOutcome(counts);

    test('every app processed: exit code untouched, true returned', async () => {
        await expect(
            runCommand('TEST', outcome({ selected: 2, attempted: 2, failed: 0 }))
        ).resolves.toBe(true);

        expect(process.exitCode).toBeUndefined();
    });

    test('some apps failed: exit 2, and the count is not collapsed on the way', async () => {
        await expect(
            runCommand('TEST', outcome({ selected: 50, attempted: 50, failed: 1 }))
        ).resolves.toBe(false);

        expect(process.exitCode).toBe(2);
    });

    test('every app failed: exit 1', async () => {
        await runCommand('TEST', outcome({ selected: 3, attempted: 3, failed: 3 }));

        expect(process.exitCode).toBe(1);
    });

    test('no app started: exit 1', async () => {
        await runCommand('TEST', outcome({ selected: 0, attempted: 0, failed: 0 }));

        expect(process.exitCode).toBe(1);
    });

    test('an interrupted run still exits with the signal code', async () => {
        await runCommand('TEST', async () => {
            markInterrupted('SIGTERM');
            return createRunOutcome({ selected: 3, attempted: 1, failed: 0, interrupted: true });
        });

        expect(process.exitCode).toBe(143);
    });

    test('a signal after the outcome was graded still wins', async () => {
        await runCommand('TEST', async () => {
            const result = createRunOutcome({ selected: 2, attempted: 2, failed: 1 });
            markInterrupted('SIGINT');
            return result;
        });

        expect(process.exitCode).toBe(130);
    });
});

describe('runCommand writing the JSON run report (issue #1090)', () => {
    /**
     * Collects what runCommand writes to stdout during one call.
     *
     * @param {Function} body - Runs with stdout captured.
     *
     * @returns {Promise<string[]>} The lines written.
     */
    const stdoutOf = async (body) => {
        const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        try {
            await body();
            return spy.mock.calls
                .map((call) => String(call[0]))
                .join('')
                .split('\n')
                .filter(Boolean);
        } finally {
            spy.mockRestore();
        }
    };

    test('nothing is written outside a JSON run', async () => {
        const lines = await stdoutOf(() =>
            runCommand('TEST', async () =>
                createRunOutcome({ selected: 1, attempted: 1, failed: 0 })
            )
        );

        expect(lines).toEqual([]);
    });

    test('one line, stating the graded outcome and the final exit code', async () => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', toolVersion: 't' });

        const lines = await stdoutOf(() =>
            runCommand('TEST', async () => {
                noteJsonRunReport({
                    command: 'qseow create-sheet-thumbnails',
                    dryRun: false,
                    selection: { named: 2, fromSelector: 0, total: 2, selector: null },
                    apps: [
                        { id: 'a', sheets: [], failed: false },
                        { id: 'b', sheets: [], failed: true },
                    ],
                    startedAt: 0,
                    finishedAt: 1,
                });
                return createRunOutcome({ selected: 2, attempted: 2, failed: 1 });
            })
        );

        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0])).toMatchObject({
            type: 'run.done',
            outcome: 'partial',
            exitCode: 2,
            appsAttempted: 2,
        });
    });

    test('a command that threw before any app is not started, and says why', async () => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', toolVersion: 't' });

        const lines = await stdoutOf(() =>
            runCommand('TEST', async () => {
                throw new Error('Missing certificate file(s)');
            })
        );

        expect(JSON.parse(lines[0])).toMatchObject({
            outcome: 'not-started',
            exitCode: 1,
            appsAttempted: 0,
            error: { message: 'Missing certificate file(s)' },
        });
    });

    test('an interrupted run reports the signal code it exits with', async () => {
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', toolVersion: 't' });

        const lines = await stdoutOf(() =>
            runCommand('TEST', async () => {
                markInterrupted('SIGINT');
                return false;
            })
        );

        expect(JSON.parse(lines[0])).toMatchObject({
            outcome: 'interrupted',
            exitCode: 130,
            interrupted: { signal: 'SIGINT' },
        });
    });
});
