import { describe, test, expect, afterAll } from '@jest/globals';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The run contract a program calling BSI relies on (issue #1090), asserted on the real CLI.
 *
 * Every test spawns `src/butler-sheet-icons.js` as a child process and reads its exit code, stdout
 * and stderr - never `process.exitCode` in-process. Only the calls that would reach a Qlik Sense
 * server are swapped, by `test-helpers/run-contract/register.mjs`, for env-driven fakes; the entry
 * point, Commander, the hooks, `runCommand`, the run report and the signal and crash handlers are
 * the shipped code.
 *
 * Each child runs in its own empty directory, with no `BSI_*` variables and no `.env`, so a local
 * setup cannot change what is measured, and a crash dump would show up as a directory there.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../../butler-sheet-icons.js');
// A file URL, not a path: `--import` resolves its argument as a module specifier, and a Windows
// path (`C:\\...`) would be read as a URL with the scheme `c:`.
const REGISTER = pathToFileURL(
    path.resolve(HERE, '../test-helpers/run-contract/register.mjs')
).href;

// Signals and broken pipes are POSIX behaviour. On Windows `child.kill('SIGINT')` ends the process
// outright, with no handler run, and exit 141 is a shell convention. The stop a parent process can
// send on Windows is `--stop-on-stdin` (issue #1258), and its tests run everywhere.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

const SPAWN_TIMEOUT_MS = 30000;
const TEST_TIMEOUT_MS = 60000;

const workDirs = [];

afterAll(() => {
    for (const dir of workDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/**
 * Spawn the CLI with the fakes loaded.
 *
 * @param {string[]} args - Command line.
 * @param {object} [options] - How to run it.
 * @param {object} [options.env] - Extra environment for the child (the `BSI_FAKE_*` knobs).
 * @param {'ignore'|'pipe'} [options.stdin] - The child's standard input: closed from the start, as
 *     before, or a pipe the test holds open, writes to and closes (`--stop-on-stdin`, #1258).
 * @param {(child: import('node:child_process').ChildProcess, stderrSoFar: () => string,
 *     stdoutSoFar: () => string) => void} [options.drive]
 *     Called once the child has started, to signal it, close its stdout or write to its stdin.
 *
 * @returns {Promise<{code: number|null, signal: string|null, stdout: string, stderr: string, cwd: string}>}
 *     How it ended.
 */
const runCli = (args, { env = {}, stdin = 'ignore', drive } = {}) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-run-contract-'));
    workDirs.push(cwd);

    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', REGISTER, CLI, ...args], {
            cwd,
            // A near-empty environment, so the developer's own `BSI_*` settings cannot reach the
            // run. Windows needs its system root and profile for a Node process to start cleanly.
            env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                ...(process.platform === 'win32'
                    ? {
                          SystemRoot: process.env.SystemRoot,
                          USERPROFILE: process.env.USERPROFILE,
                          TEMP: process.env.TEMP,
                          TMP: process.env.TMP,
                      }
                    : {}),
                ...env,
            },
            stdio: [stdin, 'pipe', 'pipe'],
        });

        // A write or close after the child has gone must not fail the test on its own error.
        child.stdin?.on('error', () => {});

        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk;
        });
        // A test that closes stdout on purpose must not fail on the read side's own error.
        child.stdout.on('error', () => {});

        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`CLI did not exit within ${SPAWN_TIMEOUT_MS} ms:\n${stderr}`));
        }, SPAWN_TIMEOUT_MS);

        child.on('error', reject);
        child.on('close', (code, signal) => {
            clearTimeout(timer);
            // A test that held stdin open lets go of it only now, when the child has exited.
            child.stdin?.destroy();
            resolve({ code, signal, stdout, stderr, cwd });
        });

        drive?.(
            child,
            () => stderr,
            () => stdout
        );
    });
};

/**
 * Resolves when the child's stderr contains `marker`.
 *
 * @param {() => string} stderrSoFar - Reads what the child has written so far.
 * @param {string} marker - What to wait for.
 *
 * @returns {Promise<void>} Resolves once seen.
 */
