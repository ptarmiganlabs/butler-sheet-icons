/**
 * The CLI surface is Butler Sheet Icons' public API (issue #1101), pinned here so that it cannot
 * change by accident.
 *
 * What a user scripts against: the program's own options (`--version`), the commands and their
 * aliases, each command's positional arguments with their defaults and accepted values, each
 * option's flags, environment variable, default, value when given bare (`preset`), accepted values,
 * the options it conflicts with or sets (`conflicts`, `implies`) and whether it must be given, the
 * environment variables read outside the options, and the exit codes. Changing or removing any of
 * it is a major release. Output text, log wording, the `--imagedir` layout and the crash dump are
 * not part of it.
 *
 * The snapshot does not stop a breaking change. It makes one impossible to ship without noticing:
 * the change fails this test until the snapshot is updated (`npm run jest --
 * src/lib/interactive/__tests__/cli-surface.test.js -u`), and the updated snapshot is in the diff
 * for review. How to read that diff, and which commit type it calls for, is in AGENTS.md under
 * "When a commit is authorised".
 *
 * The commands are read from the program the entry point builds, by starting it with a preload
 * that writes the command tree out in place of parsing (`../test-helpers/dump-cli-surface.js`).
 * Not from the command builders: the entry point adds the root's `--version` and the top-level
 * commands itself, and a list of builders kept here would miss the next command it adds.
 *
 * Every attribute is a line of its own, so the diff reads one change per line: a line only added
 * is usually a feature, a line removed or changed is usually breaking. Options, aliases and
 * accepted values are sorted, so declaring them in another order changes nothing here. Positional
 * arguments are not: their order is part of the command line.
 */
import { describe, test, expect, beforeAll } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

import { RUN_EXIT_CODES } from '../../util/run-outcome.js';
import {
    INTERRUPT_EXIT_CODES,
    CLOSED_OUTPUT_EXIT_CODE,
    STDIN_STOP_EXIT_CODE,
} from '../../util/interrupt.js';
import { EXPECTED_FAILURE_EXIT_CODE } from '../../util/errors.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(HERE, '..', '..', '..');
const CLI = join(SRC_DIR, 'butler-sheet-icons.js');
// A file URL, not a path: `--import` resolves its argument as a module specifier, and a Windows
// path (`C:\\...`) would be read as a URL with the scheme `c:`.
const DUMP_PRELOAD = pathToFileURL(join(HERE, '..', 'test-helpers', 'dump-cli-surface.js')).href;

const SPAWN_TIMEOUT_MS = 30000;

/**
 * Environment variables Butler Sheet Icons reads outside the command options. Public, like an
 * option's variable: a script or a container definition may set them. A name added here is
 * pinned in the snapshot from then on.
 *
 * Four are defined by other tools: `NO_COLOR` and `FORCE_COLOR` by the colour conventions, and the
 * two `PUPPETEER_` ones by Puppeteer. They are public all the same, because Butler Sheet Icons
 * honours them, the doc site tells admins to set them, and the Docker image sets
 * `PUPPETEER_EXECUTABLE_PATH` (decided on #1101). The `BSI_` check below cannot notice when the
 * code starts honouring another such variable, so add it here by hand once the docs tell admins
 * to set it.
 */
const ENV_OUTSIDE_OPTIONS = Object.freeze([
    'BSI_ASCII_ONLY',
    'BSI_CRASH_DUMP_CREATE_JSON',
    'BSI_CRASH_DUMP_CREATE_TEXT',
    'BSI_CRASH_DUMP_DIR',
    'BSI_CRASH_DUMP_ENABLE',
    'BSI_CRASH_DUMP_MAX_PER_PROCESS',
    'BSI_LOG_TIMESTAMPS',
    'BSI_NO_INTERACTIVE',
    'BSI_OUTPUT',
    'FORCE_COLOR',
    'NO_COLOR',
    'PUPPETEER_CACHE_DIR',
    'PUPPETEER_EXECUTABLE_PATH',
]);

/**
 * `BSI_` names in shipped code that are not an environment variable a user sets, each with the
 * reason. Kept so that a new name has to be sorted into one list or the other: a variable read
 * straight from `process.env` is invisible to the option walk, and would otherwise escape the
 * snapshot.
 */
