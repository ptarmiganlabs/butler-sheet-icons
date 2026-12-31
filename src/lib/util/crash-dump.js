/**
 * Crash dump module for Butler Sheet Icons.
 *
 * Writes a crash dump file (JSON and/or plain text) when BSI encounters an
 * unrecoverable error such as an uncaught exception, unhandled promise
 * rejection, or an explicit fatal error logged via `logFatal()`.
 *
 * Key design goals:
 * - Sensitive config data (passwords, API keys, tokens, certificates) is never written
 * - Best-effort redaction of common sensitive patterns in error messages/stacks
 * - Times out after CRASH_DUMP_WRITE_TIMEOUT_MS so it can never block process exit
 * - File write failures are silently swallowed so they cannot prevent process.exit()
 * - SEA-compatible: works correctly in packaged Single Executable Applications
 * - Machine-readable (JSON) and human-readable (TXT) output
 *
 * NOTE: Error messages and stack traces are included for debugging purposes.
 * While best-effort redaction is applied, error content may still contain
 * sensitive data depending on what the upstream error captured. Treat crash
 * dump files as potentially sensitive.
 *
 * Configuration is via environment variables (BSI is flag-driven rather than
 * config-file driven, unlike Butler SOS):
 * - `BSI_CRASH_DUMP_ENABLE`            (default: `1`) — set to `0` to disable
 * - `BSI_CRASH_DUMP_DIR`               (default: `crash_dumps`) — output dir
 * - `BSI_CRASH_DUMP_CREATE_JSON`       (default: `1`) — emit JSON file
 * - `BSI_CRASH_DUMP_CREATE_TEXT`       (default: `1`) — emit plain text file
 * - `BSI_CRASH_DUMP_MAX_PER_PROCESS`   (default: `10`) — `0` for no limit
 */

import fs from 'node:fs';
import path from 'node:path';

import { appVersion, isSea, logger } from '../../globals.js';
import { redactSensitivePatterns } from './redact-secrets.js';

// ---------------------------------------------------------------------------
// Module-level constants and state
// ---------------------------------------------------------------------------

/**
 * Maximum time (ms) to wait for crash dump files to be written.
 * If writes take longer than this, writeCrashDump() resolves anyway so that
 * the calling code can proceed to process.exit() without being blocked.
 */
const CRASH_DUMP_WRITE_TIMEOUT_MS = 5000;

/**
 * Default cap on how many crash dumps a single process may write.
 *
 * A backstop against a runaway caller, not a feature: issue #946 saw one process
 * write 479,178 dump files because nothing counted them. The fatal handlers in
 * `fatal-handlers.js` already guarantee one dump per run, so reaching this limit
 * means some other caller is looping, and refusing to write is the right answer.
 * Ten leaves ample room for deliberate `manual` dumps while still being a cap.
 */
const DEFAULT_MAX_DUMPS_PER_PROCESS = 10;

/**
 * Per-process counter to ensure filename uniqueness when multiple crashes occur
 * within the same millisecond (e.g. multiple fatal handlers firing simultaneously).
 *
 * Strictly monotonic for the life of the process, and deliberately separate from
 * the cap below: filenames are only unique if this never goes backwards, whereas
 * the cap accounting has to be resettable for tests.
 */
let crashDumpCounter = 0;

/** How many dumps have been written against the current cap allowance. */
let dumpsAgainstLimit = 0;

/** True once the "limit reached" message has been logged, so it is logged once. */
let limitReachedLogged = false;

/**
 * List of environment variable names that trigger crash-dump functionality.
 * All values are string-coerced to booleans/strings via the helpers below.
 */
const ENV_ENABLE = 'BSI_CRASH_DUMP_ENABLE';
const ENV_DIR = 'BSI_CRASH_DUMP_DIR';
const ENV_CREATE_JSON = 'BSI_CRASH_DUMP_CREATE_JSON';
const ENV_CREATE_TEXT = 'BSI_CRASH_DUMP_CREATE_TEXT';
const ENV_MAX_PER_PROCESS = 'BSI_CRASH_DUMP_MAX_PER_PROCESS';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse an env-var string as a boolean. `1`/`true`/`yes` → `true`, anything
 * else (including unset) → `false`. Case-insensitive.
 *
 * @param {string|undefined} value - Raw env-var value.
 * @returns {boolean} `true` only for the affirmative values listed above.
 */