const waitForStderr = async (stderrSoFar, marker) => {
    const until = Date.now() + SPAWN_TIMEOUT_MS;
    while (!stderrSoFar().includes(marker)) {
        if (Date.now() > until) {
            throw new Error(`never saw "${marker}" on stderr`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Stdout of a JSON run, checked line by line and parsed: newline-terminated, every line one JSON
 * object with a `type`, `schemaVersion` 1 and a `time`, and the report last and only last
 * (issues #1090 and #1257).
 *
 * @param {{stdout: string}} result - From {@link runCli}.
 *
 * @returns {object[]} The lines, parsed, the report last.
 */
const theLines = ({ stdout }) => {
    expect(stdout.endsWith('\n')).toBe(true);
    const lines = stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));

    for (const line of lines) {
        expect(typeof line.type).toBe('string');
        expect(line.schemaVersion).toBe(1);
        expect(line.time).toMatch(ISO_TIME);
    }

    expect(lines.at(-1).type).toBe('run.done');
    expect(lines.filter((line) => line.type === 'run.done')).toHaveLength(1);

    return lines;
};

/**
 * The run report: the last line of a JSON run's stdout, after {@link theLines} has checked them all.
 *
 * @param {{stdout: string}} result - From {@link runCli}.
 *
 * @returns {object} The run report.
 */
const theReport = (result) => theLines(result).at(-1);

/**
 * The progress lines of one type.
 *
 * @param {object[]} lines - From {@link theLines}.
 * @param {string} type - The type.
 *
 * @returns {object[]} Those lines, without `type`, `schemaVersion` and `time`.
 */
const linesOf = (lines, type) =>
    lines
        .filter((line) => line.type === type)
        // eslint-disable-next-line no-unused-vars
        .map(({ type: _type, schemaVersion, time, ...rest }) => rest);

/**
 * Whether the run left a crash dump behind in its working directory.
 *
 * @param {{cwd: string}} result - From {@link runCli}.
 *
 * @returns {boolean} True if a `crash_dumps` directory was created.
 */
const crashDumped = (result) => fs.existsSync(path.join(result.cwd, 'crash_dumps'));

/** The QSEoW create command line every scenario starts from. */
const QSEOW_CREATE = [
    'qseow',
    'create-sheet-thumbnails',
    '--host',
    'sense.example.invalid',
    '--apiuserdir',
    'INTERNAL',
    '--apiuserid',
    'sa_api',
    '--login-method',
    'skip',
];

const json = (...args) => [...QSEOW_CREATE, ...args, '--outputformat', 'json'];

describe('the Qlik Sense release a run is made for (issue #1088)', () => {
    /**
     * The `release` row of the run card.
     *
     * @param {string[]} args - Options after the ones every scenario has.
     * @param {object} [env] - Extra environment.
     *
     * @returns {Promise<string>} The release and where it came from, each run of spaces as one.
     */
    const releaseRow = async (args, env) => {
        const { stderr, code } = await runCli(json('--appid', 'app-a', ...args), { env });
        expect(code).toBe(0);

        return /^.* {2}release +(.*)$/m.exec(stderr)?.[1].replaceAll(/ +/g, ' ');
    };

    const GIVEN = 'given with --sense-version or BSI_QSEOW_CST_SENSE_VERSION';
    const VARIABLE = { BSI_QSEOW_CST_SENSE_VERSION: '2024-May' };

    test.each([
        ['nothing named', [], {}, '2024-Nov detected from repository build 31.47.3.0'],
        ['the option', ['--sense-version', '2023-Feb'], {}, `2023-Feb ${GIVEN}`],
        ['the variable', [], VARIABLE, `2024-May ${GIVEN}`],
        // The release that used to be the default still counts as named.
        ['the old default', ['--sense-version', '2026-May'], {}, `2026-May ${GIVEN}`],
        [
            'auto, over a variable',
            ['--sense-version', 'auto'],
            VARIABLE,
            '2024-Nov detected from repository build 31.47.3.0',
        ],
        ['a dry run', ['--dry-run'], {}, '2024-Nov detected from repository build 31.47.3.0'],
    ])(
        '%s',
        async (_name, args, env, expected) => {
            const row = await releaseRow(args, { BSI_FAKE_BUILD_VERSION: '31.47.3.0', ...env });

            expect(row).toBe(expected);
        },
        TEST_TIMEOUT_MS
    );
});

describe('a Qlik Sense release past its support (issue #1089)', () => {
    // Only releases that are past it whenever this runs, and servers where no date is looked at.
    const VARIABLE = { BSI_QSEOW_CST_SENSE_VERSION: '2023-Aug' };

    test.each([
        ['detected', [], { BSI_FAKE_BUILD_VERSION: '31.36.2.0' }, 'The server runs'],
        ['named with the option', ['--sense-version', '2023-Nov'], {}, '--sense-version or'],
        ['named with the variable', [], VARIABLE, '--sense-version or'],
        ['detected, a dry run', ['--dry-run'], { BSI_FAKE_BUILD_VERSION: '30.4' }, 'The server'],
        ['one of several', [], { BSI_FAKE_BUILD_VERSION: '31.20.0.0' }, 'The server'],
    ])(
        '%s: one warning per run, and the run is as good as any other',
        async (_name, args, env, start) => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', ...args), { env });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ outcome: 'success', exitCode: 0 });
            const lines = result.stderr
                .split('\n')
                .filter((line) => /past (its|their) support/.test(line));
            expect(lines).toEqual([expect.stringContaining(`warn: QSEOW: ${start}`)]);
        },
        TEST_TIMEOUT_MS
    );

    test.each([
        ['newer than BSI knows', '31.99.0.0'],
        ['that does not say what it is', 'n/a'],
    ])(
        'nothing about support for a server %s',
        async (_name, build) => {
            const result = await runCli(json('--appid', 'app-a'), {
                env: { BSI_FAKE_BUILD_VERSION: build },
            });

            expect(result.code).toBe(0);
            expect(result.stderr).toContain('as if it were');
            expect(result.stderr).not.toMatch(/past (its|their) support/);
        },
        TEST_TIMEOUT_MS
    );
});

describe('exit codes and the report, QSEoW (issue #1090)', () => {
    test(
        'every app processed: exit 0, outcome success',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'));

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({
                outcome: 'success',
                exitCode: 0,
                appsAttempted: 2,
                counts: { apps: { succeeded: 2, failed: 0 } },
            });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'one app of two failed: exit 2, outcome partial, and which app says so',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
            });

            expect(result.code).toBe(2);
            const report = theReport(result);
            expect(report).toMatchObject({ outcome: 'partial', exitCode: 2, appsAttempted: 2 });
            expect(report.apps.map((app) => [app.id, app.outcome])).toEqual([
                ['app-a', 'success'],
                ['app-b', 'failed'],
            ]);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'one app, only partly done: exit 2, not 1, and the app is partial with its thumbnail counted (issue #1096)',
        async () => {
            const result = await runCli(json('--appid', 'app-a'), {
                env: { BSI_FAKE_PARTIAL_APPS: 'app-a' },
            });

            expect(result.code).toBe(2);
            const report = theReport(result);
            expect(report).toMatchObject({
                outcome: 'partial',
                exitCode: 2,
                counts: { apps: { succeeded: 0, partial: 1, failed: 0 } },
            });
            expect(report.apps).toEqual([
                expect.objectContaining({ id: 'app-a', outcome: 'partial', sheetsUpdated: 1 }),
            ]);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'every app failed: exit 1, outcome failed',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-a,app-b' },
            });

            expect(result.code).toBe(1);
            expect(theReport(result)).toMatchObject({ outcome: 'failed', exitCode: 1 });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'stopped before the first app: exit 1, outcome not-started, nothing attempted, and why',
        async () => {
            const result = await runCli(json('--appid', 'app-a'), {
                env: { BSI_FAKE_NO_CONTENT_LIBRARY: '1' },
            });

            expect(result.code).toBe(1);
            expect(theReport(result)).toMatchObject({
                outcome: 'not-started',
                exitCode: 1,
                appsAttempted: 0,
                error: { message: 'Content library does not exist' },
            });
            expect(result.stderr).toContain('does not exist');
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a selection that matched no apps: exit 1, outcome not-started',
        async () => {
            const result = await runCli(json('--qliksensetag', 'no-apps-carry-this'));

            expect(result.code).toBe(1);
            expect(theReport(result)).toMatchObject({
                outcome: 'not-started',
                appsAttempted: 0,
                counts: { apps: { selected: 0 } },
            });
        },
        TEST_TIMEOUT_MS
    );

    test.each([
        ['create-sheet-thumbnails', QSEOW_CREATE],
        [
            'remove-sheet-icons',
            [
                'qseow',
                'remove-sheet-icons',
                '--host',
                'sense.example.invalid',
                '--apiuserdir',
                'INTERNAL',
                '--apiuserid',
                'sa_api',
            ],
        ],
    ])(
        '%s with --appid and a --qliksensetag that does not exist: exit 1, outcome not-started (issue #1286)',
        async (_label, command) => {
            // Before 6.0 this run processed the --appid app, and the tag silently added nothing.
            const result = await runCli(
                [
                    ...command,
                    '--appid',
                    'app-a',
                    '--qliksensetag',
                    'Montly',
                    '--outputformat',
                    'json',
                ],
                { env: { BSI_FAKE_MISSING_TAGS: 'Montly' } }
            );

            expect(result.code).toBe(1);
            expect(theReport(result)).toMatchObject({
                outcome: 'not-started',
                exitCode: 1,
                appsAttempted: 0,
                error: {
                    message:
                        'App tag not found in the Qlik Sense repository: --qliksensetag "Montly"',
                },
            });
            expect(result.stderr).toContain(
                '--qliksensetag names a tag that does not exist in the Qlik Sense repository: "Montly"'
            );
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a dry run: progress and the report on stdout, marked as a dry run',
        async () => {
            const result = await runCli(json('--appid', 'app-a', '--dry-run'));

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ dryRun: true, outcome: 'success' });
            expect(result.stderr).toContain('DRY RUN');
        },
        TEST_TIMEOUT_MS
    );

    test(
        'text output, the default, gets the same exit codes, and its log stays on stdout',
        async () => {
            const result = await runCli([...QSEOW_CREATE, '--appid', 'app-a', 'app-b'], {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
            });

            expect(result.code).toBe(2);
            expect(result.stdout).toContain('RESULT');
            expect(result.stdout).not.toContain('"run.done"');
        },
        TEST_TIMEOUT_MS
    );
});

