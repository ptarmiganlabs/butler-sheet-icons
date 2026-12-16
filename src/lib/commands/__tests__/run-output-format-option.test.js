import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { Command } from 'commander';

import {
    RUN_OUTPUT_FORMATS,
    addRunOutputFormatOption,
    applyRunOutputFormat,
    installRunOutputFormatHook,
    isRunOutputFormatOption,
} from '../run-output-format-option.js';
import { addInteractiveOption } from '../../interactive/interactive-option.js';
import { addDryRunOption } from '../dry-run-option.js';
import { buildQseowCommand } from '../qseow/index.js';
import { buildQscloudCommand } from '../qscloud/index.js';
import { buildDoctorCommand } from '../doctor/index.js';
import { resetJsonRun, isJsonRun } from '../../util/run-report-json.js';

/**
 * Finds a command by its path below a root, e.g. `['qseow', 'create-sheet-thumbnails']`.
 *
 * @param {Command} root - Where to start.
 * @param {string[]} names - The path.
 *
 * @returns {Command} The command.
 */
const find = (root, names) =>
    names.reduce((command, name) => command.commands.find((c) => c.name() === name), root);

/**
 * A root with the real qseow, qscloud and doctor trees under it.
 *
 * @returns {Command} The root.
 */
const realTree = () => {
    const program = new Command().name('butler-sheet-icons');
    program.addCommand(buildQseowCommand());
    program.addCommand(buildQscloudCommand());
    program.addCommand(buildDoctorCommand());

    return program;
};

/**
 * A small run command with the shared options, wired so parsing never exits the test process.
 *
 * @returns {{program: Command, run: Command, action: jest.Mock}} The pieces.
 */
const smallRun = () => {
    const action = jest.fn();
    const program = new Command().name('bsi').exitOverride();
    const group = program.command('qseow').exitOverride();
    const run = group.command('create-sheet-thumbnails').exitOverride().action(action);
    run.configureOutput({ writeErr: () => {}, writeOut: () => {} });
    addRunOutputFormatOption(run, 'BSI_TEST_OUTPUTFORMAT');
    addInteractiveOption(run);
    addDryRunOption(run);

    return { program, run, action };
};

beforeEach(() => {
    resetJsonRun();
});

afterEach(() => {
    resetJsonRun();
    delete process.env.BSI_TEST_OUTPUTFORMAT;
});

describe('--outputformat on the run commands (issue #1090)', () => {
    const RUN_COMMANDS = [
        [['qseow', 'create-sheet-thumbnails'], 'BSI_QSEOW_CST_OUTPUTFORMAT'],
        [['qseow', 'remove-sheet-icons'], 'BSI_QSEOW_RSI_OUTPUTFORMAT'],
        [['qscloud', 'create-sheet-thumbnails'], 'BSI_QSCLOUD_CST_OUTPUTFORMAT'],
        [['qscloud', 'remove-sheet-icons'], 'BSI_QSCLOUD_RSI_OUTPUTFORMAT'],
    ];

    test.each(RUN_COMMANDS)('%j offers text|json, default text, from %s', (path, envName) => {
        const option = find(realTree(), path).options.find(isRunOutputFormatOption);

        expect(option).toBeDefined();
        expect(option.long).toBe('--outputformat');
        expect(option.argChoices).toEqual(RUN_OUTPUT_FORMATS);
        expect(option.defaultValue).toBe('text');
        expect(option.envVar).toBe(envName);
    });

    test('the other two --outputformat options are not the run one', () => {
        // list-collections and doctor check produce one document, not a run with a log; the
        // hook must leave them exactly as they were.
        const tree = realTree();
        const others = [
            find(tree, ['qscloud', 'list-collections']),
            find(tree, ['doctor', 'check']),
        ];

        for (const command of others) {
            expect(command.options.some((o) => o.long === '--outputformat')).toBe(true);
            expect(command.options.some(isRunOutputFormatOption)).toBe(false);
        }
    });
});

