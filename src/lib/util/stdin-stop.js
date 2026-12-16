/**
 * A stop a parent process can send on every platform: the line `stop` on the run's standard input
 * (`--stop-on-stdin`, issue #1258).
 *
 * #1107 made a run shut down cleanly on `SIGINT` and `SIGTERM`. On Windows a program that starts
 * Butler Sheet Icons cannot send either: Node's `subprocess.kill()` there ends the child outright,
 * whatever signal it names, and a run started by a service or Task Scheduler has no console for a
 * Ctrl-C. So the parent writes `stop` instead, and the run takes the same path as the first
 * signal: it stops starting work, closes the browser, signs out, and reports what was done.
 *
 * ## What counts as a stop
 *
 * - **A line `stop`,** ignoring case and the whitespace around it, so a Windows `stop\r\n` and a
 *   line with a byte-order mark in front both count. Other lines are ignored, with one warning per
 *   run.
 * - **Standard input closing before any stop.** That is how a run notices that the program that
 *   started it has gone: its end of the pipe closes with it.
 * - **A second `stop`** exits at once, as a second Ctrl-C does.
 *
 * Standard input closing *after* a stop changes nothing - after a `stop`, or after a signal. A
 * parent that writes `stop` and then closes the pipe - which is what Python's `communicate()`
 * does, or `echo stop |` - asked for one graceful stop, not for an immediate exit. And a Ctrl-C at
 * a terminal reaches the parent and Butler Sheet Icons alike: when the parent dies of it first,
 * its end of the pipe closes while the run is still shutting down from the same Ctrl-C.
 *
 * A line longer than {@link MAX_PENDING_CHARS} is never a stop, however the pipe splits it.
 *
 * ## Released when the run ends
 *
 * Reading standard input keeps Node's event loop alive until the other end closes it, and a run
 * ends by letting the process exit by itself. A run that finished while its parent still held the
 * pipe open would never exit; and when the parent closed it, the close would count as a stop, and
 * a run that had done its job would exit 143. So `runCommand` calls {@link releaseStdinStop} in
 * its `finally`, on every way out of a run: the listeners come off and standard input is closed,
 * and a `stop` written after that reaches nobody.
 *
 * ## Why only when asked
 *
 * Standard input is not read at all unless the option is on, so a run at a terminal and every
 * existing scheduled run behave as before. A terminal is refused outright: there Ctrl-C already
 * works, and text typed at it would echo into the live view. So is the wizard, which reads its
 * answers from standard input.
 *
 * ## Why the signal handler connects itself here
 *
 * A stop goes through `signal-handlers.js`, but this module does not import it: `runCommand`
 * imports this one, for the release, and the wizard imports `runCommand`. Importing the signal
 * handler from here would pull the run report and the live view into both. So the dependency runs
 * the other way, as `interrupt.js`'s does: `installSignalHandlers()` hands this module the function
 * a stop goes through ({@link setStdinStopTarget}), and this module imports only the logger.
 */

import { logger as defaultLogger } from '../../globals.js';
import { isInterrupted } from './interrupt.js';

/** The line that stops a run. */
export const STOP_LINE = 'stop';

/**
 * The most text kept while waiting for a line break. A parent that writes without line breaks
 * must not grow the buffer without bound; anything this long is not `stop` anyway.
 */
export const MAX_PENDING_CHARS = 256;

/**
 * Where a stop goes: set by `installSignalHandlers()`, null until then.
 *
 * @type {(() => unknown)|null}
 */
let stopTarget = null;

/**
 * Connect a stop on standard input to the signal handler. Called by `installSignalHandlers()`,
 * and with null by its reset.
 *
 * @param {(() => unknown)|null} target - What a stop calls.
 *
 * @returns {void}
 */
export const setStdinStopTarget = (target) => {
    stopTarget = typeof target === 'function' ? target : null;
};

/**
 * The default for a stop: whatever the signal handler connected, read when the stop arrives.
 *
 * @returns {unknown} What the target returned, or undefined with none connected.
 */
const stopThroughTarget = () => stopTarget?.();

/**
 * The reader in use, or null.
 *
 * @type {{stream: import('node:stream').Readable, onData: Function, onEnd: Function,
 *     onError: Function}|null}
 */
let reader = null;

/**
 * Logs a warning, never throwing.
 *
 * @param {object} logger - Logger with a `warn` method.
 * @param {string} message - The line.
 *
 * @returns {void}
 */
const warnQuietly = (logger, message) => {
    try {
        logger.warn(message);
    } catch {
        // A run must not stop because a warning could not be written.
    }
};

/**
 * Whether the run is already being stopped, never throwing.
 *
 * @param {() => boolean} isStopped - The check.
 *
 * @returns {boolean} The check's answer, or false if it throws: a close is then a stop.
 */
const safeIsStopped = (isStopped) => {
    try {
        return isStopped() === true;
    } catch {
        return false;
    }
};

/**
 * A listener that does nothing: kept on the stream for its `error` event once the reader is
 * released, so a late error is not an uncaught one.
 *
 * @returns {void}
 */
const ignore = () => {};

/**
 * Start reading standard input for `stop`.
 *
 * @param {object} [options] - Options.
 * @param {import('node:stream').Readable} [options.stream] - Where to read. Standard input by
 *     default; injectable for tests.
 * @param {() => unknown} [options.onStop] - Called for each stop. The signal handler's by
 *     default (see {@link setStdinStopTarget}), which stops the run the first time and exits the
 *     second.
 * @param {object} [options.logger] - Where the warning about other lines goes.
 * @param {() => boolean} [options.isStopped] - Whether the run is already being stopped, by a
 *     signal or an earlier `stop`. A close then changes nothing. `isInterrupted` by default.
 *
 * @returns {boolean} False if a reader is already running.
 */