describe('in JSON mode, the log never reaches stdout (issue #1090)', () => {
    test(
        "a partly-done app's warning and the PARTIAL verdict go to stderr (issue #1096)",
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_PARTIAL_APPS: 'app-b' },
            });

            expect(result.stderr).toContain(
                'App app-b was only partly processed: Failed to update 1 of 2 sheet(s) in app app-b'
            );
            expect(result.stderr).toContain('RESULT  PARTIAL');
            expect(result.stdout).not.toContain('partly processed');
            expect(result.stdout).not.toContain('RESULT');
            // Stdout stays all JSON.
            expect(theLines(result).length).toBeGreaterThan(0);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'the log goes to stderr: the verdict, and the error lines',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
            });

            expect(result.stderr).toContain('RESULT');
            expect(result.stderr).toContain('Failed to process app app-b');
            expect(result.stdout).not.toContain('RESULT');
        },
        TEST_TIMEOUT_MS
    );

    test(
        'at --loglevel silly too',
        async () => {
            const result = await runCli(json('--appid', 'app-a', '--loglevel', 'silly'));

            expect(result.code).toBe(0);
            theReport(result);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'an extension that refuses the run (#1150): exit 1, its message on stderr, a report saying so',
        async () => {
            const result = await runCli(json('--appid', 'app-a'), {
                env: { BSI_FAKE_EXTENSION_REFUSES: '1' },
            });

            expect(result.code).toBe(1);
            expect(result.stderr).toContain('this run may not proceed: fake refusal');
            expect(theReport(result)).toMatchObject({
                outcome: 'not-started',
                exitCode: 1,
                error: { message: 'this run may not proceed: fake refusal' },
            });
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

describe('a command line that is refused never starts a run (issue #1090)', () => {
    test.each([
        [
            'a missing mandatory option',
            ['qseow', 'create-sheet-thumbnails', '--outputformat', 'json'],
        ],
        ['an unknown option', json('--appid', 'app-a', '--no-such-option')],
        [
            'a --stop-on-stdin that is not true or false',
            json('--appid', 'a', '--stop-on-stdin', 'x'),
        ],
        ['an unknown output format', [...QSEOW_CREATE, '--appid', 'a', '--outputformat', 'yaml']],
    ])(
        '%s: exit 1, the error on stderr, nothing on stdout',
        async (_label, args) => {
            const result = await runCli(args);

            expect(result.code).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain('error:');
        },
        TEST_TIMEOUT_MS
    );

    test(
        '-i with --outputformat json: exit 1, the reason on stderr, nothing on stdout',
        async () => {
            const result = await runCli(json('--appid', 'app-a', '-i'));

            expect(result.code).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain("'--outputformat json' cannot be used with");
        },
        TEST_TIMEOUT_MS
    );
});

describePosix('an interrupted JSON run (issue #1090)', () => {
    test.each([
        ['SIGINT', 130],
        ['SIGTERM', 143],
    ])(
        '%s while an app is being processed: exit %i, and the report says interrupted',
        async (signal, code) => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                drive: (child, stderrSoFar) => {
                    waitForStderr(stderrSoFar, 'FAKE-APP-START app-b').then(
                        () => child.kill(signal),
                        () => child.kill('SIGKILL')
                    );
                },
            });

            expect(result.code).toBe(code);
            const report = theReport(result);
            expect(report).toMatchObject({
                outcome: 'interrupted',
                exitCode: code,
                interrupted: { signal },
                counts: { apps: { succeeded: 1, interrupted: 1, notStarted: 1 } },
            });
            expect(report.apps.map((app) => [app.id, app.outcome])).toEqual([
                ['app-a', 'success'],
                ['app-b', 'interrupted'],
            ]);

            // The app in flight gets its app.done before the report (issue #1257), and app-c,
            // never started, gets no line at all.
            const lines = theLines(result);
            expect(lines.at(-2)).toMatchObject({
                type: 'app.done',
                appId: 'app-b',
                outcome: 'interrupted',
            });
            expect(lines.some((line) => line.appId === 'app-c')).toBe(false);
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

describePosix('a partly-done app in a run that is then interrupted (issue #1096)', () => {
    test.each([
        ['SIGINT', 130],
        ['SIGTERM', 143],
    ])(
        '%s after it: exit %i, the run is interrupted, and the app stays partial',
        async (signal, code) => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_PARTIAL_APPS: 'app-a', BSI_FAKE_SLOW_APPS: 'app-b' },
                drive: (child, stderrSoFar) => {
                    waitForStderr(stderrSoFar, 'FAKE-APP-START app-b').then(
                        () => child.kill(signal),
                        () => child.kill('SIGKILL')
                    );
                },
            });

            expect(result.code).toBe(code);
            const report = theReport(result);
            expect(report).toMatchObject({
                outcome: 'interrupted',
                exitCode: code,
                counts: { apps: { partial: 1, interrupted: 1 } },
            });
            expect(report.apps.map((app) => [app.id, app.outcome])).toEqual([
                ['app-a', 'partial'],
                ['app-b', 'interrupted'],
            ]);
        },
        TEST_TIMEOUT_MS
    );
});

