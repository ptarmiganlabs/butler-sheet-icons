/**
 * Process-level fatal error handlers for Butler Sheet Icons.
 *
 * These are the safety net of last resort: the `uncaughtException` and
 * `unhandledRejection` listeners that catch anything escaping every try/catch
 * in the application, write a crash dump, and exit with a non-zero code.
 *
 * They live here rather than in `src/butler-sheet-icons.js` for two reasons:
 * importing the entry point runs the CLI as a side effect, so the handlers
 * could not be unit-tested where they were; and the two handlers are twins, so
 * keeping them in one place stops a fix being applied to one and not the other.
 *
 * ## Why the shape of this module matters
 *
 * Issue #946 reported a single process producing 479,178 crash dump files and
 * never exiting. Two properties of the old handlers combined to allow that:
 *
 *   1. They were re-entrant. Every fatal event started its own crash dump, so a
 *      failing run that produced a burst of rejections produced a burst of
 *      dumps. Measured before this module existed: 200 unhandled rejections in
 *      one process wrote 400 files.
 *   2. They ended with `writeCrashDump(...).finally(() => process.exit(1))`.
 *      `.finally()` does not handle a rejection — it passes it through, and the
 *      promise it returns then rejects with nobody listening, which Node reports
 *      as a fresh `unhandledRejection`. A failing crash dump could therefore
 *      re-trigger the handler that asked for it.
 *
 * Four independent guards now close that off, so that no single mistake can
 * bring the runaway back:
 *
 *   - A re-entry guard. The first fatal event owns the exit; later ones are
 *     dropped. This is what makes the loop structurally impossible.
 *   - A `.catch()` before the `.finally()`, so a rejected crash dump can never
 *     become a new fatal event.
 *   - A watchdog timer, so the process still exits if the crash dump write
 *     never settles (a hung network filesystem, say).
 *   - A per-process cap inside `writeCrashDump()` itself, which covers any
 *     future caller rather than just these two handlers.
 *
 * A second fatal error arriving while the first crash dump is still being
 * written is dropped rather than exiting immediately. Exiting there would
 * truncate the one dump the operator actually needs, leaving the zero-byte file
 * that #946 is about; the watchdog bounds how long the wait can be instead.
 *
 * ## Output going away is not a crash (issue #1019)
 *
 * `butler-sheet-icons browser list-available ... | head -12` used to leave a
 * crash dump behind. `head` closes the pipe once it has its lines, the next
 * write to stdout fails with `EPIPE`, and with nothing listening for it that
 * became an uncaught exception — a crash report for an operator doing something
 * completely ordinary. `less`, `grep -m1` and a quit pager do the same.
 *
 * So a broken output pipe is handled separately from a crash: no log line (the
 * stream it would go to is the one that just died), no crash dump, and an
 * immediate exit with {@link BROKEN_PIPE_EXIT_CODE}.
 *
 * It is caught in two places, because certainty differs between them — and they
 * match on *different sets of error codes* for that reason:
 *
 *   - An `error` listener on stdout and stderr. This is the path that fires in
 *     practice, and it is exact: the event names the stream, so there is no
 *     guessing about which pipe broke. It therefore matches the wider
 *     {@link STREAM_BROKEN_PIPE_CODES}, which covers the socket wording of the
 *     same event as well as the pipe wording.
 *   - The `uncaughtException` path, as a backstop for anything that writes to
 *     fd 1 or 2 without going through those stream objects. Attribution there
 *     is a judgement call — a raw socket write can raise `EPIPE` too — so the
 *     backstop is deliberately narrow: it matches only
 *     {@link BACKSTOP_BROKEN_PIPE_CODES}, `unhandledRejection` never takes it
 *     (all of BSI's network I/O is promise-based, and an `AxiosError` can carry
 *     `code: 'EPIPE'` across), and the exit code stays non-zero, so a
 *     misattributed socket failure still fails a scheduled task. What it would
 *     cost is the crash dump for that one rare case.
 *
 * Keeping the two sets apart is the point rather than an accident of history.
 * The wider one exists because stdout is not always a pipe — captured output is
 * a socket, which reports the reader leaving as `ENOTCONN` or `ECONNRESET`. The
 * narrow one stays narrow because `ECONNRESET` is also what a Qlik Sense server
 * dropping a connection looks like, and that must keep its crash dump.
 *
 * ## Inside a run, a closed output stops the run cleanly (issue #1275)
 *
 * Exiting at once is right for `browser list-available | head`: there is
 * nothing to unwind. Inside a run it skipped everything a stop is supposed to
 * do. The browser was not closed, an app whose owner `--change-app-owner` had
 * changed kept that owner, the Qlik Sense session was not ended, and under
 * `--outputformat json` no report was written - the one stop that left all of
 * that undone, while Ctrl-C, SIGTERM and a stdin `stop` all took the clean
 * path. A parent program that dies takes its end of the log pipe with it, so
 * this is an ordinary way for a run to end.
 *
 * So a broken pipe caught at a stream, while a run is in progress or in any
 * JSON run, is handed to that clean path ({@link stopRunForClosedOutput}):
 * the console log is silenced if it was the stream that closed, the run stops
 * the way the first Ctrl-C stops it, and it exits 141 at the end, after the
 * JSON report. The `uncaughtException` backstop hands its broken pipe to the
 * same path, but silences nothing: it is guessing which stream broke, and the
 * stream's own listener silences the right one at its next write. The exit
 * code stays non-zero either way, so a misattributed socket failure still
 * fails a scheduled task. That is also why, once the JSON report is out, only
 * a stream's own listener is let go quietly: the backstop's guess then exits
 * 141 at once rather than with the report's code, which may be 0, and there
 * is nothing left to cut short. Before that, once a stop is under way, a later
 * broken pipe from either path no longer cuts the shutdown short.
 */

