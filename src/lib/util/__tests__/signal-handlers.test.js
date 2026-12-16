import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { EventEmitter } from 'node:events';

const emitRunVerdictOnce = jest.fn();

// Mocked so these tests are about the shutdown decisions, not about report
// rendering - which `run-report.test.js` owns. Importing the real module here
// would also pull winston in behind the logger this suite replaces.
jest.unstable_mockModule('../run-report.js', () => ({ emitRunVerdictOnce }));

const {
    installSignalHandlers,
    requestStopFromStdin,
    requestStopFromClosedOutput,
    resetSignalHandlerState,
    INTERRUPT_EXIT_WATCHDOG_MS,
    HANDLED_SIGNALS,
    SHOW_CURSOR,
} = await import('../signal-handlers.js');

const { startStdinStop, releaseStdinStop } = await import('../stdin-stop.js');
const { PassThrough } = await import('node:stream');

const {
    resetInterruptState,
    isInterrupted,
    interruptSignal,
    interruptSource,
    interruptExitCode,
    interruptAbortSignal,
    registerInterruptAction,
    beginInterruptibleRun,
    endInterruptibleRun,
} = await import('../interrupt.js');

/**
 * Every test installs onto a throwaway emitter with an injected `exit` spy, so
 * nothing here registers a listener on the real `process` or takes the Jest
 * worker down with it.
 */
let target;
let exit;
let logger;
let restoreTerminal;
let stdout;
let flushAndExit;

beforeEach(() => {
    resetSignalHandlerState();
    resetInterruptState();
    emitRunVerdictOnce.mockClear();

    target = new EventEmitter();
    exit = jest.fn();
    logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
    restoreTerminal = jest.fn();
    stdout = { isTTY: true, write: jest.fn() };
    // Synchronous stand-in for the real drain-then-exit helper, so these tests
    // stay about the shutdown DECISIONS. The draining itself is deferred by a
    // `setImmediate` and is covered by flush-exit.test.js.
    flushAndExit = jest.fn((code, opts) => (opts?.exit ?? exit)(code));
});

afterEach(() => {
    resetSignalHandlerState();
    resetInterruptState();
    jest.useRealTimers();
});

/**
 * Installs the handlers with the shared test doubles.
 *
 * @param {object} [overrides] - Dependency overrides.
 *
 * @returns {void}
 */
const install = (overrides = {}) =>
    installSignalHandlers({
        logger,
        exit,
        target,
        restoreTerminal,
        stdout,
        flushAndExit,
        ...overrides,
    });

/**
 * The lines the logger was given, joined, for substring assertions.
 *
 * @returns {string} All warn and info lines, newline separated.
 */
const loggedText = () =>
    [...logger.warn.mock.calls, ...logger.info.mock.calls].map(([line]) => line).join('\n');

describe('installation', () => {
    test('listens for every handled signal', () => {
        install();

        for (const signal of HANDLED_SIGNALS) {
            expect(target.listenerCount(signal)).toBe(1);
        }
    });

    test('handles SIGHUP, or a dropped SSH session orphans the browser', () => {
        // Node's default disposition for SIGHUP terminates without running
        // `process.on('exit')` - measured - and that hook is the last thing
        // that would close a Chromium spawned `detached` into its own process
        // group. Puppeteer's own SIGHUP handler is switched off at launch, so
        // this listener is the only remaining cover.
        expect(HANDLED_SIGNALS).toContain('SIGHUP');
    });

    test('re-installing replaces rather than stacks listeners', () => {
        install();
        install();

        // Two listeners would run the whole shutdown twice.
        expect(target.listenerCount('SIGINT')).toBe(1);
    });

    test('a target that cannot take listeners does not throw', () => {
        const hostile = {
            /**
             * Refuses every listener, like a stripped-down SEA environment.
             *
             * @returns {void}
             */
            on() {
                throw new Error('no listeners here');
            },
        };

        expect(() => install({ target: hostile })).not.toThrow();
    });
});