describe('applyRunOutputFormat', () => {
    const deps = () => ({ sendLogToStderr: jest.fn(), begin: jest.fn(), toolVersion: '6.0.0' });

    test('json on a run command sends the log to stderr, then starts the JSON run', async () => {
        const { program, run } = smallRun();
        await program.parseAsync(['qseow', 'create-sheet-thumbnails', '--outputformat', 'json'], {
            from: 'user',
        });
        const d = deps();

        expect(applyRunOutputFormat(run, d)).toBe(true);
        expect(d.sendLogToStderr).toHaveBeenCalledTimes(1);
        expect(d.begin).toHaveBeenCalledWith({
            command: 'qseow create-sheet-thumbnails',
            dryRun: false,
            toolVersion: '6.0.0',
        });
        expect(d.sendLogToStderr.mock.invocationCallOrder[0]).toBeLessThan(
            d.begin.mock.invocationCallOrder[0]
        );
    });

    test('records a dry run, so a report that never got a run report still says so', async () => {
        const { program, run } = smallRun();
        await program.parseAsync(
            ['qseow', 'create-sheet-thumbnails', '--outputformat', 'json', '--dry-run'],
            { from: 'user' }
        );
        const d = deps();

        applyRunOutputFormat(run, d);

        expect(d.begin).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
    });

    test('the environment variable switches it on too', async () => {
        process.env.BSI_TEST_OUTPUTFORMAT = 'json';
        const { program, run } = smallRun();
        await program.parseAsync(['qseow', 'create-sheet-thumbnails'], { from: 'user' });
        const d = deps();

        expect(applyRunOutputFormat(run, d)).toBe(true);
    });

    test('text, the default, changes nothing about where output goes', async () => {
        const { program, run } = smallRun();
        await program.parseAsync(['qseow', 'create-sheet-thumbnails'], { from: 'user' });
        const d = deps();

        expect(applyRunOutputFormat(run, d)).toBe(false);
        expect(d.sendLogToStderr).not.toHaveBeenCalled();
        expect(d.begin).not.toHaveBeenCalled();
    });

    test('a command without the run option is left alone, whatever its own option says', () => {
        const other = new Command('list-collections').option('--outputformat <f>', '', 'json');
        other.parse([], { from: 'user' });
        const d = deps();

        expect(applyRunOutputFormat(other, d)).toBe(false);
        expect(d.begin).not.toHaveBeenCalled();
    });

    test('-i together with json is refused as a conflicting option, before anything is switched', async () => {
        const { program, run } = smallRun();
        await program.parseAsync(
            ['qseow', 'create-sheet-thumbnails', '--outputformat', 'json', '-i'],
            { from: 'user' }
        );
        const d = deps();

        let refusal;
        try {
            applyRunOutputFormat(run, d);
        } catch (err) {
            refusal = err;
        }

        expect(refusal?.exitCode).toBe(1);
        expect(refusal?.message).toContain("'--outputformat json' cannot be used with");
        expect(refusal?.message).toContain('--interactive');
        expect(d.sendLogToStderr).not.toHaveBeenCalled();
        expect(d.begin).not.toHaveBeenCalled();
    });

    test('json from the environment is named as the environment variable in the refusal', async () => {
        const { program, run } = smallRun();
        const envName = run.options.find((option) => option.long === '--outputformat')?.envVar;
        const saved = process.env[envName];
        process.env[envName] = 'json';
        try {
            await program.parseAsync(['qseow', 'create-sheet-thumbnails', '-i'], { from: 'user' });
        } finally {
            if (saved === undefined) delete process.env[envName];
            else process.env[envName] = saved;
        }

        let refusal;
        try {
            applyRunOutputFormat(run, deps());
        } catch (err) {
            refusal = err;
        }

        expect(envName).toMatch(/^BSI_/);
        expect(refusal?.exitCode).toBe(1);
        expect(refusal?.message).toContain(`environment variable ${envName}=json`);
        expect(refusal?.message).toContain(`Unset ${envName}`);
        expect(refusal?.message).not.toContain("option '--outputformat json'");
    });

    test('-i with text is not refused', async () => {
        const { program, run } = smallRun();
        await program.parseAsync(
            ['qseow', 'create-sheet-thumbnails', '--outputformat', 'text', '-i'],
            { from: 'user' }
        );

        expect(applyRunOutputFormat(run, deps())).toBe(false);
    });
});

describe('installRunOutputFormatHook', () => {
    test('JSON mode is on before a later root hook - an extension refusal - runs', async () => {
        const { program } = smallRun();
        const sendLogToStderr = jest.fn();
        installRunOutputFormatHook(program, { sendLogToStderr, toolVersion: '6.0.0' });

        // Registered after, as applyExtensions() is in the entry point.
        let seenByLaterHook = null;
        let logRoutedByThen = null;
        program.hook('preAction', () => {
            seenByLaterHook = isJsonRun();
            logRoutedByThen = sendLogToStderr.mock.calls.length;
        });

        await program.parseAsync(['qseow', 'create-sheet-thumbnails', '--outputformat', 'json'], {
            from: 'user',
        });

        expect(seenByLaterHook).toBe(true);
        expect(logRoutedByThen).toBe(1);
    });

    test('does nothing for a run without json', async () => {
        const { program } = smallRun();
        const sendLogToStderr = jest.fn();
        installRunOutputFormatHook(program, { sendLogToStderr, toolVersion: '6.0.0' });

        await program.parseAsync(['qseow', 'create-sheet-thumbnails'], { from: 'user' });

        expect(isJsonRun()).toBe(false);
        expect(sendLogToStderr).not.toHaveBeenCalled();
    });
});