import { logger as defaultLogger } from '../../globals.js';
import { writeCrashDump as defaultWriteCrashDump } from './crash-dump.js';
import { findConsoleTransport, restoreLiveTerminal } from './run-live.js';
import { flushAndExit as defaultFlushAndExit } from './flush-exit.js';
import {
    emitJsonRunReportOnce,
    isJsonRun,
    isJsonRunReportOut,
    noteJsonRunError,
    noteJsonStdoutClosed,
} from './run-report-json.js';
import { RUN_OUTCOMES } from './run-outcome.js';
import { CLOSED_OUTPUT_EXIT_CODE, hasInterruptibleWork, isInterrupted } from './interrupt.js';
import { requestStopFromClosedOutput } from './signal-handlers.js';

/**
 * The JSON run report's crash half (issue #1090): a run under `--outputformat json` still ends
 * with its report on stdout, saying how far it got and what stopped it. A no-op in every other
 * run; never throws.
 *
 * @param {Error} err - The error that caused the crash.
 *
 * @returns {boolean} True if this call wrote the report, so the exit must drain stdout first.
 */
const emitCrashJsonReport = (err) => {
    noteJsonRunError(err);
    // Named rather than inferred: a crash during a shutdown would otherwise read as
    // `interrupted`, which the docs tie to 130/143/129, beside the exit 1 this path really takes.
    return emitJsonRunReportOnce({ exitCode: 1, outcome: RUN_OUTCOMES.FAILED });
};

// ---------------------------------------------------------------------------
// Module-level constants and state
// ---------------------------------------------------------------------------

/**
 * Maximum time (ms) to wait for the crash dump write to settle before exiting
 * anyway. Twice `CRASH_DUMP_WRITE_TIMEOUT_MS` in `crash-dump.js`, so under
 * normal conditions the dump's own timeout always fires first and this is never
 * reached. It exists for the case where the dump promise never settles at all.
 */
export const FATAL_EXIT_WATCHDOG_MS = 10000;