describe('a signal outside a run', () => {
    test('exits immediately with the signal exit code', () => {
        install();

        target.emit('SIGINT');

        // Nothing to unwind, no report to wait for. Waiting would make Ctrl-C
        // look ignored for eight seconds and exit with the same code anyway.
        expect(exit).toHaveBeenCalledWith(130);
    });

    test('SIGTERM exits 143', () => {
        install();

        target.emit('SIGTERM');

        expect(exit).toHaveBeenCalledWith(143);
    });

    test('restores the terminal before logging', () => {
        install();

        target.emit('SIGINT');

        // Under the live view the console transport is silenced and the cursor
        // hidden, so a line logged first would be invisible.
        expect(restoreTerminal).toHaveBeenCalled();
        expect(restoreTerminal.mock.invocationCallOrder[0]).toBeLessThan(
            logger.warn.mock.invocationCallOrder[0]
        );
    });
});

describe('a signal during a run', () => {
    beforeEach(() => {
        beginInterruptibleRun();
    });

    afterEach(() => {
        endInterruptibleRun();
    });

    test('does not exit - the run is left to unwind and report', () => {
        install();

        target.emit('SIGINT');

        expect(exit).not.toHaveBeenCalled();
    });

    test('records the interrupt and aborts pending sleeps', () => {
        const abort = interruptAbortSignal();
        install();

        target.emit('SIGINT');

        expect(isInterrupted()).toBe(true);
        expect(interruptSignal()).toBe('SIGINT');
        expect(abort.aborted).toBe(true);
    });

    test('closes the browser through the teardown registry', () => {
        const closeBrowser = jest.fn();
        registerInterruptAction(closeBrowser);
        install();

        target.emit('SIGINT');

        // Asserted, not assumed: this is the thing that makes every in-flight
        // Puppeteer await reject, which is what unwinds the run at all.
        expect(closeBrowser).toHaveBeenCalledTimes(1);
    });

    test('tells the operator a second Ctrl-C exits at once', () => {
        install();

        target.emit('SIGINT');

        expect(loggedText()).toContain('press Ctrl-C again to exit immediately');
    });

    test('a second signal exits immediately, mid-shutdown', () => {
        install();

        target.emit('SIGINT');
        expect(exit).not.toHaveBeenCalled();

        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(130);
        expect(loggedText()).toContain('Second SIGINT');
    });

    test('a second signal of the other kind also exits, keeping the first code', () => {
        install();

        target.emit('SIGINT');
        target.emit('SIGTERM');

        // The first signal owns the shutdown, so it owns the exit code too.
        expect(exit).toHaveBeenCalledWith(130);
    });

    test('a second signal emits the verdict before exiting', () => {
        install();

        target.emit('SIGINT');
        target.emit('SIGINT');

        expect(emitRunVerdictOnce).toHaveBeenCalled();
    });

    test('exits at most once however many signals arrive', () => {
        install();

        target.emit('SIGINT');
        target.emit('SIGINT');
        target.emit('SIGINT');
        target.emit('SIGTERM');

        expect(exit).toHaveBeenCalledTimes(1);
    });
});

