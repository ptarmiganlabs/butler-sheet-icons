/**
 * Process-wide interrupt state for Butler Sheet Icons (issue #1107).
 *
 * A signal cannot be thrown into an in-flight promise. Ctrl-C arrives on a
 * synchronous listener while the run is parked on a Puppeteer round trip or a
 * `--pagewait` sleep somewhere twenty frames down, and there is no way to
 * inject a rejection into that await from the outside. So the shutdown works
 * the only way it can: the signal makes the things being awaited fail, and the
 * run unwinds through the error paths that already exist.
 *
 * This module is the shared state that makes that possible. It holds three
 * things and nothing else:
 *
 *   - **The flag.** Whether a signal has arrived, and which one. The two app
 *     loops read it at their boundaries to stop starting new work, and the
 *     report reads it to record an abandoned app as interrupted rather than
 *     failed. A stop requested on standard input (`--stop-on-stdin`, issue
 *     #1258) sets the same flag, with no signal: its source says which.
 *   - **An `AbortController`.** `sleep()` in `globals.js` binds to its signal,
 *     so a pending `--pagewait` rejects the moment the flag is set instead of
 *     running out its clock. Without this, shutdown waits for whatever the
 *     operator set `--pagewait` to - fine at the default 5s, past `docker
 *     stop`'s ten-second grace period at the values operators are told to use.
 *   - **A registry of teardown actions.** `launchBrowserForApp` registers a
 *     browser close here, so the signal handler can reach a browser that lives
 *     in a local variable inside a processor. This mirrors the active-view
 *     registry in `run-live.js`, which exists for the same reason: a deep site
 *     has to be reachable without threading a handle through every signature
 *     between here and there.
 *
 * ## Why this is a leaf module
 *
 * It imports nothing - not even the logger. `globals.js` has to import it, for
 * `sleep`, and the signal handler has to import `globals.js`, for the logger.
 * Putting the state and the handler in one module would close that loop. The
 * split keeps the dependency one-way: `interrupt.js` <- `globals.js`, and
 * `interrupt.js` + `globals.js` <- `signal-handlers.js`.
 *
 * Everything user-visible - installing the listeners, the log lines, the
 * watchdog, the exit - lives in `signal-handlers.js`.
 */

// ---------------------------------------------------------------------------
// Exit codes
// ---------------------------------------------------------------------------

/**
 * Exit code per signal: 128 + the signal number, the status a shell reports for
 * any process killed by that signal.
 *
 * `SIGHUP` gets 129 on the same rule (128 + 1): a dropped SSH session or a
 * closed terminal window ends the run, and a scheduler reading the code should
 * see that it was stopped rather than that it failed.
 *
 * This follows the signal convention rather than the graded run-outcome table
 * in issue #1090, and deliberately so: an interrupted run has no outcome to
 * grade. It did not succeed, it did not fail, it was stopped - and a scheduler
 * that sees 130 knows a human pressed Ctrl-C, which is the one thing the graded
 * codes cannot express. A closed output stream follows the same rule with 141
 * (128 + SIGPIPE): see {@link CLOSED_OUTPUT_EXIT_CODE}.
 *
 * Exit codes are a versioned public interface under issue #1101, so these two
 * numbers cannot change without a major release.
 */
export const INTERRUPT_EXIT_CODES = Object.freeze({
    SIGINT: 130,
    SIGTERM: 143,
    SIGHUP: 129,
});

/** Used when the signal name is not one of the two above. */
const DEFAULT_INTERRUPT_EXIT_CODE = 130;

/**
 * What stopped the run: a signal; a stop requested on standard input with `--stop-on-stdin`
 * (issue #1258), which exists for Windows, where a parent process cannot send a signal - Node's
 * `subprocess.kill()` there ends the process outright, whatever signal it names; or the program
 * reading the run's log closing it (issue #1275), which `fatal-handlers.js` hands over.
 */
export const INTERRUPT_SOURCES = Object.freeze({
    SIGNAL: 'signal',
    STDIN: 'stdin',
    OUTPUT: 'output',
});