describePosix('a reader that goes away early (issues #1019 and #1257)', () => {
    test(
        'text output: closing stdout ends the run with exit 141, quietly, and no crash dump',
        async () => {
            // `... | head -c 0`: the reader of the log is gone before the run writes to it.
            const result = await runCli([...QSEOW_CREATE, '--appid', 'app-a', 'app-b'], {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
                drive: (child) => child.stdout.destroy(),
            });

            expect(result.code).toBe(141);
            expect(result.stderr).not.toContain('FATAL');
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'JSON output: closing stdout first, the run still does every app and exits with its own code',
        async () => {
            // `... --outputformat json | head -c 0`. Stdout carries only the JSON lines, so the run
            // has no reason to stop: it finishes, says so once on stderr, and exits 2 because
            // one app of two failed.
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
                drive: (child) => child.stdout.destroy(),
            });

            expect(result.code).toBe(2);
            expect(result.stderr).toContain('FAKE-APP-END app-a');
            expect(result.stderr).toContain('FAKE-APP-END app-b');
            expect(result.stderr.match(/standard output was closed by its reader/g)).toHaveLength(
                1
            );
            expect(result.stderr).not.toContain('FATAL');
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'JSON output: closing stderr at once - the report is written, and states the exit code',
        async () => {
            // One fast fake app. When the closed pipe is noticed depends on the platform: during
            // start-up where pipe writes are synchronous (Linux), after the run where they are not
            // (macOS). Before the report, the run stops and reports 141; after it, the run keeps
            // the code its report already states (issue #1275). Never a report that says one
            // thing and an exit code that says another.
            const result = await runCli(json('--appid', 'app-a'), {
                drive: (child) => child.stderr.destroy(),
            });

            expect([0, 141]).toContain(result.code);
            expect(theReport(result)).toMatchObject(
                result.code === 141
                    ? {
                          type: 'run.done',
                          outcome: 'interrupted',
                          exitCode: 141,
                          interrupted: { signal: null, source: 'output' },
                      }
                    : { type: 'run.done', outcome: 'success', exitCode: 0 }
            );
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

// Closing the parent's end of a pipe is the same POSIX convention as the block above.
describe('a log closed during a run stops it cleanly, on every platform (issue #1275)', () => {
    // No signal in it, so Windows runs it too: a closed pipe there may surface as another code, or
    // only at the next write, and the run must still stop cleanly and write its report.
    test(
        'JSON output: stderr closed mid-app - the app unwinds, the report is written, exit 141',
        async () => {
            // A parent that reads the log through a pipe and dies. The app's next log line finds
            // the pipe closed; before #1275 the process exited there, with no report.
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b', BSI_FAKE_LOG_EVERY_MS: '50' },
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () => child.stderr.destroy());
                },
            });

            expect(result.code).toBe(141);
            const lines = theLines(result);
            expect(lines.at(-1)).toMatchObject({
                type: 'run.done',
                outcome: 'interrupted',
                exitCode: 141,
                interrupted: { signal: null, source: 'output' },
            });
            expect(lines.at(-2)).toMatchObject({
                type: 'app.done',
                appId: 'app-b',
                outcome: 'interrupted',
            });
            expect(lines.some((line) => line.appId === 'app-c')).toBe(false);
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a broken pipe that leaves the run unable to unwind still exits 141, with the report',
        async () => {
            // The uncaught EPIPE aborts the callback app-b was waiting on, so the run never
            // reaches its `finally`. Without the safety net the event loop empties and the
            // process exits 0 with no report - a stopped run a scheduler would read as success.
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_UNCAUGHT_EPIPE_APPS: 'app-b' },
            });

            expect(result.code).toBe(141);
            expect(theLines(result).at(-1)).toMatchObject({
                type: 'run.done',
                outcome: 'interrupted',
                exitCode: 141,
                interrupted: { signal: null, source: 'output' },
            });
            expect(theLines(result).some((line) => line.appId === 'app-c')).toBe(false);
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

describePosix('a log closed during a run stops it cleanly (issue #1275)', () => {
    test(
        'text output: stdout, where the log goes, closed mid-app - the app unwinds, exit 141',
        async () => {
            const result = await runCli([...QSEOW_CREATE, '--appid', 'app-a', 'app-b', 'app-c'], {
                env: {
                    BSI_FAKE_SLOW_APPS: 'app-b',
                    BSI_FAKE_LOG_EVERY_MS: '50',
                    BSI_FAKE_SHUTDOWN_DELAY_MS: '200',
                },
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () => child.stdout.destroy());
                },
            });

            expect(result.code).toBe(141);
            // Unwound, rather than cut off at the next log line: the browser close, the owner
            // restore and the sign-out are on this path.
            expect(result.stderr).toContain('FAKE-APP-UNWINDING app-b');
            expect(result.stderr).not.toContain('FAKE-APP-START app-c');
            expect(result.stderr).not.toContain('FATAL');
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'text output: stderr closed, the log on stdout says why and ends with the verdict',
        async () => {
            // In a text run the log goes to stdout, so it is left on: whoever reads stdout still
            // learns why the run stopped.
            const result = await runCli([...QSEOW_CREATE, '--appid', 'app-a', 'app-b'], {
                env: { BSI_FAKE_APP_DELAY_MS: '300' },
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-a', child, () => child.stderr.destroy());
                },
            });

            expect(result.code).toBe(141);
            expect(result.stdout).toContain(
                "This run's output was closed by the program reading it. Stopping the run"
            );
            expect(result.stdout).toContain('RESULT  INTERRUPTED');
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'SIGTERM, then the log closes while the run unwinds: one clean stop, the signal keeps its code',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b', BSI_FAKE_SHUTDOWN_DELAY_MS: '1000' },
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () => {
                        child.kill('SIGTERM');
                        when(stderrSoFar, 'FAKE-APP-UNWINDING app-b', child, () =>
                            child.stderr.destroy()
                        );
                    });
                },
            });

            expect(result.code).toBe(143);
            const lines = theLines(result);
            expect(lines.at(-1)).toMatchObject({
                outcome: 'interrupted',
                exitCode: 143,
                interrupted: { signal: 'SIGTERM', source: 'signal' },
            });
            expect(lines.at(-2)).toMatchObject({ type: 'app.done', appId: 'app-b' });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'the parent dies: stdin and stderr close together, and the run still stops cleanly',
        async () => {
            // Which close the run notices first decides the code - 143 for standard input, 141 for
            // the log - and the report names that one. Either way it is a clean stop with a report.
            const result = await runCli(
                json('--appid', 'app-a', 'app-b', 'app-c', '--stop-on-stdin'),
                {
                    env: { BSI_FAKE_SLOW_APPS: 'app-b', BSI_FAKE_LOG_EVERY_MS: '50' },
                    stdin: 'pipe',
                    drive: (child, stderrSoFar) => {
                        when(stderrSoFar, 'FAKE-APP-START app-b', child, () => {
                            child.stdin.end();
                            child.stderr.destroy();
                        });
                    },
                }
            );

            expect([141, 143]).toContain(result.code);
            const lines = theLines(result);
            expect(lines.at(-1)).toMatchObject({
                outcome: 'interrupted',
                exitCode: result.code,
                interrupted: { source: result.code === 141 ? 'output' : 'stdin' },
            });
            expect(lines.at(-2)).toMatchObject({ type: 'app.done', appId: 'app-b' });
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

// No signal and no shell convention involved, so unlike the cases above this one runs on Windows
// too: the JSON run's handling of a closed stdout has nothing platform-specific in it.
describe('a JSON run whose reader leaves part-way (issue #1257)', () => {
    test(
        'JSON output: a reader that leaves after run.start does not stop the run halfway',
        async () => {
            // `... --outputformat json | head -n 1`: the reader takes the first line and goes,
            // while the first app is still being worked on.
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_APP_DELAY_MS: '300' },
                drive: (child) => {
                    child.stdout.once('data', () => child.stdout.destroy());
                },
            });

            expect(result.code).toBe(0);
            expect(result.stdout.startsWith('{"type":"run.start"')).toBe(true);
            for (const appId of ['app-a', 'app-b', 'app-c']) {
                expect(result.stderr).toContain(`FAKE-APP-END ${appId}`);
            }
            expect(result.stderr).toContain('standard output was closed by its reader');
            expect(crashDumped(result)).toBe(false);
        },
        TEST_TIMEOUT_MS
    );
});

