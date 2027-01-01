import { describe, test, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { buildQseowCommand } from '../../commands/qseow/index.js';
import { everyLeafCommand } from '../command-tree.js';
import { specsFromCommand } from '../option-introspect.js';
import { INTERACTIVE_COMMANDS, NOT_INTERACTIVE, loadWizard } from '../registry.js';
import { isInteractiveOption, INTERACTIVE_OPTION_ATTRIBUTE } from '../interactive-option.js';

const REGISTRY_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'registry.js');
const REGISTERED = Object.keys(INTERACTIVE_COMMANDS);

describe('every command is accounted for', () => {
    // The guard that makes "modular and extensible" a property of the repo
    // rather than a hope: a command added with no wizard fails here until
    // somebody decides which it is.
    test.each(everyLeafCommand().map(({ path }) => [path]))(
        '%s is either registered or explicitly excluded',
        (path) => {
            const registered = path in INTERACTIVE_COMMANDS;
            const excluded = path in NOT_INTERACTIVE;

            expect(`${path}: ${registered || excluded}`).toBe(`${path}: true`);
            expect(registered && excluded).toBe(false);
        }
    );

    test('nothing is registered or excluded that is not a real command', () => {
        const known = new Set(everyLeafCommand().map(({ path }) => path));

        for (const path of [...REGISTERED, ...Object.keys(NOT_INTERACTIVE)]) {
            expect(`${path}: ${known.has(path)}`).toBe(`${path}: true`);
        }
    });

    test('every exclusion says why, so the list cannot become a dumping ground', () => {
        for (const [path, reason] of Object.entries(NOT_INTERACTIVE)) {
            expect(`${path}: ${reason.length > 20}`).toBe(`${path}: true`);
        }
    });
});

describe('-i is offered exactly where a wizard exists', () => {
    // Two failures this rules out, one in each direction. A command advertising
    // -i with no wizard behind it reaches loadWizard() and throws at the moment
    // the user asked for help. A command with a wizard but no -i leaves the
    // wizard reachable only through the `interactive` menu, which is the gap
    // this phase exists to close.
    test.each(everyLeafCommand().map(({ path, command }) => [path, command]))(
        '%s',
        (path, command) => {
            const declaresFlag = command.options.some(isInteractiveOption);
            const registered = path in INTERACTIVE_COMMANDS;

            expect(`${path}: -i=${declaresFlag}`).toBe(`${path}: -i=${registered}`);
        }
    );

    test('the flag is a real short option, not a long one in the short slot', () => {
        // `--log-level, --loglevel` is declared that way and Commander stores
        // the first long form in `.short`, so "has a short flag" is not by
        // itself evidence that -i parses as -i.
        const [{ command }] = everyLeafCommand().filter(({ path }) => path in INTERACTIVE_COMMANDS);
        const flag = command.options.find(isInteractiveOption);

        expect(flag.short).toBe('-i');
        expect(flag.attributeName()).toBe(INTERACTIVE_OPTION_ATTRIBUTE);
    });
});

/**
 * A command's help as the user sees it. `helpInformation()` leaves out what `addHelpText()` adds.
 *
 * @param {import('commander').Command} command - The command.
 *
 * @returns {string} The help output.
 */
const helpOf = (command) => {
    let out = '';
    command.configureOutput({ writeOut: (chunk) => (out += chunk) });
    command.outputHelp();

    return out;
};

describe('the help output ends with how to be asked instead (issue #1104)', () => {
    test.each(everyLeafCommand().map(({ path, command }) => [path, command]))(
        '%s says it only if it has a wizard',
        (path, command) => {
            const lastLine = helpOf(command).trimEnd().split('\n').at(-1).trim();

            expect(`${path}: ${lastLine === `${path} -i`}`).toBe(
                `${path}: ${path in INTERACTIVE_COMMANDS}`
            );
            expect(helpOf(command).includes('To be asked')).toBe(path in INTERACTIVE_COMMANDS);
        }
    );

    test('the command line is the whole one, with the program name, and fits 80 columns', () => {
        const program = new Command('butler-sheet-icons');
        program.addCommand(buildQseowCommand());
        const leaf = program.commands[0].commands.find(
            ({ options }) => options.some(isInteractiveOption) // the one with a wizard
        );
        const added = helpOf(leaf).split('To be asked')[1];

        expect(added).toContain('\n  butler-sheet-icons qseow create-sheet-thumbnails -i\n');
        expect(`To be asked${added}`.split('\n').every((line) => line.length <= 80)).toBe(true);
    });

    // A build can add options to a command that has a wizard, before the help is shown.
    test('an option added later comes before it', () => {
        const [{ command }] = everyLeafCommand().filter(({ path }) => path in INTERACTIVE_COMMANDS);
        command.option('--added-later', 'Added by a build.');
        const help = helpOf(command);

        expect(help).toContain('--added-later');
        expect(help.indexOf('--added-later')).toBeLessThan(help.indexOf('To be asked'));
    });
});