/**
 * Exit code used when the output stream goes away: 128 + `SIGPIPE` (13), the
 * status a shell reports for any other tool killed by a closed pipe.
 *
 * Non-zero on purpose. Piping to `head` usually cuts a run short rather than
 * letting it finish, and BSI's exit code is documented as telling a scheduler
 * whether the run did its job — claiming success for output that was thrown
 * away would be the same lie the exit code work removed. It also bounds the
 * cost of the `uncaughtException` backstop misreading a socket failure as this:
 * the dump is lost, but the run is still reported as failed.
 *
 * Not used for stdout under `--outputformat json`: there the run finishes and
 * exits with its own code (issue #1257; see `onOutputStreamError` in
 * {@link installFatalHandlers}). Inside a run, it is the code the run exits
 * with after stopping cleanly (issue #1275), which is why it lives in
 * `interrupt.js` as `CLOSED_OUTPUT_EXIT_CODE`.
 */
export const BROKEN_PIPE_EXIT_CODE = CLOSED_OUTPUT_EXIT_CODE;

/**
 * Error codes that mean the reader went away, for an error that arrived on one
 * of the streams this module watches.
 *
 * `EPIPE` is a pipe closed by its reader, and `ERR_STREAM_DESTROYED` a later
 * write to the stream Node tore down in response. The other two are the same
 * event over a socket. Standard output is not always a pipe: when one program
 * runs another and captures its output, libuv hands the child a socket rather
 * than a `pipe(2)` on macOS, and a write once the far end has gone reports
 * `ENOTCONN` or `ECONNRESET` instead of `EPIPE`.
 *
 * `ENOTCONN` is not a theoretical addition. It is what made the end-to-end test
 * for #1019 fail about one run in sixty: which of the two a dead socket reports
 * depends on whether unread data was still buffered when the reader closed, so
 * a loaded machine - where the reader reacts late and more has piled up behind
 * it - brought back crash dumps for a closed pipe, the exact thing #1019
 * removed. Measured on macOS, writing to a `spawn`ed child's stdout: 290 runs
 * where the reader closed promptly were all `EPIPE`, while delaying the close by
 * a single event loop turn produced `ENOTCONN`.
 *
 * Deliberately still an allowlist rather than "any write error". A full disk
 * (`ENOSPC`) or a permission problem is a genuine failure that must keep its
 * crash dump.
 */
const STREAM_BROKEN_PIPE_CODES = new Set([
    'EPIPE',
    'ERR_STREAM_DESTROYED',
    'ENOTCONN',
    'ECONNRESET',
]);

/**
 * The narrower set the `uncaughtException` backstop matches on.
 *
 * Narrower because that path is guessing. An error reaching the stream listener
 * names the stream it came from, so "my output has gone" is a fact; the same
 * code reaching `uncaughtException` might have come from anywhere.
 *
 * `ECONNRESET` is the reason the two sets have to differ rather than one being
 * widened. Every Qlik Sense connection BSI opens can be reset by the far end,
 * and that is a real failure an operator needs the crash dump for. Accepting it
 * here would trade a rare missing dump for routinely discarding the dump that
 * matters most. `ENOTCONN` is left out for the same reason, being just as much
 * a socket error as a stdout error.
 */
const BACKSTOP_BROKEN_PIPE_CODES = new Set(['EPIPE', 'ERR_STREAM_DESTROYED']);

/** True once a fatal event is being handled. Later fatal events are dropped. */
let handlingFatal = false;

/** True once `exit` has been called, so it can never be called twice. */
let exited = false;

/** Handle for the watchdog timer, cleared when the process exits. */
let watchdogTimer = null;

/**
 * Every listener the current installation registered, so a re-install or a
 * reset removes exactly what it added — on `process` and on the output streams
 * alike.
 *
 * @type {Array<{emitter: import('node:events').EventEmitter, event: string, listener: Function}>}
 */