describe('progress while the run goes (issue #1257)', () => {
    test(
        'the lines come in run order: run.start, each app from start to done, then run.done',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
            });

            expect(result.code).toBe(2);
            const lines = theLines(result);
            expect(lines.map((line) => [line.type, line.appId ?? null])).toEqual([
                ['run.start', null],
                ['app.start', 'app-a'],
                ['app.open', 'app-a'],
                ['sheet.done', 'app-a'],
                ['app.done', 'app-a'],
                ['app.start', 'app-b'],
                ['app.open', 'app-b'],
                ['app.done', 'app-b'],
                ['run.done', null],
            ]);

            expect(linesOf(lines, 'run.start')).toEqual([
                {
                    tool: 'butler-sheet-icons',
                    toolVersion: expect.any(String),
                    command: 'qseow create-sheet-thumbnails',
                    dryRun: false,
                    selection: { named: 2, fromSelector: 0, total: 2, selector: null },
                    appIds: ['app-a', 'app-b'],
                },
            ]);
            expect(linesOf(lines, 'app.start')).toEqual([
                { appId: 'app-a', n: 1, total: 2 },
                { appId: 'app-b', n: 2, total: 2 },
            ]);
            expect(linesOf(lines, 'app.open')).toEqual([
                { appId: 'app-a', name: 'Fake app app-a', sheetCount: 1, sectionAccess: null },
                { appId: 'app-b', name: 'Fake app app-b', sheetCount: 1, sectionAccess: null },
            ]);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'sheet.done and app.done say what the report says, sheet for sheet and app for app',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c'), {
                env: { BSI_FAKE_FAIL_APPS: 'app-b' },
            });

            const lines = theLines(result);
            const report = lines.at(-1);

            expect(linesOf(lines, 'sheet.done')).toEqual(
                report.apps.flatMap((app) =>
                    app.sheets.map(({ id, ...sheet }) => ({ appId: app.id, sheetId: id, ...sheet }))
                )
            );
            expect(linesOf(lines, 'sheet.done')).toHaveLength(2);
            expect(linesOf(lines, 'app.done')).toEqual(
                // eslint-disable-next-line no-unused-vars
                report.apps.map(({ id, sheets, ...app }) => ({ appId: id, ...app }))
            );
            expect(report.apps[0].sheets[0]).toEqual({
                n: 1,
                id: 'app-a-sheet-1',
                title: 'Fake sheet',
                action: 'update',
                reason: null,
            });
        },
        TEST_TIMEOUT_MS
    );

    test(
        "a dry run streams too, and its sheet decisions are the real run's",
        async () => {
            const args = json('--appid', 'app-a', 'app-b');
            const real = theLines(await runCli(args));
            const dry = theLines(await runCli([...args, '--dry-run']));

            expect(linesOf(dry, 'run.start')[0]).toMatchObject({ dryRun: true });
            expect(dry.map((line) => line.type)).toEqual(real.map((line) => line.type));
            expect(linesOf(dry, 'sheet.done')).toEqual(linesOf(real, 'sheet.done'));
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a selection that matched no apps: run.start with no apps, then the report',
        async () => {
            const result = await runCli(json('--qliksensetag', 'no-apps-carry-this'));

            expect(theLines(result).map((line) => line.type)).toEqual(['run.start', 'run.done']);
            expect(linesOf(theLines(result), 'run.start')[0].appIds).toEqual([]);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a run an extension refuses before it starts writes the report alone',
        async () => {
            const result = await runCli(json('--appid', 'app-a'), {
                env: { BSI_FAKE_EXTENSION_REFUSES: '1' },
            });

            expect(theLines(result).map((line) => line.type)).toEqual(['run.done']);
        },
        TEST_TIMEOUT_MS
    );
});