function envBool(value) {
    if (typeof value !== 'string') return false;
    const v = value.trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
}

/**
 * Parse the per-process dump limit from its env var.
 *
 * Anything that is not a non-negative integer falls back to the default, on the
 * principle that a typo in an env var should not silently remove the backstop.
 *
 * @param {string|undefined} value - Raw env-var value.
 *
 * @returns {number} The limit, where `0` means no limit.
 */
function parseMaxDumps(value) {
    if (typeof value !== 'string' || value.trim() === '') return DEFAULT_MAX_DUMPS_PER_PROCESS;

    const parsed = Number(value.trim());
    if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_MAX_DUMPS_PER_PROCESS;

    return parsed;
}

/**
 * Reads a value that `globals.js` sets while it loads.
 *
 * Until `globals.js` has got that far, reading one of its exports throws. A crash that early must
 * still leave a dump, so the value is then simply missing from it.
 *
 * @template T
 *
 * @param {() => T} read - Returns the value.
 *
 * @returns {T|undefined} The value, or `undefined` when it has not been set yet.
 */
function readIfLoaded(read) {
    try {
        return read();
    } catch {
        return undefined;
    }
}

/**
 * Returns a timestamp string suitable for use in crash dump filenames.
 * Format: YYYYMMDD_HHMMSS_mmm (local time).
 *
 * @returns {string} Timestamp string in YYYYMMDD_HHMMSS_mmm format.
 */
function buildTimestampForFilename() {
    const now = new Date();
    const YYYY = String(now.getFullYear()).padStart(4, '0');
    const MM = String(now.getMonth() + 1).padStart(2, '0');
    const DD = String(now.getDate()).padStart(2, '0');
    const HH = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const SS = String(now.getSeconds()).padStart(2, '0');
    const ms = String(now.getMilliseconds()).padStart(3, '0');
    return `${YYYY}${MM}${DD}_${HH}${mm}${SS}_${ms}`;
}

/**
 * Sanitizes a stack trace by removing absolute path prefixes.
 * Handles both POSIX and Windows path separators. Frames containing `src/`
 * keep only the relative portion; other standalone absolute path tokens are
 * replaced with `[path]`.
 *
 * @param {string|undefined} stack - The raw stack trace string.
 * @returns {string} Sanitized stack trace.
 */