/**
 * The exit code for a run stopped because its output was closed by the program reading it: 141,
 * 128 + `SIGPIPE` (13), the status a shell reports for any other tool killed by a closed pipe.
 *
 * Non-zero on purpose. A closed pipe usually cuts a run short, and the exit code tells a
 * scheduler whether the run did its job (issue #1019). The one number for both ways a closed
 * output ends a process: at once, outside a run, and after a clean stop, inside one (issue #1275).
 */
export const CLOSED_OUTPUT_EXIT_CODE = 141;

/**
 * The exit code for a stop requested on standard input: SIGTERM's 143, set here rather than
 * reached through the default, which is Ctrl-C's 130. A parent asking a run to stop is what
 * SIGTERM means - `docker stop`, a service shutting down - and a parent that sends SIGTERM on
 * Linux and `stop` on Windows then sees one code for one request.
 */
export const STDIN_STOP_EXIT_CODE = INTERRUPT_EXIT_CODES.SIGTERM;

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

/** The signal that interrupted the run, or null: not interrupted, or stopped on standard input. */
let interruptingSignal = null;

/** What interrupted the run, from {@link INTERRUPT_SOURCES}, or null while nothing has. */
let interruptingSource = null;

/**
 * Aborted when the first signal arrives. Recreated by `resetInterruptState()`
 * so each test starts with a controller that has not already fired.
 */
let controller = new AbortController();

/**
 * Teardown actions to run on the way out, newest first when they fire.
 *
 * A `Set` rather than an array so an action removed by its own unregister thunk
 * cannot be removed twice, and so registration order is preserved for the rare
 * case where two browsers are open at once.
 *
 * @type {Set<Function>}
 */
const actions = new Set();

/**
 * Depth of open interruptible runs. A counter rather than a boolean because
 * nesting is cheap to allow and impossible to reason about once it happens by
 * accident.
 */
let openRuns = 0;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * Records that a signal arrived, or that a stop was requested on standard
 * input, and aborts everything bound to the shared controller.
 *
 * Idempotent: the first signal owns the shutdown, and a second one must not
 * re-abort or overwrite which signal is being reported. `signal-handlers.js`
 * checks {@link isInterrupted} before calling this and takes the force-exit
 * path instead, so the guard here is a backstop rather than the mechanism.
 *
 * @param {string|null} signal - The signal name, e.g. `'SIGINT'`; null for a stop on standard
 *     input, which is no signal.
 * @param {string} [source] - What stopped the run, from {@link INTERRUPT_SOURCES}. A signal by
 *     default.
 *
 * @returns {boolean} `true` if this call was the one that set the flag.
 */
export const markInterrupted = (signal, source = INTERRUPT_SOURCES.SIGNAL) => {
    if (interruptingSource !== null) {
        return false;
    }

    interruptingSignal = signal ?? null;
    interruptingSource = source;

    try {
        controller.abort();
    } catch {
        // An AbortController that cannot abort leaves the flag set, which is
        // what the loop boundaries read. Sleeps run out their clock; the
        // watchdog still bounds the shutdown.
    }

    return true;
};

/**
 * Whether a signal has arrived, or a stop was requested on standard input. Read at every loop
 * boundary and by the report.
 *
 * @returns {boolean} `true` once the run has been interrupted.
 */
export const isInterrupted = () => interruptingSource !== null;

/**
 * The signal that interrupted the run.
 *
 * @returns {string|null} The signal name, or null if the run was not interrupted, or was stopped
 *     on standard input.
 */
export const interruptSignal = () => interruptingSignal;

/**
 * What interrupted the run.
 *
 * @returns {string|null} A word from {@link INTERRUPT_SOURCES}, or null if the run was not
 *     interrupted.
 */
export const interruptSource = () => interruptingSource;

/**
 * The exit code for what interrupted the run.
 *
 * @returns {number} 130 for SIGINT, 143 for SIGTERM, 129 for SIGHUP, 143 for a stop on standard
 *     input, 141 for a closed output, 130 for anything else.
 */