const NOT_PUBLIC = Object.freeze({
    BSI_AMBIGUOUS_VIRTUAL_PROXY: 'an error code, not an environment variable',
    BSI_QPS_CALL_STOPPED: 'an error code, not an environment variable',
    BSI_SECRET_KEYS: 'the name of a constant, not an environment variable',
    BSI_APP_VERSION: 'only fills in the crash dump, which is not part of the surface',
    BSI_SUPPRESS_DEPRECATIONS:
        'an undocumented diagnostic that shows Node deprecation warnings again (decided on #1101)',
    BSI_CLOUD_API_KEY: 'a name the log redaction recognises, not a variable BSI reads',
    BSI_CLOUD_TENANT_URL: 'read by the integration tests only',
    BSI_TEST_TIMEOUT: 'read by the integration tests only',
    BSI_DRY_RUN: 'named in a comment only, explaining why --dry-run has no variable',
    BSI_DOCTOR_C_BROWSER_CACHE_DIR: 'named in a comment only, explaining why it does not exist',
    BSI_BROWSER_C: 'a prefix the option variables are built from',
    BSI_BROWSER_C_: 'a prefix the option variables are built from',
    BSI_BROWSER_I_: 'a prefix the option variables are built from',
    BSI_DOCTOR_C: 'a prefix the option variables are built from',
    BSI_QSEOW_CST: 'a prefix the option variables are built from',
    BSI_QSEOW_RSI: 'a prefix the option variables are built from',
});

const BSI_NAME = /\bBSI_[A-Z0-9_]+\b/g;

/**
 * Orders two strings by code point. Not `localeCompare`, which follows the machine's locale: under
 * Danish, `--aa-x` sorts after `--z`, and the snapshot would fail on such a machine with no change
 * to the CLI.
 *
 * @param {string} a - One string.
 * @param {string} b - The other.
 *
 * @returns {number} Negative, zero or positive, as `Array.prototype.sort` expects.
 */
const byCodePoint = (a, b) => {
    if (a === b) {
        return 0;
    }

    return a < b ? -1 : 1;
};

/**
 * @typedef {object} DumpedCommand
 * @property {string} name - The command's name.
 * @property {string[]} aliases - Its other names.
 * @property {object[]} arguments - Its positional arguments, in order.
 * @property {object[]} options - Its options, with the Commander fields the surface is made of.
 * @property {DumpedCommand[]} commands - Its child commands.
 */

/**
 * The program as the entry point builds it, read from a started CLI that writes its command tree
 * out instead of parsing. In a fresh working folder, which is also its home folder, so no `.env`
 * file is loaded and nothing kept in the developer's own home can change a default. And with a
 * near-empty environment, so the developer's own `BSI_*` settings cannot reach it either.
 *
 * @returns {DumpedCommand} The root command, with everything under it.
 *
 * @throws {Error} When the CLI does not start, with what it wrote to stderr.
 */
const readProgram = () => {
    const workDir = mkdtempSync(join(tmpdir(), 'bsi-cli-surface-'));

    try {
        const dumpFile = join(workDir, 'surface.json');
        const result = spawnSync(process.execPath, ['--import', DUMP_PRELOAD, CLI], {
            cwd: workDir,
            env: {
                PATH: process.env.PATH,
                HOME: workDir,
                // Windows needs its system root for a Node process to start cleanly. Its profile
                // folder is where it looks for home, so that is the work folder too.
                ...(process.platform === 'win32'
                    ? {
                          SystemRoot: process.env.SystemRoot,
                          USERPROFILE: workDir,
                          TEMP: process.env.TEMP,
                          TMP: process.env.TMP,
                      }
                    : {}),
                CLI_SURFACE_DUMP: dumpFile,
            },
            encoding: 'utf8',
            timeout: SPAWN_TIMEOUT_MS,
        });

        if (result.status !== 0) {
            throw new Error(
                `The CLI did not start (exit ${result.status}, signal ${result.signal}): ${result.error ?? ''}${result.stderr}`
            );
        }

        return JSON.parse(readFileSync(dumpFile, 'utf8'));
    } finally {
        rmSync(workDir, { recursive: true, force: true });
    }
};

/**
 * Every command in the program, the program itself first, each with the words a user types after
 * the program's name to reach it.
 *
 * @param {DumpedCommand} program - The root command.
 *
 * @returns {Array<{path: string[], command: DumpedCommand}>} The commands, by path.
 */
const everyCommand = (program) => {
    const commands = [];

    const walk = (command, path) => {
        commands.push({ path, command });

        for (const child of command.commands) {
            walk(child, [...path, child.name]);
        }
    };

    walk(program, []);

    return commands.sort((a, b) => byCodePoint(a.path.join(' '), b.path.join(' ')));
};

/**
 * The key an option is sorted on: its first long flag, or its flags when it has none.
 *
 * @param {object} option - The option, as dumped.
 *
 * @returns {string} The sort key.
 */
const optionSortKey = (option) => option.long ?? option.flags;