/** What each word in an "advanced options" question stands for. */
const ADVANCED_TOPICS = {
    ports: ['engineport', 'qrsport', 'port', 'qpsport'],
    TLS: ['secure', 'rejectUnauthorized'],
    'virtual proxy': ['prefix'],
    'schema version': ['schemaversion'],
    timeouts: ['pagewait', 'browserPageTimeout'],
    browser: ['browser', 'browserVersion', 'browserExecutablePath', 'browserGpu'],
};

describe('the advanced question names only what is behind it (issue #1011)', () => {
    test.each([['qseow create-sheet-thumbnails'], ['qscloud create-sheet-thumbnails']])(
        '%s',
        async (path) => {
            const wizard = await loadWizard(path);
            const { command } = everyLeafCommand().find((leaf) => leaf.path === path);
            const questions = wizard.refine(specsFromCommand(command), { answers: {} });
            const { message } = questions.find(({ key }) => key === '_advanced');
            const topics = /\(([^)]+)\)/.exec(message)[1].split(', ');

            expect(topics.length).toBeGreaterThan(1);

            for (const topic of topics) {
                const keys = ADVANCED_TOPICS[topic];

                // A word that is not in the list above has nothing behind it that is known.
                expect(`${topic}: ${keys !== undefined}`).toBe(`${topic}: true`);

                for (const key of keys) {
                    const question = questions.find((spec) => spec.key === key);
                    const asked = [true, false].map((answer) =>
                        question?.when?.({ answers: { _advanced: answer } })
                    );

                    expect(`${topic}, ${key}: ${asked}`).toBe(`${topic}, ${key}: true,false`);
                }
            }
        }
    );
});

describe('the registered wizards', () => {
    test.each(REGISTERED.map((path) => [path]))(
        '%s loads and declares what it drives',
        async (path) => {
            const wizard = await loadWizard(path);

            expect(wizard.commandPath).toBe(path);
            expect(wizard.label.length).toBeGreaterThan(5);
            expect(typeof wizard.run).toBe('function');
        }
    );

    test('an unregistered path is refused, naming what is available', async () => {
        // A real leaf command that is deliberately not interactive, so this
        // stays meaningful as wizards are added.
        await expect(loadWizard('browser list-installed')).rejects.toThrow(/Available:/);
    });

    // Every key a wizard can produce must be a real option on its own command.
    // The existing option-name guard in commands.test.js scans only
    // src/lib/{cloud,qseow,browser}, so it never sees these modules - and a
    // wizard emitting `browserversion` would sail straight past it.
    test.each(REGISTERED.map((path) => [path]))(
        '%s produces only keys its command declares',
        async (path) => {
            const wizard = await loadWizard(path);
            const { command } = everyLeafCommand().find((leaf) => leaf.path === path);
            const declared = new Set(command.options.map((option) => option.attributeName()));

            const specs = specsFromCommand(command);
            const refined = wizard.refine ? wizard.refine(specs, { answers: {} }) : specs;

            // Synthetic questions are allowed, but only if finalize maps them
            // onto real keys - which is what the second half checks.
            const emitted = wizard.finalize
                ? Object.keys(
                      wizard.finalize(Object.fromEntries(refined.map((spec) => [spec.key, 'x'])), {
                          specs,
                      })
                  )
                : refined.map((spec) => spec.key);

            for (const key of emitted) {
                // A `_`-prefixed key is allowed without a finalize, because
                // to-cli-options drops those from the bag by itself - the next
                // test is what holds that. Requiring a finalize here would mean
                // writing one that does nothing, purely to satisfy a guard.
                const ok = declared.has(key) || key.startsWith('_');

                expect(`${path} -> ${key}: ${ok}`).toBe(`${path} -> ${key}: true`);
            }
        }
    );

    // `replaces` is how a synthetic question tells the wizard which real
    // options it collects, so that a value already supplied for one of them is
    // reported as asked about rather than as skipped. A typo in it fails
    // silently - the banner simply goes back to claiming the option was
    // skipped and then asking for it, which is issue #1013 - so it is checked
    // the same way the emitted keys are.
    test.each(REGISTERED.map((path) => [path]))(
        '%s only claims to replace options its command declares',
        async (path) => {
            const wizard = await loadWizard(path);
            const { command } = everyLeafCommand().find((leaf) => leaf.path === path);
            const declared = new Set(command.options.map((option) => option.attributeName()));

            const specs = specsFromCommand(command);
            const refined = wizard.refine ? wizard.refine(specs, { answers: {} }) : specs;

            for (const spec of refined) {
                for (const key of spec.replaces ?? []) {
                    expect(`${path} -> replaces ${key}: ${declared.has(key)}`).toBe(
                        `${path} -> replaces ${key}: true`
                    );
                }
            }
        }
    );

    test('synthetic questions are prefixed, so they can never reach the options bag', async () => {
        for (const path of REGISTERED) {
            const wizard = await loadWizard(path);
            const { command } = everyLeafCommand().find((leaf) => leaf.path === path);
            const specs = specsFromCommand(command);
            const declared = new Set(command.options.map((option) => option.attributeName()));
            const refined = wizard.refine ? wizard.refine(specs, { answers: {} }) : specs;

            for (const spec of refined) {
                const isReal = declared.has(spec.key);
                expect(`${path} -> ${spec.key}: ${isReal || spec.key.startsWith('_')}`).toBe(
                    `${path} -> ${spec.key}: true`
                );
            }
        }
    });
});