export const interruptExitCode = () => {
    if (interruptingSource === INTERRUPT_SOURCES.STDIN) {
        return STDIN_STOP_EXIT_CODE;
    }

    if (interruptingSource === INTERRUPT_SOURCES.OUTPUT) {
        return CLOSED_OUTPUT_EXIT_CODE;
    }

    return INTERRUPT_EXIT_CODES[interruptingSignal] ?? DEFAULT_INTERRUPT_EXIT_CODE;
};

/**
 * The `AbortSignal` that fires when the run is interrupted.
 *
 * Read fresh on every call rather than exported as a value: `resetInterruptState()`
 * replaces the controller, and a module that captured the signal at import time
 * would hold the previous test's aborted one forever.
 *
 * @returns {AbortSignal} The shared abort signal.
 */
export const interruptAbortSignal = () => controller.signal;

// ---------------------------------------------------------------------------
// Teardown actions
// ---------------------------------------------------------------------------

/**
 * Runs one teardown action, swallowing everything it does wrong.
 *
 * @param {Function} action - The action to run.
 *
 * @returns {void}
 */
const runOneAction = (action) => {
    try {
        // Not awaited, and a rejection is swallowed here rather than left to
        // the `unhandledRejection` handler - which would write a crash dump for
        // a browser that failed to close during a shutdown the operator asked
        // for.
        Promise.resolve(action()).catch(() => {});
    } catch {
        // A synchronous throw from a teardown action must not stop the
        // remaining ones from running.
    }
};

/**
 * Registers a teardown action to run when a signal arrives.
 *
 * The action is what actually unblocks the run - closing the browser makes
 * every in-flight Puppeteer await reject, which is the fastest route out and
 * the one that reuses `closeBrowserQuietly`. It may return a promise; the
 * signal handler does not await it, because the handler is synchronous and the
 * unwinding it triggers is the thing that has to happen next.
 *
 * Registering after the interrupt has already been recorded runs the action
 * immediately: a browser launched during shutdown would otherwise be stranded
 * with nothing left to close it.
 *
 * @param {Function} action - Teardown to run on interrupt. Must not throw.
 *
 * @returns {() => void} Unregisters the action. Safe to call more than once.
 */
export const registerInterruptAction = (action) => {
    if (isInterrupted()) {
        runOneAction(action);
        return () => {};
    }

    actions.add(action);

    return () => {
        actions.delete(action);
    };
};

/**
 * Runs every registered teardown action and clears the registry.
 *
 * @returns {number} How many actions were run.
 */
export const runInterruptActions = () => {
    const pending = [...actions];
    actions.clear();

    for (const action of pending) {
        runOneAction(action);
    }

    return pending.length;
};

// ---------------------------------------------------------------------------
// Interruptible run regions
// ---------------------------------------------------------------------------

/**
 * Opens an interruptible region: a stretch of work that can shut down
 * gracefully and has a report to render on the way out.
 *
 * Only `runOverAppsWithReport` opens one, which is the point. A signal arriving
 * anywhere else - the interactive wizard, `browser install`, `doctor` - has
 * nothing to unwind and no report to wait for, so the handler exits at once
 * instead of leaving the operator staring at a terminal that ignored their
 * Ctrl-C until a watchdog fired.
 *
 * @returns {void}
 */
export const beginInterruptibleRun = () => {
    openRuns += 1;
};

/**
 * Closes an interruptible region. Belongs in a `finally`.
 *
 * @returns {void}
 */
export const endInterruptibleRun = () => {
    openRuns = Math.max(0, openRuns - 1);
};

/**
 * Whether any interruptible region is open.
 *
 * @returns {boolean} `true` when a graceful shutdown is worth waiting for.
 */
export const hasInterruptibleWork = () => openRuns > 0;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/**
 * Clears every piece of state in this module.
 *
 * Exists for tests, which need a clean slate between cases. Production code
 * never resets: by the time the flag is set, the process is on its way out.
 *
 * @returns {void}
 */
export const resetInterruptState = () => {
    interruptingSignal = null;
    interruptingSource = null;
    controller = new AbortController();
    actions.clear();
    openRuns = 0;
};