let installedListeners = [];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Coerces an unhandled rejection reason into an `Error`.
 *
 * Rejection reasons are arbitrary values, and `String(reason)` can itself throw
 * when the reason is an object with a hostile `toString`. Throwing here would
 * turn an unhandled rejection into an uncaught exception before the re-entry
 * guard is set, so the coercion is guarded.
 *
 * @param {Error|unknown} reason - The rejection reason.
 *
 * @returns {Error} The reason itself when it is already an `Error`, otherwise a
 *   new `Error` describing it.
 */
function toError(reason) {
    if (reason instanceof Error) return reason;
    try {
        return new Error(String(reason));
    } catch {
        return new Error('Unhandled promise rejection with an uncoercible reason');
    }
}

/**
 * Reports whether an error says the stream being written to has gone away.
 *
 * The set is a parameter rather than a constant read from the enclosing scope,
 * so that the two call sites have to name which one they mean. They differ - see
 * {@link STREAM_BROKEN_PIPE_CODES} and {@link BACKSTOP_BROKEN_PIPE_CODES} - and
 * the difference is easy to erase by accident when it lives out of sight.
 *
 * @param {Error|unknown} err - The error to classify.
 * @param {Set<string>} codes - The error codes that count as the reader going away.
 *
 * @returns {boolean} `true` for a broken-pipe error code.
 */
function isBrokenPipeError(err, codes) {
    return codes.has(err?.code);
}

/**
 * Writes the single `FATAL:` log line for a fatal event.
 *
 * Never throws: falls back to `console.error` if the logger is broken, and
 * gives up silently if that fails too. A failure to log must not stop the crash
 * dump from being written.
 *
 * @param {Error} err - The error that caused the crash.
 * @param {string} source - Where the crash originated (`uncaughtException` | `unhandledRejection`).
 * @param {object} logger - Logger with an `error` method.
 *
 * @returns {void}
 */
function logFatalLine(err, source, logger) {
    const label =
        source === 'uncaughtException' ? 'Uncaught exception' : 'Unhandled promise rejection';
    const message = `FATAL: ${label}: ${err?.message ?? err}`;

    try {
        logger.error(message);
    } catch {
        try {
            console.error(message);
        } catch {
            // Nothing left to log with. Carry on to the crash dump.
        }
    }
}

/**
 * Exits the process, at most once per process lifetime.
 *
 * Both the crash dump completing and the watchdog firing lead here, so this
 * collapses them into a single exit.
 *
 * @param {number} code - Exit code to pass to the injected exit function.
 * @param {Function} exit - The exit function (`process.exit` in production).
 *
 * @returns {void}
 */
function exitOnce(code, exit) {
    if (exited) return;
    exited = true;

    if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
    }

    exit(code);
}

/**
 * Arms the watchdog that force-exits if the crash dump write never settles.
 *
 * The timer is `unref`'d so it can never by itself keep an otherwise healthy
 * process alive.
 *
 * @param {object} deps - Resolved dependencies for this installation.
 *
 * @returns {void}
 */
function armWatchdog(deps) {
    try {
        watchdogTimer = setTimeout(() => exitOnce(1, deps.exit), deps.watchdogMs);
        if (typeof watchdogTimer.unref === 'function') watchdogTimer.unref();
    } catch {
        // If the timer cannot be created we still have the crash dump's own
        // timeout as a path to exit.
    }
}

/**
 * Silences the console log when the stream that closed is the one it writes to, so the rest of a
 * stopping run does not keep writing into a pipe nobody reads.
 *
 * Only that stream. In a text run whose stderr closed, the log still goes to stdout, where someone
 * may be reading the verdict. Winston's Console transport writes a level to stderr when its
 * `stderrLevels` names it - every level once `sendConsoleLogToStderr()` has run, none before.
 *
 * @param {import('node:stream').Writable} stream - The stream whose reader went away.
 * @param {object} [logger] - The logger whose console transport is silenced. The global logger.
 *
 * @returns {void}
 */
export const silenceConsoleLogOn = (stream, logger = defaultLogger) => {
    const transport = findConsoleTransport(logger);
    if (!transport) {
        return;
    }

    const logStream = transport.stderrLevels?.info === true ? process.stderr : process.stdout;
    if (stream === logStream) {
        transport.silent = true;
    }
};