/**
 * The default and the accepted values of an argument or an option, as surface lines.
 *
 * @param {{defaultValue?: unknown, argChoices?: string[]}} item - The argument or option.
 *
 * @returns {string[]} A `default` line when it has one, then a `choice` line per accepted value.
 */
const defaultAndChoiceLines = (item) => [
    ...(item.defaultValue === undefined
        ? []
        : [`    default ${JSON.stringify(item.defaultValue)}`]),
    ...[...(item.argChoices ?? [])].sort(byCodePoint).map((choice) => `    choice ${choice}`),
];

/**
 * One positional argument as surface lines.
 *
 * @param {object} argument - The argument, as dumped.
 *
 * @returns {string[]} The argument's lines, indented under its command.
 */
const argumentLines = (argument) => [
    `  argument ${argument.name}`,
    ...(argument.required ? ['    required'] : []),
    ...(argument.variadic ? ['    variadic'] : []),
    ...defaultAndChoiceLines(argument),
];

/**
 * One option as surface lines.
 *
 * @param {object} option - The option, as dumped.
 *
 * @returns {string[]} The option's lines, indented under its command.
 */
const optionLines = (option) => {
    const lines = [`  option ${option.flags}`];

    if (option.envVar) {
        lines.push(`    env ${option.envVar}`);
    }

    lines.push(...defaultAndChoiceLines(option));

    // What the option means when it is given without a value, as `--flag` on its own.
    if (option.presetArg !== undefined) {
        lines.push(`    preset ${JSON.stringify(option.presetArg)}`);
    }

    for (const other of [...(option.conflictsWith ?? [])].sort(byCodePoint)) {
        lines.push(`    conflicts ${other}`);
    }

    for (const [other, value] of Object.entries(option.implied ?? {}).sort(([a], [b]) =>
        byCodePoint(a, b)
    )) {
        lines.push(`    implies ${other} ${JSON.stringify(value)}`);
    }

    if (option.mandatory) {
        lines.push('    mandatory');
    }

    if (option.hidden) {
        lines.push('    hidden');
    }

    return lines;
};

/**
 * The program and its commands as surface lines.
 *
 * @param {DumpedCommand} program - The root command.
 *
 * @returns {string} One line per command, alias, argument and option attribute.
 */
const describeCommands = (program) =>
    everyCommand(program)
        .flatMap(({ path, command }) => [
            path.length === 0 ? `program ${command.name}` : `command ${path.join(' ')}`,
            ...[...command.aliases].sort(byCodePoint).map((alias) => `  alias ${alias}`),
            ...command.arguments.flatMap(argumentLines),
            ...[...command.options]
                .sort((a, b) => byCodePoint(optionSortKey(a), optionSortKey(b)))
                .flatMap(optionLines),
        ])
        .join('\n');

/**
 * The exit codes, with the name each is defined under, by code.
 *
 * @returns {string} One line per named exit code.
 */
const describeExitCodes = () =>
    [
        ...Object.entries(RUN_EXIT_CODES).map(([name, code]) => [code, `RUN_EXIT_CODES.${name}`]),
        ...Object.entries(INTERRUPT_EXIT_CODES).map(([name, code]) => [
            code,
            `INTERRUPT_EXIT_CODES.${name}`,
        ]),
        [CLOSED_OUTPUT_EXIT_CODE, 'CLOSED_OUTPUT_EXIT_CODE'],
        [STDIN_STOP_EXIT_CODE, 'STDIN_STOP_EXIT_CODE'],
        [EXPECTED_FAILURE_EXIT_CODE, 'EXPECTED_FAILURE_EXIT_CODE'],
    ]
        .sort(([a, nameA], [b, nameB]) => a - b || byCodePoint(nameA, nameB))
        .map(([code, name]) => `exit ${code} ${name}`)
        .join('\n');

/**
 * Every shipped source file: under `src/`, without the tests and their helpers.
 *
 * @param {string} dir - The directory to walk.
 *
 * @returns {string[]} Absolute paths of the `.js` and `.mjs` files.
 */
const shippedSourceFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);

        if (entry.isDirectory()) {
            return entry.name === '__tests__' || entry.name === 'test-helpers'
                ? []
                : shippedSourceFiles(path);
        }

        return /\.m?js$/.test(entry.name) ? [path] : [];
    });

/**
 * Every shipped source file, as written and with its comments taken out. esbuild drops the
 * comments; a pattern of our own would mistake a `//` inside a string or a regular expression for
 * one.
 *
 * @returns {Array<{file: string, text: string, code: string}>} Each file, relative to `src/`.
 */