describe('secrets never reach the report (issue #1090)', () => {
    test(
        'credentials in an error message, and the certificate path given',
        async () => {
            const result = await runCli(
                json('--appid', 'app-a', '--certfile', '/secret/probe/client.pem'),
                {
                    env: {
                        BSI_FAKE_FAIL_APPS: 'app-a',
                        BSI_FAKE_FAIL_MESSAGE:
                            'connect https://admin:Hunter2pass@sense.example.invalid/qrs refused; password=Hunter2pass; Authorization: Bearer fake-token-for-tests',
                    },
                }
            );

            expect(result.code).toBe(1);
            theReport(result);
            expect(result.stdout).not.toContain('Hunter2pass');
            expect(result.stdout).not.toContain('fake-token-for-tests');
            expect(result.stdout).not.toContain('/secret/probe');
        },
        TEST_TIMEOUT_MS
    );
});

/**
 * Waits for a line on a stream, then does something - write to the child's stdin, close it.
 *
 * @param {() => string} soFar - What the stream has written so far.
 * @param {string} marker - What to wait for.
 * @param {import('node:child_process').ChildProcess} child - Killed if the marker never comes.
 * @param {() => void} then - What to do.
 *
 * @returns {void}
 */
const when = (soFar, marker, child, then) => {
    waitForStderr(soFar, marker).then(then, () => child.kill('SIGKILL'));
};