/**
 * Hands a closed output to the run, when there is a run to stop cleanly (issue #1275).
 *
 * Outside a run there is nothing to unwind and, unless it is a JSON run, no report to write -
 * `browser list-available | head`, `doctor`, the wizard - so the caller exits 141 at once, as
 * issue #1019 set out. Otherwise the run is stopped through the signal path, which exits 141 when
 * it is done, and a run already stopping carries on as it was.
 *
 * A JSON run whose report is already out is left alone: it has said on stdout how it ended, and a
 * log closed after that must not make the process exit with a code the report does not state.
 * That holds only for a stream its own listener named. A broken pipe from the `uncaughtException`
 * backstop names none and may not be a log at all, so it is not taken, and the process exits 141
 * rather than with a report's 0.
 * In a text run the log is the output, so losing its reader still means 141 (issue #1019).
 *
 * Never throws: the caller's fallback is to exit, which must stay reachable.
 *
 * @param {import('node:stream').Writable|undefined} stream - The stream whose reader went away,
 *     or undefined when the `uncaughtException` backstop cannot tell which.
 * @param {object} [deps] - Overrides for tests.
 * @param {() => boolean} [deps.requestStop] - Stops the run; true when it is being stopped.
 *     Defaults to {@link requestStopFromClosedOutput}.
 * @param {(stream: import('node:stream').Writable) => void} [deps.silenceLogOn] - Silences the
 *     console log if it writes to `stream`. Defaults to {@link silenceConsoleLogOn}.
 *
 * @returns {boolean} True when the run took the close over and will exit by itself.
 */
export const stopRunForClosedOutput = (
    stream,
    { requestStop = requestStopFromClosedOutput, silenceLogOn = silenceConsoleLogOn } = {}
) => {
    try {
        if (isJsonRunReportOut()) {
            // Only a stream its own listener named. A broken pipe the backstop cannot place might
            // be a socket failure, and letting it go would exit with the report's code - 0 for a
            // run that did its job. So it exits 141, even though the report states another code.
            if (stream === undefined) {
                return false;
            }

            // Taken whatever the silencing does: exiting 141 here would contradict the report.
            try {
                silenceLogOn(stream);
            } catch {
                // Noise into a closed pipe at worst.
            }
            return true;
        }

        if (!isInterrupted() && !hasInterruptibleWork() && !isJsonRun()) {
            return false;
        }

        if (requestStop() !== true) {
            return false;
        }
    } catch {
        return false;
    }

    // After the stop, not before: stopping restores the terminal, and with it a console transport
    // the live run view had silenced. The one line the stop logs on the way may still reach the
    // closed stream; a write to a destroyed stream is dropped without a further error.
    try {
        silenceLogOn(stream);
    } catch {
        // The run is stopping either way. A log that stays on is only noise into a closed pipe.
    }

    return true;
};

/**
 * Ends the process at once because there is nowhere left to write: quietly,
 * and without a crash dump. Outside a run, where there is nothing to stop
 * cleanly; inside one, {@link stopRunForClosedOutput} takes the close instead.
 *
 * Nothing is logged. The stream a message would go to is the one that just
 * closed, so the line would either vanish or raise the same error again.
 *
 * Takes the re-entry guard for the same reason the fatal path does, and
 * respects it: a pipe breaking while a real crash dump is being written must
 * not exit early and truncate that dump. The watchdog already bounds the wait.
 *
 * @param {object} deps - Resolved dependencies for this installation.
 *
 * @returns {void}
 */
function handleBrokenOutputPipe(deps) {
    if (handlingFatal) return;
    handlingFatal = true;

    // Restore the terminal before exiting: stdout may still be a live TTY
    // when it was stderr's reader that went away, and this exit path must
    // not be the one that strands a hidden cursor. The hook never throws,
    // and a restore write to the dead stream itself is swallowed inside it -
    // so this stays consistent with the rule above: nothing is *logged*.
    try {
        deps.restoreTerminal();
    } catch {
        // Exiting is the one thing this handler must always do.
    }

    exitOnce(BROKEN_PIPE_EXIT_CODE, deps.exit);
}