const readShippedSources = () =>
    shippedSourceFiles(SRC_DIR).map((path) => {
        const text = readFileSync(path, 'utf8');

        return {
            file: path.slice(SRC_DIR.length + 1),
            text,
            code: esbuild.transformSync(text, { loader: 'js', legalComments: 'none' }).code,
        };
    });

/**
 * Every `BSI_` name the shipped files mention, comments included, with a file each appears in.
 *
 * @param {Array<{file: string, text: string}>} sources - The shipped files.
 *
 * @returns {Map<string, string>} Name to the first file it was found in.
 */
const bsiNamesMentioned = (sources) => {
    const names = new Map();

    for (const { file, text } of sources) {
        for (const [name] of text.matchAll(BSI_NAME)) {
            if (!names.has(name)) {
                names.set(name, file);
            }
        }
    }

    return names;
};

/**
 * The environment variables the command options declare.
 *
 * @param {DumpedCommand} program - The root command.
 *
 * @returns {Set<string>} Their names.
 */
const optionEnvNames = (program) =>
    new Set(
        everyCommand(program).flatMap(({ command }) =>
            command.options.map((option) => option.envVar).filter(Boolean)
        )
    );

let program;
let sources;

beforeAll(() => {
    program = readProgram();
    sources = readShippedSources();
}, SPAWN_TIMEOUT_MS * 2);

describe('the CLI surface (issue #1101)', () => {
    test('the program and every command, with their arguments and options', () => {
        expect(describeCommands(program)).toMatchSnapshot();
    });

    test('environment variables read outside the options', () => {
        expect([...ENV_OUTSIDE_OPTIONS].sort(byCodePoint).join('\n')).toMatchSnapshot();
    });

    test('exit codes', () => {
        expect(describeExitCodes()).toMatchSnapshot();
    });
});

describe('every option variable starts with BSI_ (issue #893)', () => {
    // `browser uninstall-all` read BS_BROWSER_UIA_LOG_LEVEL, missing the I, until 6.0.0. The
    // snapshot pinned that name as faithfully as every other, and the check below looks only for
    // `BSI_` names, so neither noticed. This one does, for every command, the next one added
    // included.
    test('no option declares a variable outside the BSI_ prefix', () => {
        const misnamed = everyCommand(program).flatMap(({ path, command }) =>
            command.options
                .filter((option) => option.envVar && !option.envVar.startsWith('BSI_'))
                .map(
                    (option) =>
                        `${option.envVar} (${[program.name, ...path].join(' ')} ${optionSortKey(option)})`
                )
        );

        expect(misnamed).toEqual([]);
    });
});

describe('every BSI_ name in the shipped code is accounted for', () => {
    // The option walk sees only variables declared with `.env()`. One read straight from
    // `process.env` would escape the snapshot, so every name the code mentions has to be an
    // option's variable, a listed variable, or listed as not public - and this fails until
    // someone decides which.
    test('each is an option variable, a listed variable, or listed as not public', () => {
        const declared = optionEnvNames(program);
        const unsorted = [...bsiNamesMentioned(sources)]
            .filter(
                ([name]) =>
                    !declared.has(name) &&
                    !ENV_OUTSIDE_OPTIONS.includes(name) &&
                    !(name in NOT_PUBLIC)
            )
            .map(([name, file]) => `${name} (in ${file})`);

        expect(unsorted).toEqual([]);
    });

    // In the code, not only in a comment: these names are also explained in comments across
    // several files, so a variable whose read was renamed or deleted would still be "mentioned",
    // and its line would stay in the snapshot after the program stopped honouring it. This shows
    // the name is still in the code; what setting it does is for each variable's own tests.
    test('every listed variable is still in the code, not only in a comment', () => {
        const code = sources.map((source) => source.code).join('\n');
        const gone = ENV_OUTSIDE_OPTIONS.filter((name) => !new RegExp(`\\b${name}\\b`).test(code));

        expect(gone).toEqual([]);
    });

    test('every name listed as not public is still mentioned', () => {
        const mentioned = bsiNamesMentioned(sources);

        expect(Object.keys(NOT_PUBLIC).filter((name) => !mentioned.has(name))).toEqual([]);
    });

    test('a variable an option declares is not also listed', () => {
        const declared = optionEnvNames(program);

        expect(ENV_OUTSIDE_OPTIONS.filter((name) => declared.has(name))).toEqual([]);
        expect(Object.keys(NOT_PUBLIC).filter((name) => declared.has(name))).toEqual([]);
    });

    test('every exclusion says why, so the list cannot become a dumping ground', () => {
        for (const [name, reason] of Object.entries(NOT_PUBLIC)) {
            expect(`${name}: ${reason.length > 20}`).toBe(`${name}: true`);
        }
    });
});