describe('a stop on standard input (issue #1258)', () => {
    afterEach(() => {
        releaseStdinStop();
        endInterruptibleRun();
    });

    test('goes nowhere before the handlers are installed', () => {
        expect(requestStopFromStdin()).toBe(false);

        expect(isInterrupted()).toBe(false);
        expect(exit).not.toHaveBeenCalled();
    });

    test('outside a run, exits at once with 143, and the log says standard input', () => {
        install();

        expect(requestStopFromStdin()).toBe(true);

        expect(exit).toHaveBeenCalledWith(143);
        expect(interruptSource()).toBe('stdin');
        expect(interruptSignal()).toBeNull();
        expect(loggedText()).toBe('Stop requested on standard input. Exiting.');
    });

    test('during a run, stops it the way the first signal does, and says how to exit at once', () => {
        const closeBrowser = jest.fn();
        const abort = interruptAbortSignal();
        registerInterruptAction(closeBrowser);
        beginInterruptibleRun();
        install();

        requestStopFromStdin();

        expect(exit).not.toHaveBeenCalled();
        expect(abort.aborted).toBe(true);
        expect(closeBrowser).toHaveBeenCalledTimes(1);
        expect(loggedText()).toBe(
            'Stop requested on standard input. Stopping the run and reporting what has already been done - write stop again to exit immediately.'
        );
    });

    test('a second stop exits at once, with 143', () => {
        beginInterruptibleRun();
        install();

        requestStopFromStdin();
        requestStopFromStdin();

        expect(exit).toHaveBeenCalledTimes(1);
        expect(exit).toHaveBeenCalledWith(143);
        expect(loggedText()).toContain(
            'Second stop requested on standard input. Exiting immediately.'
        );
        expect(emitRunVerdictOnce).toHaveBeenCalled();
    });

    test("a stop after a signal exits at once, keeping the signal's code", () => {
        beginInterruptibleRun();
        install();

        target.emit('SIGINT');
        requestStopFromStdin();

        expect(exit).toHaveBeenCalledWith(130);
    });

    test("a signal after a stop exits at once, keeping the stop's code", () => {
        beginInterruptibleRun();
        install();

        requestStopFromStdin();
        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(143);
        expect(loggedText()).toContain('Second SIGINT received. Exiting immediately.');
    });

    test('installing the handlers connects the reader to them, and a reset disconnects it', async () => {
        beginInterruptibleRun();
        install();
        const stream = new PassThrough();
        startStdinStop({ stream, logger });

        stream.write('stop\n');
        await new Promise((resolve) => setImmediate(resolve));
        expect(interruptSource()).toBe('stdin');

        releaseStdinStop();
        resetSignalHandlerState();
        resetInterruptState();
        const later = new PassThrough();
        startStdinStop({ stream: later, logger });

        later.write('stop\n');
        await new Promise((resolve) => setImmediate(resolve));
        expect(isInterrupted()).toBe(false);
    });
});