/**
 * Handles one fatal event: log it, write the JSON run report if one was asked for, write a crash
 * dump, exit.
 *
 * The first fatal event to arrive wins; every later one returns immediately
 * without logging, writing, or exiting.
 *
 * @param {Error} err - The error that caused the crash.
 * @param {string} source - Where the crash originated (`uncaughtException` | `unhandledRejection`).
 * @param {object} deps - Resolved dependencies for this installation.
 *
 * @returns {void}
 */
function handleFatal(err, source, deps) {
    // A fatal error raised while already handling a fatal error is dropped.
    if (handlingFatal) return;

    // Output going away is an ordinary end to a piped run, not a crash. Only
    // from `uncaughtException`, and only as a backstop to the stream listeners
    // below — see the header for why a rejection never qualifies.
    if (source === 'uncaughtException' && isBrokenPipeError(err, BACKSTOP_BROKEN_PIPE_CODES)) {
        // No stream to name, so none is silenced (issue #1275).
        if (deps.takenByRun(undefined)) {
            return;
        }

        handleBrokenOutputPipe(deps);
        return;
    }

    handlingFatal = true;

    // The watchdog is armed before anything else runs on this path - the
    // #946 rule. The terminal restore below writes to the TTY and could
    // stall; armed first, the watchdog bounds any async stall it causes.
    // (A write that blocks the event loop synchronously - a flow-controlled
    // terminal - is beyond any in-process timer, but that exposure is the
    // same one every log line on this path already has.)
    armWatchdog(deps);

    // Before anything is logged: if the live run view (issue #1075) owns the
    // terminal, the console transport is silenced and the cursor hidden - the
    // FATAL line below would be invisible and the operator's prompt mangled.
    // A mangled terminal after a failed production run is the worst outcome
    // available here, so this is the crash half of the terminal-restore hook;
    // it never throws and is a no-op when no view is active.
    try {
        deps.restoreTerminal();
    } catch {
        // Restoring must never stop the crash dump from being written.
    }

    logFatalLine(err, source, deps.logger);

    // After the FATAL line, which goes to stderr like every log line in a JSON run, and before the
    // crash dump, whose wait the watchdog can cut short: the report is what a JSON caller reads.
    let wroteJsonReport = false;
    try {
        wroteJsonReport = deps.emitJsonReport(err) === true;
    } catch {
        // The crash dump and the exit come first.
    }

    // A report on a pipe can still be queued when the dump settles - pipes are asynchronous on
    // macOS and Windows - and a hard exit would cut the line off. Drained first, as the signal path
    // drains its verdict; `flushAndExit` bounds the wait itself.
    const exit = wroteJsonReport
        ? (code) => deps.flushAndExit(code, { exit: deps.exit })
        : deps.exit;

    try {
        // `Promise.resolve` so that a `writeCrashDump` which returns a
        // non-promise cannot throw here, and `.catch` so that a failed dump can
        // never become a new fatal event.
        Promise.resolve(deps.writeCrashDump(err, source))
            .catch(() => {})
            .finally(() => exitOnce(1, exit));
    } catch {
        // `writeCrashDump` threw synchronously. Exit anyway — that is the one
        // thing this handler must always do.
        exitOnce(1, exit);
    }
}

/**
 * Removes the listeners registered by a previous `installFatalHandlers()` call.
 *
 * @returns {void}
 */
function removeInstalledListeners() {
    for (const { emitter, event, listener } of installedListeners) {
        try {
            emitter.removeListener(event, listener);
        } catch {
            // Best effort: an emitter that cannot remove listeners is replaced
            // wholesale by the new installation anyway.
        }
    }
    installedListeners = [];
}

