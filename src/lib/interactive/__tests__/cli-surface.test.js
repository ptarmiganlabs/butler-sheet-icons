/**
 * The CLI surface is Butler Sheet Icons' public API (issue #1101), pinned here so that it cannot
 * change by accident.
 *
 * What a user scripts against: the commands and their aliases, each option's flags, environment
 * variable, default, accepted values and whether it must be given, the environment variables read
 * outside the options, and the exit codes. Changing or removing any of it is a major release.
 * Output text, log wording, the `--imagedir` layout and the crash dump are not part of it.
 *
 * The snapshot does not stop a breaking change. It makes one impossible to ship without noticing:
 * the change fails this test until the snapshot is updated (`npm run jest --
 * src/lib/interactive/__tests__/cli-surface.test.js -u`), and the updated snapshot is in the diff
 * for review. How to read that diff, and which commit type it calls for, is in AGENTS.md under
 * "When a commit is authorised".
 *
 * Every attribute is a line of its own, so the diff reads one change per line: a line only added
 * is usually a feature, a line removed or changed is usually breaking. Options, aliases and
 * accepted values are sorted, so declaring them in another order changes nothing here.
 */
import { describe, test, expect } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { everyLeafCommand } from '../command-tree.js';
import { buildInteractiveCommand } from '../interactive-command.js';
import { RUN_EXIT_CODES } from '../../util/run-outcome.js';
import {
    INTERRUPT_EXIT_CODES,
    CLOSED_OUTPUT_EXIT_CODE,
    STDIN_STOP_EXIT_CODE,
} from '../../util/interrupt.js';
import { EXPECTED_FAILURE_EXIT_CODE } from '../../util/errors.js';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Environment variables Butler Sheet Icons reads outside the command options. Public, like an
 * option's variable: a script or a container definition may set them. A name added here is
 * pinned in the snapshot from then on.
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
 * Every command a user can run: the leaf commands the builders declare, and `interactive`, which
 * the entry point adds on its own.
 *
 * @returns {Array<{path: string, command: import('commander').Command}>} The commands, by path.
 */
const everyCommand = () =>
    [...everyLeafCommand(), { path: 'interactive', command: buildInteractiveCommand() }].sort(
        (a, b) => byCodePoint(a.path, b.path)
    );

/**
 * The key an option is sorted on: its first long flag, or its flags when it has none.
 *
 * @param {import('commander').Option} option - The option.
 *
 * @returns {string} The sort key.
 */
const optionSortKey = (option) => option.long ?? option.flags;

/**
 * One option as surface lines.
 *
 * @param {import('commander').Option} option - The option.
 *
 * @returns {string[]} The option's lines, indented under its command.
 */
const optionLines = (option) => {
    const lines = [`  option ${option.flags}`];

    if (option.envVar) {
        lines.push(`    env ${option.envVar}`);
    }

    if (option.defaultValue !== undefined) {
        lines.push(`    default ${JSON.stringify(option.defaultValue)}`);
    }

    for (const choice of [...(option.argChoices ?? [])].sort()) {
        lines.push(`    choice ${choice}`);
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
 * The commands and their options as surface lines.
 *
 * @returns {string} One line per command, alias and option attribute.
 */
const describeCommands = () =>
    everyCommand()
        .flatMap(({ path, command }) => [
            `command ${path}`,
            ...[...command.aliases()].sort().map((alias) => `  alias ${alias}`),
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
 * Every `BSI_` name the shipped code mentions, with a file each appears in.
 *
 * @returns {Map<string, string>} Name to the first file it was found in, relative to `src/`.
 */
const bsiNamesInSource = () => {
    const names = new Map();

    for (const file of shippedSourceFiles(SRC_DIR)) {
        for (const [name] of readFileSync(file, 'utf8').matchAll(/\bBSI_[A-Z0-9_]+\b/g)) {
            if (!names.has(name)) {
                names.set(name, file.slice(SRC_DIR.length + 1));
            }
        }
    }

    return names;
};

/**
 * The environment variables the command options declare.
 *
 * @returns {Set<string>} Their names.
 */
const optionEnvNames = () =>
    new Set(
        everyCommand().flatMap(({ command }) =>
            command.options.map((option) => option.envVar).filter(Boolean)
        )
    );

describe('the CLI surface (issue #1101)', () => {
    test('commands and their options', () => {
        expect(describeCommands()).toMatchSnapshot();
    });

    test('environment variables read outside the options', () => {
        expect([...ENV_OUTSIDE_OPTIONS].sort().join('\n')).toMatchSnapshot();
    });

    test('exit codes', () => {
        expect(describeExitCodes()).toMatchSnapshot();
    });
});

describe('every BSI_ name in the shipped code is accounted for', () => {
    // The option walk sees only variables declared with `.env()`. One read straight from
    // `process.env` would escape the snapshot, so every name the code mentions has to be an
    // option's variable, a listed variable, or listed as not public - and this fails until
    // someone decides which.
    test('each is an option variable, a listed variable, or listed as not public', () => {
        const declared = optionEnvNames();
        const unsorted = [...bsiNamesInSource()]
            .filter(
                ([name]) =>
                    !declared.has(name) &&
                    !ENV_OUTSIDE_OPTIONS.includes(name) &&
                    !(name in NOT_PUBLIC)
            )
            .map(([name, file]) => `${name} (in ${file})`);

        expect(unsorted).toEqual([]);
    });

    test('nothing is listed that the code no longer mentions', () => {
        const mentioned = bsiNamesInSource();
        const stale = [...ENV_OUTSIDE_OPTIONS, ...Object.keys(NOT_PUBLIC)].filter(
            (name) => !mentioned.has(name)
        );

        expect(stale).toEqual([]);
    });

    test('a variable an option declares is not also listed', () => {
        const declared = optionEnvNames();

        expect(ENV_OUTSIDE_OPTIONS.filter((name) => declared.has(name))).toEqual([]);
        expect(Object.keys(NOT_PUBLIC).filter((name) => declared.has(name))).toEqual([]);
    });

    test('every exclusion says why, so the list cannot become a dumping ground', () => {
        for (const [name, reason] of Object.entries(NOT_PUBLIC)) {
            expect(`${name}: ${reason.length > 20}`).toBe(`${name}: true`);
        }
    });
});