describe('SEA bundling', () => {
    test('every import specifier is a literal, not a template', () => {
        // A templated import is not statically analysable, so esbuild would not
        // bundle the target. The failure would then appear only inside the
        // packaged binary, on a user's machine, at the moment they chose that
        // wizard - which is exactly the kind of defect that survives every test
        // that runs from source.
        // Comments are stripped first: the module documents the templated form
        // as the thing to avoid, and a scan that could not tell the warning
        // from the mistake would be useless.
        const source = readFileSync(REGISTRY_PATH, 'utf8')
            .replaceAll(/\/\*[\s\S]*?\*\//g, '')
            .replaceAll(/^\s*\/\/.*$/gm, '');

        expect(source).not.toMatch(/import\(\s*`/);
        expect(source).not.toMatch(/import\(\s*[A-Za-z_$]/);

        for (const path of REGISTERED) {
            const file = `${path.split(' ').join('/')}.interactive.js`;
            expect(source).toContain(file);
        }
    });
});

describe('the menu themes itself', () => {
    test('does not fall back to the library default tick', async () => {
        // Regression guard. The menu used to be asked without a theme, so it
        // ticked with @inquirer's U+2714 while every prompt after it used the
        // repo's U+2713 - and, far worse, it never consulted the ASCII symbol
        // set, so it would have mojibaked on exactly the consoles the fallback
        // exists for while the rest of the wizard rendered correctly.
        const { runMenu } = await import('../menu.js');
        const { getSymbols } = await import('../symbols.js');

        // Compared against whatever this host resolves to, not against the
        // Unicode set. is-unicode-supported says no on the windows runner and
        // yes on ubuntu, so pinning either one asserts something about the
        // machine rather than about the menu - which is the mistake this very
        // file exists to guard against, made twice already on this branch.
        const symbols = getSymbols();

        let seenTheme;
        const runtime = {
            write: () => {},
            ask: async (_spec, config) => {
                seenTheme = config.theme;

                return null;
            },
        };

        await runMenu({ runtime });

        expect(seenTheme).toBeDefined();
        expect(seenTheme.prefix.done).toContain(symbols.done);
        expect(seenTheme.icon.cursor).toBe(symbols.cursor);
        // The regression itself: @inquirer's default ticks with U+2714, which
        // is drawn from the emoji font at double width on some terminals and
        // never consults the ASCII fallback.
        expect(seenTheme.prefix.done).not.toContain('✔');
    });
});