describe('a closed output (issue #1275)', () => {
    afterEach(() => {
        endInterruptibleRun();
    });

    test('goes nowhere before the handlers are installed, so the caller exits itself', () => {
        expect(requestStopFromClosedOutput()).toBe(false);

        expect(isInterrupted()).toBe(false);
        expect(exit).not.toHaveBeenCalled();
    });

    test('outside a run, exits at once with 141', () => {
        install();

        expect(requestStopFromClosedOutput()).toBe(true);

        expect(exit).toHaveBeenCalledWith(141);
        expect(interruptSource()).toBe('output');
        expect(interruptSignal()).toBeNull();
        expect(loggedText()).toBe(
            "This run's output was closed by the program reading it. Exiting."
        );
    });

    test('during a run, stops it the way the first signal does', () => {
        const closeBrowser = jest.fn();
        const abort = interruptAbortSignal();
        registerInterruptAction(closeBrowser);
        beginInterruptibleRun();
        install();

        expect(requestStopFromClosedOutput()).toBe(true);

        expect(exit).not.toHaveBeenCalled();
        expect(abort.aborted).toBe(true);
        expect(closeBrowser).toHaveBeenCalledTimes(1);
        expect(loggedText()).toBe(
            "This run's output was closed by the program reading it. Stopping the run and reporting what has already been done - press Ctrl-C to exit immediately."
        );
    });

    test('a later close is the same close reported again, not a second request', () => {
        beginInterruptibleRun();
        install();

        requestStopFromClosedOutput();
        expect(requestStopFromClosedOutput()).toBe(true);

        expect(exit).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    test("a close while a signal's shutdown runs changes nothing: the signal keeps its code", () => {
        beginInterruptibleRun();
        install();

        target.emit('SIGTERM');
        expect(requestStopFromClosedOutput()).toBe(true);

        expect(exit).not.toHaveBeenCalled();
        expect(interruptSource()).toBe('signal');

        target.emit('SIGTERM');
        expect(exit).toHaveBeenCalledWith(143);
    });

    test('a stdin stop first, then the close: one stop, and the stdin stop keeps its 143', () => {
        beginInterruptibleRun();
        install();

        requestStopFromStdin();
        expect(requestStopFromClosedOutput()).toBe(true);

        expect(exit).not.toHaveBeenCalled();
        expect(interruptSource()).toBe('stdin');
        expect(interruptExitCode()).toBe(143);
    });

    test("the close first, then a stop line: a second request, which exits at once with the close's 141", () => {
        // A closed standard input after the close is no request at all: stdin-stop.js drops an
        // end of input once the run is stopping. Only a deliberate `stop` line gets here.
        beginInterruptibleRun();
        install();

        requestStopFromClosedOutput();
        requestStopFromStdin();

        expect(exit).toHaveBeenCalledWith(141);
    });

    test("a signal after a close exits at once, keeping the close's 141", () => {
        beginInterruptibleRun();
        install();

        requestStopFromClosedOutput();
        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(141);
    });

    test('a stalled shutdown is ended by the watchdog, with 141', () => {
        jest.useFakeTimers();
        beginInterruptibleRun();
        install();

        requestStopFromClosedOutput();
        jest.advanceTimersByTime(INTERRUPT_EXIT_WATCHDOG_MS);

        expect(exit).toHaveBeenCalledWith(141);
    });
});

describe('the watchdog', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        beginInterruptibleRun();
    });

    afterEach(() => {
        endInterruptibleRun();
    });

    test('exits if graceful shutdown stalls', () => {
        install();

        target.emit('SIGTERM');
        expect(exit).not.toHaveBeenCalled();

        jest.advanceTimersByTime(INTERRUPT_EXIT_WATCHDOG_MS);

        // `docker stop` sends one signal and nobody is there to send a second,
        // so this is the only bound on shutdown in a container.
        expect(exit).toHaveBeenCalledWith(143);
    });

    test('fires inside docker stop’s ten-second grace period', () => {
        expect(INTERRUPT_EXIT_WATCHDOG_MS).toBeLessThan(10_000);
    });

    test('emits the verdict, so a stalled shutdown still reports', () => {
        install();

        target.emit('SIGINT');
        jest.advanceTimersByTime(INTERRUPT_EXIT_WATCHDOG_MS);

        expect(emitRunVerdictOnce).toHaveBeenCalled();
        expect(loggedText()).toContain('Shutdown did not finish');
    });

    test('is cancelled by a second signal, so the exit happens once', () => {
        install();

        target.emit('SIGINT');
        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledTimes(1);

        jest.advanceTimersByTime(INTERRUPT_EXIT_WATCHDOG_MS * 2);

        expect(exit).toHaveBeenCalledTimes(1);
    });

    test('is cleared on reset, so it cannot outlive the run that armed it', () => {
        install();

        target.emit('SIGINT');
        expect(jest.getTimerCount()).toBe(1);

        resetSignalHandlerState();

        // A run that shuts down in two seconds must not sit here for six.
        // In production the timer is `unref`'d for the same reason; this is
        // the half of it that is observable in-process.
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe('robustness', () => {
    test('a logger that throws does not stop the exit', () => {
        logger.warn.mockImplementation(() => {
            throw new Error('transport gone');
        });
        install();

        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(130);
    });

    test('a terminal restore that throws does not stop the exit', () => {
        restoreTerminal.mockImplementation(() => {
            throw new Error('stdout is gone');
        });
        install();

        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(130);
    });

    test('a verdict that throws does not stop the exit', () => {
        emitRunVerdictOnce.mockImplementation(() => {
            throw new Error('renderer blew up');
        });
        beginInterruptibleRun();
        install();

        target.emit('SIGINT');
        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(130);
        endInterruptibleRun();
    });
});

describe('the terminal is not left worse than it was found', () => {
    test('the cursor is shown again on the way out', () => {
        install();

        target.emit('SIGINT');

        // The interactive wizard hides the cursor itself, and nothing in BSI
        // used to put it back when a signal ended the process - measured on
        // main. BSI owns that exit now.
        expect(stdout.write).toHaveBeenCalledWith(SHOW_CURSOR);
    });

    test('nothing is written when stdout is not a terminal', () => {
        stdout.isTTY = false;
        install();

        target.emit('SIGINT');

        // Piped output must not gain an escape sequence.
        expect(stdout.write).not.toHaveBeenCalled();
    });

    test('nothing is written to stdout in a JSON run, terminal or not (issue #1090)', async () => {
        // Stdout carries the report and nothing else; the cursor was never hidden.
        const { beginJsonRun, resetJsonRun } = await import('../run-report-json.js');
        const realWrite = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
        beginJsonRun({ command: 'qseow create-sheet-thumbnails', toolVersion: 't' });
        try {
            install();

            target.emit('SIGINT');

            expect(stdout.write).not.toHaveBeenCalledWith(SHOW_CURSOR);
        } finally {
            resetJsonRun();
            realWrite.mockRestore();
        }
    });

    test('a stream that has gone away does not stop the exit', () => {
        stdout.write.mockImplementation(() => {
            throw new Error('EPIPE');
        });
        install();

        target.emit('SIGINT');

        expect(exit).toHaveBeenCalledWith(130);
    });

    test('the cursor is restored on the second-signal path too', () => {
        beginInterruptibleRun();
        install();

        target.emit('SIGINT');
        stdout.write.mockClear();
        target.emit('SIGINT');

        expect(stdout.write).toHaveBeenCalledWith(SHOW_CURSOR);
        endInterruptibleRun();
    });
});

describe('the exit is flushed, never bare (issue #1107)', () => {
    test('every exit path goes through the drain helper', () => {
        install();

        target.emit('SIGINT');

        // A bare `process.exit()` discards stdout's buffer on a pipe, which is
        // where `docker logs` and CI collectors read from - measured at 333 of
        // 400 lines delivered, with the verdict block among the losses.
        expect(flushAndExit).toHaveBeenCalledWith(130, expect.objectContaining({ exit }));
    });

    test('SIGHUP exits 129 through the same route', () => {
        install();

        target.emit('SIGHUP');

        expect(flushAndExit).toHaveBeenCalledWith(129, expect.objectContaining({ exit }));
    });

    test('the second-signal escape is flushed too', () => {
        beginInterruptibleRun();
        install();

        target.emit('SIGINT');
        target.emit('SIGINT');

        expect(flushAndExit).toHaveBeenCalledTimes(1);
        endInterruptibleRun();
    });
});

describe('a stop that cannot unwind (issue #1275)', () => {
    // An uncaught broken pipe handed to the run can abort the callback the run was waiting on.
    // Nothing then resumes `runCommand`'s `finally`, the watchdog is unref'd, and without this
    // the process would exit 0 with no report once the event loop empties.
    afterEach(() => {
        endInterruptibleRun();
    });

    test('listens for the event loop emptying, once however often it is installed', () => {
        install();
        install();

        expect(target.listenerCount('beforeExit')).toBe(1);
    });

    test('exits with the stop code, the verdict and the report when the run never finished', async () => {
        const { beginJsonRun, resetJsonRun } = await import('../run-report-json.js');
        const written = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => written.push(text),
        });
        try {
            beginInterruptibleRun();
            install({ currentExitCode: () => undefined });
            requestStopFromClosedOutput();
            expect(exit).not.toHaveBeenCalled();

            target.emit('beforeExit', 0);

            expect(exit).toHaveBeenCalledWith(141);
            expect(loggedText()).toContain('its shutdown could not finish');
            expect(emitRunVerdictOnce).toHaveBeenCalled();
            expect(JSON.parse(written.join('').trim())).toMatchObject({
                type: 'run.done',
                outcome: 'interrupted',
                exitCode: 141,
                interrupted: { signal: null, source: 'output' },
            });
        } finally {
            resetJsonRun();
        }
    });

    test('acts once: the loop emptying again while the exit drains changes nothing', () => {
        beginInterruptibleRun();
        install({ currentExitCode: () => undefined });
        requestStopFromClosedOutput();

        target.emit('beforeExit', 0);
        target.emit('beforeExit', 0);

        expect(flushAndExit).toHaveBeenCalledTimes(1);
        expect(
            logger.warn.mock.calls.filter(([line]) => line.includes('could not finish'))
        ).toHaveLength(1);
    });

    test('the same for a signal: SIGTERM exits 143', () => {
        beginInterruptibleRun();
        install({ currentExitCode: () => undefined });
        target.emit('SIGTERM');

        target.emit('beforeExit', 0);

        expect(exit).toHaveBeenCalledWith(143);
    });

    test('a run that unwound has set the code already, and is left to exit by itself', () => {
        beginInterruptibleRun();
        install({ currentExitCode: () => 141 });
        requestStopFromClosedOutput();

        target.emit('beforeExit', 141);

        expect(exit).not.toHaveBeenCalled();
        expect(loggedText()).not.toContain('could not finish');
    });

    test('without a stop, the event loop emptying is an ordinary end', () => {
        install({ currentExitCode: () => undefined });

        target.emit('beforeExit', 0);

        expect(exit).not.toHaveBeenCalled();
    });
});