// In all of these the test holds the child's standard input open and never closes it unless the
// test is about a close: a child that kept reading it after the run would never exit, and
// runCli's timer would fail the test. That is the point of releasing it in runCommand.
describe('a stop on standard input, on every platform (issue #1258)', () => {
    const STOP_ON_STDIN = '--stop-on-stdin';

    const expectStoppedOnStdin = (result) => {
        expect(result.code).toBe(143);
        const report = theReport(result);
        expect(report).toMatchObject({
            outcome: 'interrupted',
            exitCode: 143,
            interrupted: { signal: null, source: 'stdin' },
            counts: { apps: { succeeded: 1, interrupted: 1, notStarted: 1 } },
        });
        expect(report.apps.map((app) => [app.id, app.outcome])).toEqual([
            ['app-a', 'success'],
            ['app-b', 'interrupted'],
        ]);
        expect(crashDumped(result)).toBe(false);
        return report;
    };

    test.each([
        ['stop', 'stop\n'],
        ['a Windows line, in capitals, after a byte-order mark', '﻿STOP\r\n'],
    ])(
        '%s while an app is being processed: exit 143, and the report says standard input',
        async (_label, line) => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c', STOP_ON_STDIN), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                stdin: 'pipe',
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () => child.stdin.write(line));
                },
            });

            expectStoppedOnStdin(result);
            expect(result.stderr).toContain(
                'Stop requested on standard input. Stopping the run and reporting what has already been done - write stop again to exit immediately.'
            );
            expect(result.stderr).not.toContain('Ctrl-C again');
            expect(result.stderr).not.toContain('null');
        },
        TEST_TIMEOUT_MS
    );

    test(
        'standard input closing before any stop is a stop: the program that started the run is gone',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c', STOP_ON_STDIN), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                stdin: 'pipe',
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () => child.stdin.end());
                },
            });

            expectStoppedOnStdin(result);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'stop, then standard input closes: one graceful stop, not an immediate exit',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c', STOP_ON_STDIN), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                stdin: 'pipe',
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () =>
                        child.stdin.end('stop\n')
                    );
                },
            });

            expectStoppedOnStdin(result);
            expect(result.stderr).not.toContain('Second stop');
            // The graceful path: the app in flight got its app.done before the report.
            expect(theLines(result).at(-2)).toMatchObject({ type: 'app.done', appId: 'app-b' });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a second stop exits at once, and the report is still the last line',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', 'app-c', STOP_ON_STDIN), {
                env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                stdin: 'pipe',
                drive: (child, stderrSoFar) => {
                    when(stderrSoFar, 'FAKE-APP-START app-b', child, () =>
                        child.stdin.write('stop\nstop\n')
                    );
                },
            });

            expect(result.code).toBe(143);
            expect(result.stderr).toContain(
                'Second stop requested on standard input. Exiting immediately.'
            );
            expect(theReport(result)).toMatchObject({
                outcome: 'interrupted',
                exitCode: 143,
                interrupted: { signal: null, source: 'stdin' },
            });
        },
        TEST_TIMEOUT_MS
    );

    test.each([
        ['every app processed', {}, 0, 'success'],
        ['one app of two failed', { BSI_FAKE_FAIL_APPS: 'app-b' }, 2, 'partial'],
    ])(
        '%s while the parent keeps standard input open: exit %i, promptly',
        async (_label, env, code, outcome) => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', STOP_ON_STDIN), {
                env,
                stdin: 'pipe',
            });

            expect(result.code).toBe(code);
            expect(theReport(result)).toMatchObject({ outcome, exitCode: code, interrupted: null });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'a dry run with standard input held open: exit 0, promptly',
        async () => {
            const result = await runCli(json('--appid', 'app-a', '--dry-run', STOP_ON_STDIN), {
                stdin: 'pipe',
            });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ dryRun: true, outcome: 'success' });
        },
        TEST_TIMEOUT_MS
    );

    test.each([
        [
            'stopped before the first app',
            json('--appid', 'app-a', STOP_ON_STDIN),
            { BSI_FAKE_NO_CONTENT_LIBRARY: '1' },
        ],
        [
            'a removal that fails on its certificate, before it connects',
            [
                'qseow',
                'remove-sheet-icons',
                '--host',
                'sense.example.invalid',
                '--apiuserdir',
                'INTERNAL',
                '--apiuserid',
                'sa_api',
                '--appid',
                'app-a',
                '--outputformat',
                'json',
                STOP_ON_STDIN,
            ],
            {},
        ],
    ])(
        '%s, with standard input held open: exit 1, promptly',
        async (_label, args, env) => {
            const result = await runCli(args, { env, stdin: 'pipe' });

            expect(result.code).toBe(1);
            expect(theReport(result).exitCode).toBe(1);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'standard input closing after the run has reported changes nothing',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b', STOP_ON_STDIN), {
                stdin: 'pipe',
                drive: (child, _stderrSoFar, stdoutSoFar) => {
                    when(stdoutSoFar, '"type":"run.done"', child, () => child.stdin.end());
                },
            });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ outcome: 'success', interrupted: null });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'without the option, a parent that keeps standard input open does not hold the run up',
        async () => {
            // Every run started by a program before this option existed: standard input is
            // never touched, so a pipe left open cannot keep the process alive.
            const result = await runCli(json('--appid', 'app-a', 'app-b'), { stdin: 'pipe' });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ outcome: 'success', interrupted: null });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'without the option, standard input is never read: a stop and a close change nothing',
        async () => {
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_FAKE_APP_DELAY_MS: '300' },
                stdin: 'pipe',
                drive: (child) => child.stdin.end('stop\n'),
            });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ outcome: 'success', interrupted: null });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'set to false in the environment it is off, even with standard input closed from the start',
        async () => {
            // Slowed down, as in the next test, so a stop would have time to land if this were on.
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_QSEOW_CST_STOP_ON_STDIN: 'false', BSI_FAKE_APP_DELAY_MS: '300' },
            });

            expect(result.code).toBe(0);
            expect(theReport(result)).toMatchObject({ outcome: 'success' });
        },
        TEST_TIMEOUT_MS
    );

    test(
        'set to true in the environment with standard input closed from the start: the run stops at once',
        async () => {
            // The close arrives a moment after the start. A real run spends seconds signing in
            // before its first app; the fakes take none, so they are slowed down to match.
            const result = await runCli(json('--appid', 'app-a', 'app-b'), {
                env: { BSI_QSEOW_CST_STOP_ON_STDIN: 'true', BSI_FAKE_APP_DELAY_MS: '300' },
            });

            expect(result.code).toBe(143);
            expect(theReport(result)).toMatchObject({
                outcome: 'interrupted',
                exitCode: 143,
                interrupted: { signal: null, source: 'stdin' },
            });
        },
        TEST_TIMEOUT_MS
    );

    test.each([
        [
            'the option',
            [],
            "option '--stop-on-stdin' cannot be used with option '-i, --interactive'",
        ],
        [
            'the environment variable',
            ['BSI_QSEOW_CST_STOP_ON_STDIN'],
            "environment variable BSI_QSEOW_CST_STOP_ON_STDIN cannot be used with option '-i, --interactive'",
        ],
    ])(
        '%s with -i: exit 1, the reason on stderr, nothing on stdout',
        async (label, envNames, message) => {
            const env = Object.fromEntries(envNames.map((name) => [name, 'true']));
            const args = [...QSEOW_CREATE, '--appid', 'app-a', '-i'];
            const result = await runCli(label === 'the option' ? [...args, STOP_ON_STDIN] : args, {
                env,
                stdin: 'pipe',
            });

            expect(result.code).toBe(1);
            expect(result.stdout).toBe('');
            expect(result.stderr).toContain(message);
        },
        TEST_TIMEOUT_MS
    );

    test(
        'the Qlik Cloud twin: a stop while an app is being processed, exit 143',
        async () => {
            const result = await runCli(
                [
                    'qscloud',
                    'create-sheet-thumbnails',
                    '--tenanturl',
                    'tenant.example.invalid',
                    '--apikey',
                    'not-a-real-key',
                    '--skip-login',
                    '--appid',
                    'app-a',
                    'app-b',
                    'app-c',
                    '--outputformat',
                    'json',
                    STOP_ON_STDIN,
                ],
                {
                    env: { BSI_FAKE_SLOW_APPS: 'app-b' },
                    stdin: 'pipe',
                    drive: (child, stderrSoFar) => {
                        when(stderrSoFar, 'FAKE-APP-START app-b', child, () =>
                            child.stdin.write('stop\n')
                        );
                    },
                }
            );

            expect(expectStoppedOnStdin(result).command).toBe('qscloud create-sheet-thumbnails');
        },
        TEST_TIMEOUT_MS
    );
});

