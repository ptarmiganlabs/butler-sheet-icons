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
// outright, with no handler run, and exit 141 is a shell convention. A stop a parent process can
// send on Windows is issue #1258's.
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
 * @param {(child: import('node:child_process').ChildProcess, stderrSoFar: () => string) => void} [options.drive]
 *     Called once the child has started, to signal it or close its stdout.
 *
 * @returns {Promise<{code: number|null, signal: string|null, stdout: string, stderr: string, cwd: string}>}
 *     How it ended.
 */
const runCli = (args, { env = {}, drive } = {}) => {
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
            stdio: ['ignore', 'pipe', 'pipe'],
        });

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
            resolve({ code, signal, stdout, stderr, cwd });
        });

        drive?.(child, () => stderr);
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
        'JSON output: closing stderr, where the log goes, still exits with 141',
        async () => {
            const result = await runCli(json('--appid', 'app-a'), {
                drive: (child) => child.stderr.destroy(),
            });

            expect(result.code).toBe(141);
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
                { appId: 'app-a', name: 'Fake app app-a', sheetCount: 1 },
                { appId: 'app-b', name: 'Fake app app-b', sheetCount: 1 },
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
