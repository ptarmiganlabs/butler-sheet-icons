import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
    },
}));

const { logger } = await import('../../../globals.js');
const { runOverApps } = await import('../run-over-apps.js');
const { markInterrupted, resetInterruptState } = await import('../interrupt.js');
const { gradeRun } = await import('../run-outcome.js');

/**
 * The exit code a run outcome grades to (issue #1090).
 *
 * @param {object} outcome - From `runOverApps`.
 *
 * @returns {number} The exit code.
 */
const exitCodeOf = (outcome) => gradeRun(outcome).exitCode;

const CTX = { logPrefix: 'TEST PREFIX' };

/**
 * Joins everything logged at error level, for substring assertions.
 *
 * @returns {string} All error lines, newline separated.
 */
const errorLog = () => logger.error.mock.calls.map((call) => String(call[0])).join('\n');

/**
 * Joins everything logged at info level, for substring assertions.
 *
 * @returns {string} All info lines, newline separated.
 */
const infoLog = () => logger.info.mock.calls.map((call) => String(call[0])).join('\n');

beforeEach(() => {
    jest.clearAllMocks();
    resetInterruptState();
});

afterEach(() => {
    resetInterruptState();
});

describe('runOverApps', () => {
    test('runs the worker once per app', async () => {
        const worker = jest.fn().mockResolvedValue(true);

        await runOverApps(['a', 'b', 'c'], CTX, worker);

        expect(worker.mock.calls.map((call) => call[0])).toEqual(['a', 'b', 'c']);
    });

    test('hands the worker the same position the app n/total log line states', async () => {
        // One owner for the number (issue #1110): the live view and the
        // committed board row read this instead of keeping their own
        // counters that agree by convention. Deduplication applies before
        // numbering, so the duplicate 'a' does not inflate the total.
        const worker = jest.fn().mockResolvedValue(true);

        await runOverApps(['a', 'b', 'a'], CTX, worker);

        expect(worker.mock.calls.map((call) => call[1])).toEqual([
            { n: 1, total: 2 },
            { n: 2, total: 2 },
        ]);
    });

    test('reports success when every app was processed', async () => {
        const result = await runOverApps(['a', 'b'], CTX, jest.fn().mockResolvedValue(true));

        expect(result).toMatchObject({ selected: 2, attempted: 2, succeeded: 2, failed: 0 });
        expect(exitCodeOf(result)).toBe(0);
    });

    test('processes an app named twice only once', async () => {
        // An app can be named by both --appid and a collection.
        const worker = jest.fn().mockResolvedValue(true);

        const result = await runOverApps(['a', 'b', 'a'], CTX, worker);

        expect(worker).toHaveBeenCalledTimes(2);
        expect(result).toMatchObject({ selected: 2, attempted: 2, succeeded: 2 });
    });

    test('counts the deduplicated apps, not the raw input, in the summary', async () => {
        // The summary line is the only place the count reaches the operator. Without a
        // failing app the line never fires, so a duplicate-only test cannot pin it - and
        // `uniqueAppIds.length` could silently become `appIds.length`.
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') throw new Error('engine unreachable');
        });

        await runOverApps(['a', 'b', 'a'], CTX, worker);

        expect(errorLog()).toContain('Failed to process 1 of 2 app(s)');
    });

    describe('a failing app', () => {
        test('does not stop the apps after it', async () => {
            const worker = jest.fn(async (appId) => {
                if (appId === 'a') throw new Error('engine unreachable');
            });

            await runOverApps(['a', 'b', 'c'], CTX, worker);

            expect(worker).toHaveBeenCalledTimes(3);
        });

        test('is counted rather than ignored', async () => {
            // Nothing counted these before, so a run in which every app failed was
            // indistinguishable from a clean one.
            const worker = jest.fn(async (appId) => {
                if (appId !== 'b') throw new Error('engine unreachable');
            });

            const result = await runOverApps(['a', 'b', 'c'], CTX, worker);

            // The count itself comes back, not a boolean made from it (issue #1090): two of
            // three failed, one succeeded, which grades as a partial success.
            expect(result).toMatchObject({ attempted: 3, succeeded: 1, failed: 2 });
            expect(exitCodeOf(result)).toBe(2);
            expect(errorLog()).toContain('Failed to process 2 of 3 app(s)');
        });

        test('is named in the log, with the reason', async () => {
            const worker = jest.fn(async () => {
                throw new Error('engine unreachable');
            });

            await runOverApps(['app-a'], CTX, worker);

            expect(errorLog()).toContain('TEST PREFIX: Failed to process app app-a');
            expect(errorLog()).toContain('engine unreachable');
        });

        test('produces a summary naming the counts', async () => {
            const worker = jest.fn(async (appId) => {
                if (appId === 'b') throw new Error('engine unreachable');
            });

            await runOverApps(['a', 'b', 'c'], CTX, worker);

            expect(errorLog()).toContain('Failed to process 1 of 3 app(s)');
        });

        test('does not reject, so the caller decides what a failure means', async () => {
            const worker = jest.fn(async () => {
                throw new Error('engine unreachable');
            });

            const result = await runOverApps(['a'], CTX, worker);

            expect(result).toMatchObject({ attempted: 1, succeeded: 0, failed: 1 });
            expect(exitCodeOf(result)).toBe(1);
        });
    });

    describe('no apps at all', () => {
        test('never calls the worker', async () => {
            const worker = jest.fn();

            await runOverApps([], CTX, worker);

            expect(worker).not.toHaveBeenCalled();
        });

        test('is reported as an error, not as a clean run', async () => {
            // An unresolvable collection is not the same as "nothing to do".
            await runOverApps([], CTX, jest.fn());

            expect(errorLog()).toContain('No apps to process');
        });

        test('includes the caller-supplied hint about which options to check', async () => {
            await runOverApps(
                [],
                { ...CTX, emptySelectionHint: 'Check the --appid and --collectionid options.' },
                jest.fn()
            );

            expect(errorLog()).toContain('Check the --appid and --collectionid options.');
        });

        test('omits the hint cleanly when the caller supplied none', async () => {
            await runOverApps([], CTX, jest.fn());

            expect(errorLog()).toContain('No apps to process.');
            expect(errorLog()).not.toContain('undefined');
        });

        test('reports failure, not a vacuous success', async () => {
            // An empty selection comes back with nothing attempted: the operator asked for
            // apps and got none, which grades as a run that did not start - exit 1, never 0.
            const result = await runOverApps([], CTX, jest.fn());

            expect(result).toMatchObject({ selected: 0, attempted: 0 });
            expect(exitCodeOf(result)).toBe(1);
        });
    });

    test('logs no failure summary when every app succeeded', async () => {
        await runOverApps(['a', 'b'], CTX, jest.fn().mockResolvedValue(true));

        expect(errorLog()).not.toContain('Failed to process');
    });

    test('survives a worker that throws a non-Error', async () => {
        const worker = jest.fn(async () => {
            throw 'just a string';
        });

        const result = await runOverApps(['a'], CTX, worker);

        expect(result.failed).toBe(1);
        expect(errorLog()).toContain('just a string');
    });
});