// Signals are POSIX behaviour, as above.
describePosix('a signal, then standard input closing (issue #1258)', () => {
    test(
        "SIGTERM, then the parent's pipe closes: one graceful stop, with the signal's code",
        async () => {
            const result = await runCli(
                json('--appid', 'app-a', 'app-b', 'app-c', '--stop-on-stdin'),
                {
                    // The app takes a second to unwind, as a browser close does, so the close
                    // lands while the run is still shutting down from the signal.
                    env: { BSI_FAKE_SLOW_APPS: 'app-b', BSI_FAKE_SHUTDOWN_DELAY_MS: '1000' },
                    stdin: 'pipe',
                    drive: (child, stderrSoFar) => {
                        when(stderrSoFar, 'FAKE-APP-START app-b', child, () => {
                            child.kill('SIGTERM');
                            // The close after the signal has been taken, as when a parent dies of
                            // the same Ctrl-C. (A close that lands first is the first stop, and the
                            // signal then the second: that exits at once, by design.)
                            when(stderrSoFar, 'FAKE-APP-UNWINDING app-b', child, () =>
                                child.stdin.end()
                            );
                        });
                    },
                }
            );

            expect(result.code).toBe(143);
            expect(result.stderr).not.toContain('Exiting immediately');
            const lines = theLines(result);
            expect(lines.at(-1)).toMatchObject({
                outcome: 'interrupted',
                interrupted: { signal: 'SIGTERM', source: 'signal' },
            });
            // The graceful path: the app in flight got its app.done before the report.
            expect(lines.at(-2)).toMatchObject({ type: 'app.done', appId: 'app-b' });
        },
        TEST_TIMEOUT_MS
    );
});

describe('the Qlik Cloud twin (issue #1090)', () => {
    test(
        'one app of two failed: exit 2, outcome partial',
        async () => {
            const result = await runCli(
                [
                    'qscloud',
                    'create-sheet-thumbnails',
                    '--tenanturl',
                    'tenant.example.invalid',
                    '--apikey',
                    'not-a-real-key',
                    '--skip-login',
                    '--appid',
                    'app-a',
                    'app-b',
                    '--outputformat',
                    'json',
                ],
                { env: { BSI_FAKE_FAIL_APPS: 'app-b' } }
            );

            expect(result.code).toBe(2);
            expect(theReport(result)).toMatchObject({
                command: 'qscloud create-sheet-thumbnails',
                outcome: 'partial',
                exitCode: 2,
            });
            expect(result.stdout).not.toContain('not-a-real-key');
        },
        TEST_TIMEOUT_MS
    );
});

describe('the other --outputformat options are untouched (issue #1090)', () => {
    test(
        'doctor check --outputformat json: its own pretty-printed document, and no run report',
        async () => {
            const result = await runCli(['doctor', 'check', '--outputformat', 'json']);

            const document = JSON.parse(result.stdout);
            expect(document).toMatchObject({ command: 'doctor check', schemaVersion: 1 });
            // Doctor's own verdict, which depends on the machine: a CI runner with no browser
            // installed fails a check that a workstation passes. What matters here is that the
            // exit code is still doctor's, not the run grading's.
            expect(result.code).toBe(document.ok ? 0 : 1);
            expect(result.stdout.split('\n').length).toBeGreaterThan(10);
            expect(result.stdout).not.toContain('run.done');
        },
        TEST_TIMEOUT_MS
    );

    test(
        'qscloud list-collections --outputformat json: its collections, on stdout as before',
        async () => {
            const result = await runCli([
                'qscloud',
                'list-collections',
                '--tenanturl',
                'tenant.example.invalid',
                '--apikey',
                'not-a-real-key',
                '--outputformat',
                'json',
            ]);

            expect(result.code).toBe(0);
            expect(result.stdout).toContain('"Fake collection one"');
            expect(result.stdout).not.toContain('run.done');
        },
        TEST_TIMEOUT_MS
    );
});