function sanitizeStackTrace(stack) {
    if (!stack) return '';

    // 1. Strip absolute prefixes from frames that include `src/` (handles both POSIX and Windows).
    //    This takes each stretch of text without a space or `(` once. Looking for `src/` from every
    //    position took seconds on a long one, such as an image in the error (issue #1270).
    let result = stack.replace(/[^\s(]+/g, (part) => part.replace(/^.*[/\\]src[/\\]/, 'src/'));

    // 2. Redact remaining standalone absolute POSIX paths (start with `/`).
    //    Use lookbehind to match only paths that follow whitespace or `(` so we
    //    do not accidentally match within already-reduced `src/...` paths.
    result = result.replace(/(?<=[\s(])\/[^\s\n()]+/g, '[path]');

    // 3. Redact remaining absolute Windows paths (e.g. `C:\...`).
    result = result.replace(/[A-Za-z]:\\[^\s\n()]+/g, '[path]');

    return result;
}

/**
 * Resolves the directory to write crash dump files into.
 * Falls back to `./crash_dumps` when the configured directory is empty.
 *
 * @param {string} configuredDir - The directory path from env/config (may be relative or absolute).
 * @returns {string} Absolute path to the crash dump directory.
 */
function resolveCrashDir(configuredDir) {
    if (!configuredDir || configuredDir.trim() === '') {
        return path.resolve(process.cwd(), 'crash_dumps');
    }
    return path.isAbsolute(configuredDir)
        ? configuredDir
        : path.resolve(process.cwd(), configuredDir);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Writes crash dump files (JSON and/or plain text) for a fatal error.
 *
 * The function times out after {@link CRASH_DUMP_WRITE_TIMEOUT_MS} milliseconds
 * so it can never block process exit indefinitely on slow or hung storage. It
 * also swallows all its own errors so I/O failures can never prevent
 * process.exit().
 *
 * Sensitive config data is excluded entirely. Error messages and stack traces
 * are included for debugging, with best-effort redaction of common secret
 * patterns (URLs with credentials, bearer tokens, key=value secrets). Redaction
 * cannot guarantee removal of all sensitive data from error content; treat
 * crash dump files as potentially sensitive.
 *
 * @param {Error|unknown} error - The error object (or any value) that caused the crash.
 * @param {string} [source] - Where the crash originated
 *   (`uncaughtException` | `unhandledRejection` | `logFatal` | `manual`).
 *
 * @returns {Promise<void>} Resolves when writing is complete or the timeout fires.
 */
export async function writeCrashDump(error, source) {
    try {
        // ----------------------------------------------------------------
        // Read crash-dump env-var configuration. All four have sane defaults
        // so the function still works when called very early in startup.
        // ----------------------------------------------------------------
        const enable =
            process.env[ENV_ENABLE] === undefined ? true : envBool(process.env[ENV_ENABLE]);
        const crashDir = process.env[ENV_DIR] || 'crash_dumps';
        const createJson =
            process.env[ENV_CREATE_JSON] === undefined
                ? true
                : envBool(process.env[ENV_CREATE_JSON]);
        const createText =
            process.env[ENV_CREATE_TEXT] === undefined
                ? true
                : envBool(process.env[ENV_CREATE_TEXT]);

        if (!enable) return;
        if (!createJson && !createText) return;

        // Backstop against a caller that loops. Checked before anything is
        // built or written, so a runaway costs nothing but a function call.
        const maxDumps = parseMaxDumps(process.env[ENV_MAX_PER_PROCESS]);
        if (maxDumps > 0 && dumpsAgainstLimit >= maxDumps) {
            if (!limitReachedLogged) {
                limitReachedLogged = true;
                const message = `CRASH DUMP: Limit of ${maxDumps} dumps per process reached, no further dumps will be written. Set ${ENV_MAX_PER_PROCESS} to raise or remove the limit.`;
                try {
                    if (logger) {
                        logger.error(message);
                    } else {
                        console.error(message);
                    }
                } catch {
                    console.error(message);
                }
            }
            return;
        }
        dumpsAgainstLimit += 1;

        // ----------------------------------------------------------------
        // Build the crash dump payload
        // ----------------------------------------------------------------
        const timestamp = new Date().toISOString();
        const appName = 'butler-sheet-icons';
        const nodeVersion = process.version.replace(/^v/, '');
        const platform = `${process.platform}/${process.arch}`;
        // The version `--version` prints (issue #1278).
        const version = readIfLoaded(() => appVersion) ?? 'unknown';
        const packaged = readIfLoaded(() => isSea) ?? null;

        const errorType = error?.constructor?.name ?? 'Error';
        const errorMessage = redactSensitivePatterns(error?.message ?? String(error));
        const errorStack = redactSensitivePatterns(sanitizeStackTrace(error?.stack));

        const crashData = {
            version: '1.0',
            timestamp,
            app: {
                name: appName,
                version,
            },
            runtime: {
                nodeVersion,
                platform,
                isSea: packaged,
            },
            error: {
                type: errorType,
                message: errorMessage,
                stack: errorStack,
            },
            context: {
                exitCode: 1,
                source: source ?? 'unknown',
            },
        };

        // ----------------------------------------------------------------
        // Determine output paths
        // ----------------------------------------------------------------
        const resolvedDir = resolveCrashDir(crashDir);
        const ts = buildTimestampForFilename();
        // Include PID and an incrementing counter to guarantee uniqueness even
        // when two fatal handlers fire within the same millisecond.
        const uniqueSuffix = `${process.pid}_${++crashDumpCounter}`;
        const jsonFilePath = path.join(resolvedDir, `crash_dump_${ts}_${uniqueSuffix}.json`);
        const txtFilePath = path.join(resolvedDir, `crash_dump_${ts}_${uniqueSuffix}.txt`);

        // Create directory (synchronous is fine here since we are about to exit
        // anyway; mode 0o700 keeps the directory owner-only accessible).
        try {
            fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
        } catch {
            // Directory creation failed — attempt to write anyway in case it
            // already exists
        }

        // ----------------------------------------------------------------
        // Build plain-text report
        // ----------------------------------------------------------------
        let executableType = 'unknown';
        if (packaged !== null) {
            executableType = packaged ? 'SEA (packaged)' : 'Node.js';
        }
        const textReport = [
            '====================================',
            'BUTLER SHEET ICONS CRASH REPORT',
            '====================================',
            `Generated: ${timestamp}`,
            '',
            '=== APPLICATION INFO ===',
            `Butler Sheet Icons Version: ${version}`,
            `Node.js Version: ${nodeVersion}`,
            `Platform: ${platform}`,
            `Executable: ${executableType}`,
            '',
            '=== CRASH INFO ===',
            `Error Type: ${errorType}`,
            `Source: ${source ?? 'unknown'}`,
            `Exit Code: 1`,
            '',
            '=== ERROR MESSAGE ===',
            errorMessage,
            '',
            '=== STACK TRACE ===',
            errorStack || '(no stack trace available)',
            '',
            '====================================',
            'END OF CRASH REPORT',
            '====================================',
        ].join('\n');

        // ----------------------------------------------------------------
        // Write files. Track per-file success so the log message is only
        // emitted when the file was actually written (write errors and
        // timeout are both treated as non-success).
        // ----------------------------------------------------------------
        let jsonWritten = false;
        let txtWritten = false;

        const writePromises = [];

        if (createJson) {
            writePromises.push(
                fs.promises
                    .writeFile(jsonFilePath, JSON.stringify(crashData, null, 2), {
                        encoding: 'utf8',
                        mode: 0o600,
                        flag: 'wx',
                    })
                    .then(() => {
                        jsonWritten = true;
                    })
                    .catch(() => {})
            );
        }

        if (createText) {
            writePromises.push(
                fs.promises
                    .writeFile(txtFilePath, textReport, {
                        encoding: 'utf8',
                        mode: 0o600,
                        flag: 'wx',
                    })
                    .then(() => {
                        txtWritten = true;
                    })
                    .catch(() => {})
            );
        }

        // Race the writes against a timeout so crash dump writes can never
        // block process exit indefinitely (e.g. on slow or hung storage).
        const writeTimeout = new Promise((resolve) => {
            const timer = setTimeout(resolve, CRASH_DUMP_WRITE_TIMEOUT_MS);
            // Allow the event loop to exit naturally even if the timer is
            // still pending (belt-and-suspenders in addition to the caller's
            // process.exit()).
            if (typeof timer.unref === 'function') timer.unref();
        });

        await Promise.race([Promise.all(writePromises), writeTimeout]);

        // Log the actual path only when the file was confirmed written.
        // Silently skip if the write failed, timed out, or was prevented
        // by an exclusive-create (`wx`) conflict.
        if (jsonWritten) {
            try {
                if (logger) {
                    logger.error(`CRASH DUMP: Written to ${jsonFilePath}`);
                } else {
                    console.error(`CRASH DUMP: Written to ${jsonFilePath}`);
                }
            } catch {
                console.error(`CRASH DUMP: Written to ${jsonFilePath}`);
            }
        }
        if (txtWritten) {
            try {
                if (logger) {
                    logger.error(`CRASH DUMP: Written to ${txtFilePath}`);
                } else {
                    console.error(`CRASH DUMP: Written to ${txtFilePath}`);
                }
            } catch {
                console.error(`CRASH DUMP: Written to ${txtFilePath}`);
            }
        }
    } catch {
        // writeCrashDump must never throw
    }
}

/**
 * Restores the full per-process dump allowance and the "limit reached" log latch.
 *
 * Exists for tests, which share module state across the cases in a file and
 * would otherwise trip the cap partway through a suite. Production code never
 * calls this: the cap is meant to last a process.
 *
 * Deliberately does not touch the filename counter. Winding that back would let
 * a later dump reuse an earlier dump's name, and since the files are written
 * with the exclusive-create `wx` flag the later dump would be silently dropped.
 *
 * @returns {void}
 */
export function resetCrashDumpLimit() {
    dumpsAgainstLimit = 0;
    limitReachedLogged = false;
}