describe('runOverApps when the run is interrupted (issue #1107)', () => {
    test('stops starting new apps at the app boundary', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') markInterrupted('SIGINT');
        });

        await runOverApps(['a', 'b', 'c', 'd'], CTX, worker);

        // Every app past the boundary is one the operator can be told was
        // left exactly as it was - which is the whole point of the report.
        expect(worker.mock.calls.map((call) => call[0])).toEqual(['a', 'b']);
    });

    test('says how many apps were not started', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'a') markInterrupted('SIGINT');
        });

        await runOverApps(['a', 'b', 'c'], CTX, worker);

        expect(infoLog()).toContain('2 of 3 app(s) were not started');
    });

    test('never announces an app it did not start', async () => {
        const worker = jest.fn(async () => markInterrupted('SIGINT'));

        await runOverApps(['first', 'second'], CTX, worker);

        expect(infoLog()).not.toContain('second');
    });

    test('an abandoned app is not counted as a failed one', async () => {
        const worker = jest.fn(async () => {
            markInterrupted('SIGINT');
            // Shutdown closes the browser, so the in-flight await rejects
            // exactly like a real failure would.
            throw new Error('Protocol error: Target closed');
        });

        await runOverApps(['a', 'b'], CTX, worker);

        // An operator who pressed Ctrl-C and reads "1 failed" goes looking for
        // a broken app that does not exist.
        expect(errorLog()).not.toContain('Failed to process');
        expect(infoLog()).toContain('it was abandoned');
    });

    test('the cause of the abandonment is still available, just not as an error', async () => {
        const worker = jest.fn(async () => {
            markInterrupted('SIGTERM');
            throw new Error('Protocol error: Target closed');
        });

        await runOverApps(['a'], CTX, worker);

        expect(infoLog()).toContain('Target closed');
    });

    test('a genuine failure before the signal is still reported as a failure', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'a') throw new Error('server unreachable');
            markInterrupted('SIGINT');
        });

        const result = await runOverApps(['a', 'b', 'c'], CTX, worker);

        expect(result).toMatchObject({ failed: 1, interrupted: true });
        expect(errorLog()).toContain('Failed to process app a');
    });

    test('an interrupted run with nothing failing says so, and grades as interrupted', async () => {
        // The loop counted no failure - it stopped at a boundary - so the
        // interruption has to travel with the counts, or the run would exit 0.
        const worker = jest.fn(async () => markInterrupted('SIGINT'));

        const result = await runOverApps(['a', 'b'], CTX, worker);

        expect(result).toMatchObject({ attempted: 1, failed: 0, interrupted: true });
        expect(exitCodeOf(result)).toBe(130);
    });
});