export const startStdinStop = ({
    stream = process.stdin,
    onStop = stopThroughTarget,
    logger = defaultLogger,
    isStopped = isInterrupted,
} = {}) => {
    if (reader !== null) {
        return false;
    }

    let pending = '';
    // True after an over-long line was dropped, until its line break: the rest of that line is
    // part of it, not a line of its own.
    let skippingLine = false;
    let stopRequested = false;
    let ended = false;
    let warnedIgnored = false;

    const ignoreLine = () => {
        if (!warnedIgnored) {
            warnedIgnored = true;
            warnQuietly(
                logger,
                `Ignored a line on standard input that is not "${STOP_LINE}". --stop-on-stdin stops the run on the line "${STOP_LINE}" only, and ignores other lines without another warning.`
            );
        }
    };

    const takeLine = (line) => {
        // The same cap as for a line still arriving, so whether a long line counts does not
        // depend on how the pipe happened to split it.
        if (line.length > MAX_PENDING_CHARS) {
            ignoreLine();
            return;
        }

        // `trim()` also removes a byte-order mark and a Windows line's `\r`.
        const word = line.trim().toLowerCase();
        if (word === '') {
            return;
        }

        if (word !== STOP_LINE) {
            ignoreLine();
            return;
        }

        stopRequested = true;
        onStop();
    };

    const onData = (chunk) => {
        pending += String(chunk);

        let lineBreak = pending.indexOf('\n');
        while (lineBreak !== -1) {
            const line = pending.slice(0, lineBreak);
            pending = pending.slice(lineBreak + 1);
            if (skippingLine) {
                skippingLine = false;
            } else {
                takeLine(line);
            }
            lineBreak = pending.indexOf('\n');
        }

        if (pending.length > MAX_PENDING_CHARS) {
            pending = '';
            if (!skippingLine) {
                skippingLine = true;
                ignoreLine();
            }
        }
    };

    // The pipe closed, or broke: the parent is gone, or done writing. A last line without a line
    // break still counts, and a close before any stop is itself a stop.
    const onEnd = () => {
        if (ended) {
            return;
        }
        ended = true;

        const last = pending;
        pending = '';
        if (last !== '' && !skippingLine) {
            takeLine(last);
        }

        // Not when the run is already being stopped, by a signal or by a `stop`: one request, one
        // graceful stop. Only an explicit second `stop` line exits at once.
        if (!stopRequested && !safeIsStopped(isStopped)) {
            stopRequested = true;
            onStop();
        }
    };

    try {
        stream.setEncoding?.('utf8');
    } catch {
        // Text arrives as bytes instead; `String()` in onData still reads a plain `stop`.
    }

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onEnd);
    reader = { stream, onData, onEnd, onError: onEnd };

    return true;
};

/**
 * Stop reading standard input and close it, so it no longer holds the process open. Called by
 * `runCommand` on every way out of a run; a no-op when no reader was started.
 *
 * @returns {boolean} True if a reader was released.
 */
export const releaseStdinStop = () => {
    if (reader === null) {
        return false;
    }

    const { stream, onData, onEnd, onError } = reader;
    reader = null;

    try {
        stream.removeListener('data', onData);
        stream.removeListener('end', onEnd);
        stream.removeListener('error', onError);
        stream.on('error', ignore);
        stream.destroy?.();
    } catch {
        // A stream that cannot be closed is left to the process exit.
    }

    return true;
};

/**
 * Whether a reader is running.
 *
 * @returns {boolean} True between {@link startStdinStop} and {@link releaseStdinStop}.
 */
export const isStdinStopActive = () => reader !== null;

/**
 * Apply `--stop-on-stdin` for a run command, from its action handler, before the run starts.
 *
 * Refuses the command line - exit 1, through Commander's own error path, like any other refused
 * command line - when standard input is a terminal, or with `-i`. Named by where the value came
 * from: set in the environment (or a `.env` file), it is a variable the operator never typed.
 *
 * @param {object} options - The command's parsed options.
 * @param {import('commander').Command} command - The command, for its error path and the
 *     option's source.
 * @param {object} [deps] - Injectable for tests.
 * @param {import('node:stream').Readable & {isTTY?: boolean}} [deps.stream] - Standard input.
 * @param {Function} [deps.start] - Starts the reader.
 *
 * @returns {boolean} True if the reader was started.
 */
export const applyStopOnStdin = (options, command, { stream, start = startStdinStop } = {}) => {
    if (options?.stopOnStdin !== true) {
        return false;
    }

    // Read only now, past the check: `process.stdin` is a getter that creates the stream, and a
    // run without the option must not touch standard input at all.
    const input = stream ?? process.stdin;

    const envName = command?.options?.find((option) => option.long === '--stop-on-stdin')?.envVar;
    const named =
        command?.getOptionValueSource?.('stopOnStdin') === 'env' && envName
            ? `environment variable ${envName}`
            : "option '--stop-on-stdin'";

    if (options.interactive === true) {
        command.error(
            `error: ${named} cannot be used with option '-i, --interactive'. The wizard reads its answers from standard input, where the stop line would go.`
        );
    }

    if (input?.isTTY) {
        command.error(
            `error: ${named} needs standard input to be a pipe from the program that starts this run, not a terminal. At a terminal, press Ctrl-C to stop a run.`
        );
    }

    start({ stream: input });
    return true;
};