/**
 * Registers one listener and records it so it can be removed again.
 *
 * @param {import('node:events').EventEmitter} emitter - Emitter to listen on.
 * @param {string} event - Event name.
 * @param {Function} listener - The listener to register.
 *
 * @returns {void}
 */
function registerListener(emitter, event, listener) {
    emitter.on(event, listener);
    installedListeners.push({ emitter, event, listener });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Installs the `uncaughtException` and `unhandledRejection` safety net.
 *
 * Call this before any other work in the entry point, so the net is in place
 * before anything can fail. Calling it more than once is safe: the previous
 * listeners are removed first, so there is never more than one listener per
 * event.
 *
 * Every dependency is injectable so the handlers can be unit-tested without
 * killing the test process.
 *
 * @param {object} [options] - Dependency overrides. All are optional.
 * @param {object} [options.logger] - Logger with an `error` method. Defaults to the global logger.
 * @param {Function} [options.writeCrashDump] - Crash dump writer. Defaults to the real one.
 * @param {Function} [options.exit] - Exit function. Defaults to `process.exit`.
 * @param {import('node:events').EventEmitter} [options.target] - Emitter to listen on. Defaults to `process`.
 * @param {number} [options.watchdogMs] - Watchdog delay in ms. Defaults to {@link FATAL_EXIT_WATCHDOG_MS}.
 * @param {Array<import('node:stream').Writable>} [options.outputStreams] - Streams to watch for a
 *   broken pipe. Defaults to `process.stdout` and `process.stderr`.
 * @param {Function} [options.restoreTerminal] - Terminal restore hook, run before the fatal
 *   line is logged. Defaults to the live run view's {@link restoreLiveTerminal}.
 * @param {Function} [options.emitJsonReport] - Writes the JSON run report for the crash, under
 *   `--outputformat json` only, and returns whether it did. Defaults to the real one.
 * @param {Function} [options.flushAndExit] - Drain-then-exit helper, used instead of a hard exit
 *   once a JSON report was written. Defaults to the real {@link defaultFlushAndExit}.
 * @param {import('node:stream').Writable} [options.jsonStdout] - The stream a JSON run writes its
 *   lines to. Defaults to `process.stdout`.
 * @param {() => boolean} [options.onJsonStdoutClosed] - Told when `jsonStdout` reports a broken
 *   pipe; returns true when a JSON run takes it over and keeps going. Defaults to the real
 *   {@link noteJsonStdoutClosed}.
 * @param {(stream: import('node:stream').Writable|undefined) => boolean} [options.onClosedOutput] -
 *   Told when any other watched stream reports a broken pipe, or when the `uncaughtException`
 *   backstop catches one (with no stream); returns true when a run takes it over, stops cleanly,
 *   and exits by itself. Defaults to {@link stopRunForClosedOutput}.
 *
 * @returns {void}
 */
export function installFatalHandlers({
    logger = defaultLogger,
    writeCrashDump = defaultWriteCrashDump,
    restoreTerminal = restoreLiveTerminal,
    emitJsonReport = emitCrashJsonReport,
    flushAndExit = defaultFlushAndExit,
    jsonStdout = process.stdout,
    onJsonStdoutClosed = noteJsonStdoutClosed,
    onClosedOutput = stopRunForClosedOutput,
    /**
     * Default exit function: terminate the process with the given code.
     *
     * @param {number} code - Process exit code.
     *
     * @returns {void}
     */
    exit = (code) => process.exit(code),
    target = process,
    watchdogMs = FATAL_EXIT_WATCHDOG_MS,
    outputStreams = [process.stdout, process.stderr],
} = {}) {
    removeInstalledListeners();

    /**
     * Whether the run takes a closed output over, never throwing: the exit that follows a false
     * must stay reachable whatever an injected handler does.
     *
     * @param {import('node:stream').Writable|undefined} stream - The stream whose reader went
     *   away, or undefined when the `uncaughtException` backstop cannot tell which.
     *
     * @returns {boolean} True when the run will stop cleanly and exit by itself.
     */
    const takenByRun = (stream) => {
        try {
            return onClosedOutput(stream) === true;
        } catch {
            return false;
        }
    };

    const deps = {
        logger,
        writeCrashDump,
        exit,
        watchdogMs,
        restoreTerminal,
        emitJsonReport,
        flushAndExit,
        takenByRun,
    };

    /**
     * Listener for synchronous uncaught exceptions.
     *
     * @param {Error} err - The uncaught error.
     *
     * @returns {void}
     */
    const onUncaughtException = (err) => handleFatal(toError(err), 'uncaughtException', deps);

    /**
     * Listener for unhandled promise rejections.
     *
     * BSI runs short-lived batch commands, so an unhandled rejection is treated
     * exactly like an uncaught exception: there is no "recovery" mode worth
     * returning to, and silently continuing can leave half-completed work in
     * Qlik Sense.
     *
     * @param {Error|unknown} reason - The rejection reason (usually an `Error`).
     *
     * @returns {void}
     */
    const onUnhandledRejection = (reason) =>
        handleFatal(toError(reason), 'unhandledRejection', deps);

    /**
     * Listener for errors on stdout and stderr.
     *
     * Without it a broken pipe has no listener, and Node turns an unlistened
     * stream `error` into an uncaught exception — which is how `| head` came to
     * write a crash dump. Registering it also means these errors are attributed
     * with certainty rather than guessed at from an error code.
     *
     * Anything that is not a broken pipe is passed on to the fatal path, so a
     * genuine failure to write output still produces a dump and exit 1, exactly
     * as it did when it arrived as an uncaught exception.
     *
     * One broken pipe does not end the process: stdout's, under
     * `--outputformat json`. There stdout carries only the run's JSON lines
     * (issue #1257), so a reader that stops reading - `| head -n 1`, a monitor
     * that disconnects - is no reason to stop halfway through an app or to
     * skip signing out of Qlik Sense. The JSON run is told, stops writing to
     * stdout, and the run finishes with its own exit code. Each later write
     * reports the same broken pipe again, and is told again, harmlessly.
     *
     * Any other broken pipe - stderr, or stdout in a text run - is handed to the
     * run (issue #1275), which stops cleanly and exits 141 when it is done. Only
     * when there is no run to stop does the process exit 141 here, at once.
     * Not while a crash is being handled: that path owns the exit.
     *
     * Matches the wider {@link STREAM_BROKEN_PIPE_CODES}, because the event
     * names the stream: whatever this error says, it is about output that can no
     * longer be written, not about some socket elsewhere in the process.
     *
     * @param {Error} err - The stream error.
     * @param {import('node:stream').Writable} stream - The stream that reported it.
     *
     * @returns {void}
     */
    const onOutputStreamError = (err, stream) => {
        if (isBrokenPipeError(err, STREAM_BROKEN_PIPE_CODES)) {
            if (stream === jsonStdout && onJsonStdoutClosed() === true) {
                return;
            }

            if (!handlingFatal && deps.takenByRun(stream)) {
                return;
            }

            handleBrokenOutputPipe(deps);
            return;
        }

        handleFatal(toError(err), 'uncaughtException', deps);
    };

    registerListener(target, 'uncaughtException', onUncaughtException);
    registerListener(target, 'unhandledRejection', onUnhandledRejection);

    for (const stream of outputStreams) {
        try {
            registerListener(stream, 'error', (err) => onOutputStreamError(err, stream));
        } catch {
            // A stream that cannot take a listener — a stub in a test, a
            // stripped-down SEA environment — leaves the `uncaughtException`
            // backstop to cover it.
        }
    }
}

/**
 * Removes the installed listeners and clears the re-entry, exit, and watchdog
 * state.
 *
 * Exists for tests, which need a clean slate between cases. Production code
 * installs the handlers once and never resets them — by the time either guard
 * has been set, the process is on its way out.
 *
 * @returns {void}
 */
export function resetFatalHandlerState() {
    removeInstalledListeners();

    handlingFatal = false;
    exited = false;

    if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
    }
}