describe('runOverApps when a failure makes going on unsafe (issue #1209)', () => {
    /**
     * The error a failed owner restore throws: an app failure, marked to stop the run.
     *
     * @returns {Error} The error.
     */
    const stoppingError = () =>
        Object.assign(new Error('Could not give app b back to its original owner ACME\\anna'), {
            stopsRun: true,
            stopReason:
                'BSI could not give an app back to its original owner, so it changes no further owners',
        });

    test('does not start another app after it', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') {
                throw stoppingError();
            }
        });

        const result = await runOverApps(['a', 'b', 'c', 'd'], CTX, worker);

        expect(worker.mock.calls.map(([appId]) => appId)).toEqual(['a', 'b']);
        // App a succeeded, yet the run exits 1: it stopped itself, and an app may be
        // left with the wrong owner (issue #1090).
        expect(result).toMatchObject({ attempted: 2, succeeded: 1, failed: 1, stopped: true });
        expect(exitCodeOf(result)).toBe(1);
    });

    test('counts the app as failed and says why the rest were not started', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') {
                throw stoppingError();
            }
        });

        await runOverApps(['a', 'b', 'c', 'd'], CTX, worker);

        expect(errorLog()).toContain('TEST PREFIX: Failed to process app b');
        expect(errorLog()).toContain(
            'Stopping the run: BSI could not give an app back to its original owner'
        );
        expect(errorLog()).toContain('2 of 4 app(s) were not started');
        expect(errorLog()).toContain('Failed to process 1 of 4 app(s)');
    });

    test('an ordinary failure still lets the run go on', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') {
                throw new Error('Failed to create a thumbnail for 1 of 9 sheet(s)');
            }
        });

        await runOverApps(['a', 'b', 'c'], CTX, worker);

        expect(worker).toHaveBeenCalledTimes(3);
        expect(errorLog()).not.toContain('Stopping the run');
    });
});

describe('runOverApps with a partly-done app (issue #1096)', () => {
    /**
     * An error as the report's wrapper hands it on for a partly-done app.
     *
     * @param {string} message - The error's message.
     *
     * @returns {Error} The marked error.
     */
    const partialError = (message = 'Failed to update 1 of 12 sheet(s) in app b') =>
        Object.assign(new Error(message), { sheetsFailed: 1, appPartial: true });

    /**
     * Joins everything logged at warn level, for substring assertions.
     *
     * @returns {string} All warn lines, newline separated.
     */
    const warnLog = () => logger.warn.mock.calls.map((call) => String(call[0])).join('\n');

    test('counts it apart from a failure, and goes on to the next app', async () => {
        const worker = jest.fn(async (appId) => {
            if (appId === 'b') {
                throw partialError();
            }
        });

        const outcome = await runOverApps(['a', 'b', 'c'], CTX, worker);

        expect(worker).toHaveBeenCalledTimes(3);
        expect(outcome).toMatchObject({ attempted: 3, succeeded: 2, partial: 1, failed: 0 });
        expect(exitCodeOf(outcome)).toBe(2);
    });

    test('says so at warn, with the reason, and logs no app failure', async () => {
        await runOverApps(['a', 'b'], CTX, async (appId) => {
            if (appId === 'b') {
                throw partialError();
            }
        });

        expect(warnLog()).toContain(
            'TEST PREFIX: App b was only partly processed: Failed to update 1 of 12 sheet(s) in app b'
        );
        expect(warnLog()).toContain('Only partly processed 1 of 2 app(s)');
        expect(errorLog()).not.toContain('Failed to process');
    });

    test('a run of one partly-done app exits 2, not 1', async () => {
        const outcome = await runOverApps(['b'], CTX, async () => {
            throw partialError();
        });

        expect(outcome).toMatchObject({ attempted: 1, succeeded: 0, partial: 1, failed: 0 });
        expect(exitCodeOf(outcome)).toBe(2);
    });

    test('a partly-done app beside a failed one still exits 2', async () => {
        const outcome = await runOverApps(['a', 'b'], CTX, async (appId) => {
            throw appId === 'a' ? new Error('could not open the app') : partialError();
        });

        expect(outcome).toMatchObject({ partial: 1, failed: 1, succeeded: 0 });
        expect(exitCodeOf(outcome)).toBe(2);
    });

    test('a sheet-failure mark alone is not enough: the report decides partial', async () => {
        // Only the report can see whether any of the app's work landed. Without its verdict the
        // loop must count the app as failed.
        const outcome = await runOverApps(['a'], CTX, async () => {
            throw Object.assign(new Error('Failed to update 2 of 2 sheet(s) in app a'), {
                sheetsFailed: 2,
            });
        });

        expect(outcome).toMatchObject({ partial: 0, failed: 1 });
        expect(exitCodeOf(outcome)).toBe(1);
    });

    test('a partly-done app whose failure also stops the run counts as failed', async () => {
        const worker = jest.fn(async () => {
            throw Object.assign(partialError(), {
                stopsRun: true,
                stopReason: 'owner not restored',
            });
        });

        const outcome = await runOverApps(['a', 'b'], CTX, worker);

        expect(worker).toHaveBeenCalledTimes(1);
        expect(outcome).toMatchObject({ partial: 0, failed: 1, stopped: true });
    });
});
