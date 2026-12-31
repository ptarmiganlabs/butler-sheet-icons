import { describe, test, expect, beforeEach, afterEach, jest, beforeAll } from '@jest/globals';
import { Command, InvalidArgumentError } from 'commander';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QSEOW_SENSE_VERSIONS } from '../../qseow/qseow-selectors.js';
import {
    QSEOW_LOGON_CREDENTIALS,
    CLOUD_LOGON_CREDENTIALS,
} from '../../browser/login-credentials.js';

// Root of the platform code that consumes CLI options, resolved from this file so the
// option-name guard below does not depend on the working directory jest was started in.
const PLATFORM_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const loggerMock = {
    info: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
};

const mockGlobalsPromise = jest.unstable_mockModule('../../../globals.js', () => ({
    getLoggingLevel: jest.fn(() => 'info'),
    setLoggingLevel: jest.fn(),
    logger: loggerMock,
    appVersion: 'test-version',
    sendConsoleLogToStderr: jest.fn(),
}));

const mockQseowPromise = jest.unstable_mockModule('../../qseow/qseow-create-thumbnails.js', () => ({
    qseowCreateThumbnails: jest.fn().mockResolvedValue(true),
}));

const mockQseowRemovePromise = jest.unstable_mockModule(
    '../../qseow/qseow-remove-sheet-icons.js',
    () => ({
        qseowRemoveSheetIcons: jest.fn().mockResolvedValue(true),
    })
);

const mockQscloudCreatePromise = jest.unstable_mockModule(
    '../../cloud/cloud-create-thumbnails.js',
    () => ({
        qscloudCreateThumbnails: jest.fn().mockResolvedValue(true),
    })
);

const mockQscloudCollectionsPromise = jest.unstable_mockModule(
    '../../cloud/cloud-collections.js',
    () => ({
        qscloudListCollections: jest.fn().mockResolvedValue(true),
    })
);

const mockQscloudRemovePromise = jest.unstable_mockModule(
    '../../cloud/cloud-remove-sheet-icons.js',
    () => ({
        qscloudRemoveSheetIcons: jest.fn().mockResolvedValue(true),
    })
);

const mockBrowserInstalledPromise = jest.unstable_mockModule(
    '../../browser/browser-installed.js',
    () => ({
        browserInstalled: jest.fn().mockResolvedValue([]),
    })
);

const mockBrowserInstallPromise = jest.unstable_mockModule(
    '../../browser/browser-install.js',
    () => ({
        browserInstall: jest.fn().mockResolvedValue({ browser: 'chrome', buildId: '123.0.456.78' }),
    })
);

const mockBrowserUninstallPromise = jest.unstable_mockModule(
    '../../browser/browser-uninstall.js',
    () => ({
        browserUninstall: jest.fn().mockResolvedValue(true),
        browserUninstallAll: jest.fn().mockResolvedValue(true),
    })
);

const mockBrowserListAvailablePromise = jest.unstable_mockModule(
    '../../browser/browser-list-available.js',
    () => ({
        browserListAvailable: jest
            .fn()
            .mockResolvedValue([{ browser: 'chrome', version: 'latest' }]),
    })
);

const mockBrowserCheckPromise = jest.unstable_mockModule('../../browser/browser-check.js', () => ({
    browserCheck: jest.fn().mockResolvedValue({ ok: true, findings: [] }),
}));

// Mocked for the same reason its browser sibling is: this file tests how commands are wired, and
// the real worker reaches through the check context into browser-paths.js, which reads `isSea` off
// the globals mock above. That mock carries only what the command layer needs, so importing the
// worker for real fails at link time - a suite-load error, with every test in the file reported as
// failing for a reason that has nothing to do with any of them.
const mockDoctorCheckPromise = jest.unstable_mockModule('../../doctor/doctor-check.js', () => ({
    doctorCheck: jest.fn().mockResolvedValue({ ok: true, findings: [] }),
}));

let logger;
let qseowCreateThumbnails;
let qseowRemoveSheetIcons;
let qscloudCreateThumbnails;
let qscloudListCollections;
let qscloudRemoveSheetIcons;
let browserInstalled;
let browserInstall;
let browserUninstall;
let browserUninstallAll;
let browserListAvailable;
let browserCheck;
let parsePositiveInteger;
let collectPositiveIntegers;
let collectAppIds;
let collectNames;
let buildQseowCommand;
let handleQseowCreateSheetThumbnails;
let handleCloudCreateSheetThumbnails;
let handleCloudListCollections;
let handleCloudRemoveSheetIcons;
let handleQseowRemoveSheetIcons;
let buildQscloudCommand;
let buildBrowserCommand;
let buildDoctorCommand;
let handleBrowserListInstalled;
let handleBrowserUninstall;
let handleBrowserUninstallAll;
let handleBrowserInstall;
let handleBrowserListAvailable;
let buildBrowserInstallCommand;
let buildBrowserUninstallCommand;
let buildBrowserListAvailableCommand;
let handleBrowserCheck;
let buildBrowserCheckCommand;

beforeAll(async () => {
    await Promise.all([
        mockGlobalsPromise,
        mockQseowPromise,
        mockQseowRemovePromise,
        mockQscloudCreatePromise,
        mockQscloudCollectionsPromise,
        mockQscloudRemovePromise,
        mockBrowserInstalledPromise,
        mockBrowserInstallPromise,
        mockBrowserUninstallPromise,
        mockBrowserListAvailablePromise,
        mockBrowserCheckPromise,
        mockDoctorCheckPromise,
    ]);
    ({ logger } = await import('../../../globals.js'));
    ({ qseowCreateThumbnails } = await import('../../qseow/qseow-create-thumbnails.js'));
    ({ qseowRemoveSheetIcons } = await import('../../qseow/qseow-remove-sheet-icons.js'));
    ({ qscloudCreateThumbnails } = await import('../../cloud/cloud-create-thumbnails.js'));
    ({ qscloudListCollections } = await import('../../cloud/cloud-collections.js'));
    ({ qscloudRemoveSheetIcons } = await import('../../cloud/cloud-remove-sheet-icons.js'));
    ({ browserInstalled } = await import('../../browser/browser-installed.js'));
    ({ browserInstall } = await import('../../browser/browser-install.js'));
    ({ browserUninstall, browserUninstallAll } =
        await import('../../browser/browser-uninstall.js'));
    ({ browserListAvailable } = await import('../../browser/browser-list-available.js'));
    ({ parsePositiveInteger, collectPositiveIntegers, collectAppIds, collectNames } =
        await import('../helpers.js'));
    ({ buildQseowCommand, handleQseowCreateSheetThumbnails } = await import('../qseow/index.js'));
    ({ handleQseowRemoveSheetIcons } = await import('../qseow/remove-sheet-icons.js'));
    ({ handleCloudCreateSheetThumbnails } = await import('../qscloud/create-sheet-thumbnails.js'));
    ({ handleCloudListCollections } = await import('../qscloud/list-collections.js'));
    ({ handleCloudRemoveSheetIcons } = await import('../qscloud/remove-sheet-icons.js'));
    ({ buildQscloudCommand } = await import('../qscloud/index.js'));
    ({ buildBrowserCommand } = await import('../browser/index.js'));
    ({ buildDoctorCommand } = await import('../doctor/index.js'));
    ({ handleBrowserListInstalled } = await import('../browser/list-installed.js'));
    ({ handleBrowserUninstall, buildBrowserUninstallCommand } =
        await import('../browser/uninstall.js'));
    ({ handleBrowserUninstallAll } = await import('../browser/uninstall-all.js'));
    ({ handleBrowserInstall, buildBrowserInstallCommand } = await import('../browser/install.js'));
    ({ handleBrowserListAvailable, buildBrowserListAvailableCommand } =
        await import('../browser/list-available.js'));
    ({ browserCheck } = await import('../../browser/browser-check.js'));
    ({ handleBrowserCheck, buildBrowserCheckCommand } = await import('../browser/check.js'));
});

describe('parsePositiveInteger', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('returns trimmed string by default', () => {
        expect(parsePositiveInteger(' 42 ')).toBe('42');
    });

    test('returns numeric value when requested', () => {
        expect(parsePositiveInteger('07', { returnNumber: true, min: 0, max: 10 })).toBe(7);
    });

    test('throws for non-digit input', () => {
        expect(() => parsePositiveInteger('abc')).toThrow(InvalidArgumentError);
    });

    test('enforces configured boundaries', () => {
        expect(() => parsePositiveInteger('1', { min: 2 })).toThrow(InvalidArgumentError);
        expect(() => parsePositiveInteger('10', { max: 5 })).toThrow(InvalidArgumentError);
    });
});

describe('collectPositiveIntegers', () => {
    test('accumulates onto the previous value instead of replacing it', () => {
        const parser = collectPositiveIntegers();
        expect(parser('1')).toEqual(['1']);
        expect(parser('2', ['1'])).toEqual(['1', '2']);
        expect(parser('12', ['1', '2'])).toEqual(['1', '2', '12']);
    });

    test('does not mutate the accumulator it is given', () => {
        const previous = ['1'];
        collectPositiveIntegers()('2', previous);
        expect(previous).toEqual(['1']);
    });

    test('validates each value with the configured message', () => {
        const parser = collectPositiveIntegers({ errorMessage: 'nope' });
        expect(() => parser('abc')).toThrow(InvalidArgumentError);
        expect(() => parser('abc')).toThrow('nope');
    });
});

describe('collectAppIds', () => {
    test('accumulates onto the previous value instead of replacing it', () => {
        // Same trap as collectPositiveIntegers: a variadic option with a parser
        // that ignores the accumulator keeps only the last value.
        expect(collectAppIds('a')).toEqual(['a']);
        expect(collectAppIds('b', ['a'])).toEqual(['a', 'b']);
    });

    test('does not mutate the accumulator it is given', () => {
        const previous = ['a'];
        collectAppIds('b', previous);
        expect(previous).toEqual(['a']);
    });

    test('splits on commas and trims, so both separators behave the same', () => {
        expect(collectAppIds('a,b , c')).toEqual(['a', 'b', 'c']);
    });

    test('drops empty entries, so a set-but-empty value means nothing supplied', () => {
        expect(collectAppIds('')).toEqual([]);
        expect(collectAppIds('   ')).toEqual([]);
        expect(collectAppIds('a,,b')).toEqual(['a', 'b']);
    });
});

/**
 * Drives a single real `Option` instance, taken from a real command builder, through
 * Commander. A bare parent `Command` is used so no action handler fires - the point is
 * to observe exactly what Commander stores for that option, with the option's real
 * variadic declaration and real `argParser` in place.
 *
 * @param {import('commander').Command} command - Command owning the option.
 * @param {string} flag - Long flag to exercise, e.g. `'--exclude-sheet-number'`.
 * @param {string[]} argv - Argument words to parse, excluding the flag itself.
 *
 * @returns {object} The parsed options object.
 */
const parseOptionInIsolation = (command, flag, argv) => {
    const option = command.options.find((opt) => opt.long === flag);
    if (!option) {
        throw new Error(`Option ${flag} not found on command ${command.name()}`);
    }
    const parent = new Command();
    parent.exitOverride();
    parent.addOption(option);
    parent.parse(['node', 'test', flag, ...argv]);
    return parent.opts();
};

/**
 * Resolves the `create-sheet-thumbnails` subcommand for a platform.
 *
 * @param {import('commander').Command} parent - Platform command, e.g. `qseow`.
 *
 * @returns {import('commander').Command} The thumbnail subcommand.
 */
const thumbnailCommand = (parent) =>
    parent.commands.find((cmd) => cmd.name() === 'create-sheet-thumbnails');

describe('--browser-version defaults (issue #878)', () => {
    // Asserted against the declared Option rather than a handler, because that is where the
    // default actually lives. Butler Sheet Icons shipped with `.default('latest')` here and a
    // handler that tried to correct it but never could, and no test covered the value that a
    // real run would end up with - which is why the wrong default went unnoticed until every
    // app in every run started failing.
    const declarations = [
        ['browser install', () => buildBrowserInstallCommand()],
        ['qseow create-sheet-thumbnails', () => thumbnailCommand(buildQseowCommand())],
        ['qscloud create-sheet-thumbnails', () => thumbnailCommand(buildQscloudCommand())],
    ];

    test.each(declarations)('%s defaults to the recommended build', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-version');

        expect(option.defaultValue).toBe('recommended');
    });

    test.each(declarations)('%s still accepts an explicit build id', (_name, build) => {
        const opts = parseOptionInIsolation(build(), '--browser-version', ['151.0.7922.77']);

        expect(opts.browserVersion).toBe('151.0.7922.77');
    });

    // `latest` used to be the default, so it is in existing scripts and scheduled jobs. It has
    // to keep parsing; browser-version.js is what re-points it at the stable channel.
    test.each(declarations)('%s still accepts the legacy "latest" value', (_name, build) => {
        const opts = parseOptionInIsolation(build(), '--browser-version', ['latest']);

        expect(opts.browserVersion).toBe('latest');
    });

    test('browser uninstall requires the build to be named, with no default', () => {
        const option = buildBrowserUninstallCommand().options.find(
            (opt) => opt.long === '--browser-version'
        );

        expect(option.defaultValue).toBeUndefined();
        expect(option.mandatory).toBe(true);
    });

    // Commander checks `envVar in process.env`, so a set-but-empty variable - a bare
    // `BSI_..._BROWSER_VERSION=` line in a systemd unit or docker-compose file - beats
    // `.default()`. On 3.11 the handler normalization absorbed exactly this input; without the
    // argParser it would reach the resolver as an empty string and fail the run (issue #878
    // review).
    const envVars = [
        ['browser install', () => buildBrowserInstallCommand(), 'BSI_BROWSER_I_BROWSER_VERSION'],
        [
            'qseow create-sheet-thumbnails',
            () => thumbnailCommand(buildQseowCommand()),
            'BSI_QSEOW_CST_BROWSER_VERSION',
        ],
        [
            'qscloud create-sheet-thumbnails',
            () => thumbnailCommand(buildQscloudCommand()),
            'BSI_QSCLOUD_CST_BROWSER_VERSION',
        ],
    ];

    test.each(envVars)('%s treats a set-but-empty env var as the default', (_n, build, envVar) => {
        const saved = process.env[envVar];
        process.env[envVar] = '';

        try {
            const option = build().options.find((opt) => opt.long === '--browser-version');
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(option);
            parent.parse(['node', 'test']);

            expect(parent.opts().browserVersion).toBe('recommended');
        } finally {
            if (saved === undefined) {
                delete process.env[envVar];
            } else {
                process.env[envVar] = saved;
            }
        }
    });

    test.each(envVars)('%s still takes a real value from the env var', (_n, build, envVar) => {
        const saved = process.env[envVar];
        process.env[envVar] = '151.0.7922.77';

        try {
            const option = build().options.find((opt) => opt.long === '--browser-version');
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(option);
            parent.parse(['node', 'test']);

            expect(parent.opts().browserVersion).toBe('151.0.7922.77');
        } finally {
            if (saved === undefined) {
                delete process.env[envVar];
            } else {
                process.env[envVar] = saved;
            }
        }
    });

    test.each(declarations)('%s treats an empty command-line value as the default', (_n, build) => {
        const opts = parseOptionInIsolation(build(), '--browser-version', ['']);

        expect(opts.browserVersion).toBe('recommended');
    });
});

describe('--browser-cache-dir (issue #1024)', () => {
    /**
     * The subcommand of `browser` with the given name.
     *
     * @param {string} name - Leaf command name, e.g. `install`.
     *
     * @returns {import('commander').Command} The subcommand.
     */
    const browserCommand = (name) =>
        buildBrowserCommand().commands.find((cmd) => cmd.name() === name);

    // Structural, and asserted against the declarations rather than through a run: this is
    // what stops a later edit from missing one command, or reintroducing a .default() that
    // would make the option always truthy and the PUPPETEER_CACHE_DIR tier unreachable.
    const carriers = [
        ['browser install', () => buildBrowserInstallCommand()],
        ['browser list-installed', () => browserCommand('list-installed')],
        ['browser uninstall', () => buildBrowserUninstallCommand()],
        ['browser uninstall-all', () => browserCommand('uninstall-all')],
        ['browser check', () => browserCommand('check')],
        ['qseow create-sheet-thumbnails', () => thumbnailCommand(buildQseowCommand())],
        ['qscloud create-sheet-thumbnails', () => thumbnailCommand(buildQscloudCommand())],
    ];

    test.each(carriers)('%s carries the option', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-cache-dir');

        expect(option).toBeDefined();
    });

    // One shared name across every command, not the per-command BSI_BROWSER_I_* convention:
    // the browser location is a property of the machine, and the value `browser install`
    // writes to must be the one `create-sheet-thumbnails` reads from.
    test.each(carriers)('%s reads the shared environment variable', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-cache-dir');

        expect(option.envVar).toBe('BSI_BROWSER_CACHE_DIR');
    });

    test.each(carriers)('%s leaves the default to the resolver', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-cache-dir');

        expect(option.defaultValue).toBeUndefined();
    });

    // Commander runs parseArg on values sourced from the environment too, so a validator
    // here would turn `BSI_BROWSER_CACHE_DIR=` into a hard CLI error rather than the no-op
    // that PUPPETEER_EXECUTABLE_PATH="" has always been for Docker users.
    test.each(carriers)('%s accepts a set-but-empty environment variable', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-cache-dir');

        expect(option.parseArg).toBeUndefined();

        const saved = process.env.BSI_BROWSER_CACHE_DIR;
        process.env.BSI_BROWSER_CACHE_DIR = '';

        try {
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(option);

            expect(() => parent.parse(['node', 'test'])).not.toThrow();
            expect(parent.opts().browserCacheDir).toBe('');
        } finally {
            if (saved === undefined) {
                delete process.env.BSI_BROWSER_CACHE_DIR;
            } else {
                process.env.BSI_BROWSER_CACHE_DIR = saved;
            }
        }
    });

    // Both cache paths in browser-list-available.js are handed to canDownload(), which
    // ignores cacheDir entirely. Advertising the option there would be a knob that provably
    // does nothing.
    test('browser list-available deliberately does not carry it', () => {
        const option = browserCommand('list-available').options.find(
            (opt) => opt.long === '--browser-cache-dir'
        );

        expect(option).toBeUndefined();
    });
});

describe('--tenanturl and --host accept a pasted URL (issue #1148)', () => {
    // Every option that names a Sense host, on both platforms. The list is the point:
    // the promise "URL or host" was written into three qscloud descriptions while the
    // tolerance for the URL form lived in the REST client alone, so a value with a
    // scheme passed the pre-flight and then failed on the engine session with
    // `getaddrinfo ENOTFOUND https`.
    const leaf = (parent, name) => parent.commands.find((cmd) => cmd.name() === name);

    const carriers = [
        [
            'qscloud create-sheet-thumbnails',
            '--tenanturl',
            () => thumbnailCommand(buildQscloudCommand()),
        ],
        [
            'qscloud list-collections',
            '--tenanturl',
            () => leaf(buildQscloudCommand(), 'list-collections'),
        ],
        [
            'qscloud remove-sheet-icons',
            '--tenanturl',
            () => leaf(buildQscloudCommand(), 'remove-sheet-icons'),
        ],
        ['qseow create-sheet-thumbnails', '--host', () => thumbnailCommand(buildQseowCommand())],
        [
            'qseow remove-sheet-icons',
            '--host',
            () => leaf(buildQseowCommand(), 'remove-sheet-icons'),
        ],
    ];

    const optionOn = (build, flag) => {
        const option = build().options.find((opt) => opt.long === flag);

        if (!option) {
            throw new Error(`Option ${flag} not found`);
        }

        return option;
    };

    /**
     * Parse one option in isolation with the variable behind it set to `value`.
     *
     * @param {import('commander').Option} option - The option.
     * @param {string} value - What the environment variable holds.
     *
     * @returns {{ opts: object, error: Error|undefined }} The parsed bag, or the error.
     */
    const parseFromEnv = (option, value) => {
        const saved = process.env[option.envVar];
        process.env[option.envVar] = value;

        try {
            const parent = new Command();
            parent.exitOverride().configureOutput({ writeErr: () => {} });
            parent.addOption(option);
            parent.parse(['node', 'test']);

            return { opts: parent.opts(), error: undefined };
        } catch (error) {
            return { opts: undefined, error };
        } finally {
            if (saved === undefined) {
                delete process.env[option.envVar];
            } else {
                process.env[option.envVar] = saved;
            }
        }
    };

    test.each(carriers)('%s normalises %s on the command line', (_name, flag, build) => {
        const option = optionOn(build, flag);
        const parent = new Command();
        parent.exitOverride();
        parent.addOption(option);
        parent.parseOptions([flag, 'https://sense.example.com/']);

        expect(parent.opts()[option.attributeName()]).toBe('sense.example.com');
    });

    // Commander runs parseArg on environment values too, which matters more here than
    // on the command line: the reported run took its tenant url from a .env file.
    test.each(carriers)('%s normalises %s from the environment', (_name, flag, build) => {
        const option = optionOn(build, flag);
        const { opts, error } = parseFromEnv(option, 'https://sense.example.com');

        expect(error).toBeUndefined();
        expect(opts[option.attributeName()]).toBe('sense.example.com');
    });

    // Commander's missing-mandatory check tests for `undefined`, so a variable that is
    // set but empty satisfies it and the run would start against no host at all. The
    // parser is the only thing that can report it, and it names the variable.
    test.each(carriers)(
        '%s refuses a set-but-empty %s variable, naming it',
        (_name, flag, build) => {
            const option = optionOn(build, flag);
            const { error } = parseFromEnv(option, '');

            expect(error).toBeDefined();
            expect(error.code).toBe('commander.invalidArgument');
            expect(error.message).toContain(`from env '${option.envVar}'`);
            expect(error.message).toContain('Enter the host');
        }
    );

    // The description is the promise; the parser is what keeps it. Both platforms, not
    // only the one whose option is built by the factory - the QSEoW twin once had the
    // parser without the promise, so its help and the generated doc-site table said
    // "IP/FQDN" while the doc page said a URL works.
    test.each(carriers)('%s says in its help text that a URL is accepted', (_name, flag, build) => {
        expect(optionOn(build, flag).description).toContain('https://');
    });
});

describe('--rejectUnauthorized help text', () => {
    // It used to say "Ignore warnings when ...", which is what false does, so somebody who
    // followed it got the opposite of what they asked for.
    test.each(['create-sheet-thumbnails', 'remove-sheet-icons'])(
        'qseow %s says what true does, and then what false does',
        (name) => {
            const option = buildQseowCommand()
                .commands.find((cmd) => cmd.name() === name)
                .options.find((opt) => opt.long === '--rejectUnauthorized');

            expect(option.description).toMatch(
                /^Refuse to connect if .* With false, any certificate is accepted\.$/
            );
            expect(option.defaultValue).toBe(false);
        }
    );
});

describe('--sense-version choices', () => {
    test('takes auto, its default, or a release from the shared QSEoW version list', () => {
        const option = thumbnailCommand(buildQseowCommand()).options.find(
            (opt) => opt.long === '--sense-version'
        );

        // `auto` first: the interactive mode opens its list on the first entry.
        expect(option.argChoices).toEqual(['auto', ...QSEOW_SENSE_VERSIONS]);
        expect(option.defaultValue).toBe('auto');
    });

    test.each(['auto', '2025-Nov', '2026-May', '2026-Nov'])(
        'accepts %s explicitly',
        (senseVersion) => {
            const opts = parseOptionInIsolation(
                thumbnailCommand(buildQseowCommand()),
                '--sense-version',
                [senseVersion]
            );

            expect(opts.senseVersion).toBe(senseVersion);
        }
    );
});

describe('--browser choices', () => {
    // Chrome is the only value any command accepts, on every command that has the option.
    // The launch path speaks the Chrome DevTools Protocol and passes a Chromium-only argument
    // list, so anything else would fail somewhere the operator could not interpret it.
    test.each([
        ['qseow', () => thumbnailCommand(buildQseowCommand())],
        ['qscloud', () => thumbnailCommand(buildQscloudCommand())],
        ['browser install', () => buildBrowserInstallCommand()],
        ['browser uninstall', () => buildBrowserUninstallCommand()],
        ['browser list-available', () => buildBrowserListAvailableCommand()],
    ])('%s offers chrome only', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser');

        expect(option.argChoices).toEqual(['chrome']);
    });
});

describe('--includesheetpart choices (issue #891)', () => {
    test('qseow accepts 1, 2, 3 and 4', () => {
        const cmd = thumbnailCommand(buildQseowCommand());

        for (const value of ['1', '2', '3', '4']) {
            const opts = parseOptionInIsolation(cmd, '--includesheetpart', [value]);
            expect(opts.includesheetpart).toBe(value);
        }
    });

    test('qseow rejects values outside 1-4', () => {
        const cmd = thumbnailCommand(buildQseowCommand());

        for (const value of ['0', '5', '9', 'abc']) {
            expect(() => parseOptionInIsolation(cmd, '--includesheetpart', [value])).toThrow(
                /allowed choices/i
            );
        }
    });

    test('qseow argChoices lists the valid values', () => {
        const option = thumbnailCommand(buildQseowCommand()).options.find(
            (opt) => opt.long === '--includesheetpart'
        );

        expect(option.argChoices).toEqual(['1', '2', '3', '4']);
    });

    test('qscloud accepts 1, 2 and 4', () => {
        const cmd = thumbnailCommand(buildQscloudCommand());

        for (const value of ['1', '2', '4']) {
            const opts = parseOptionInIsolation(cmd, '--includesheetpart', [value]);
            expect(opts.includesheetpart).toBe(value);
        }
    });

    test('qscloud rejects value 3, which is unused on Cloud', () => {
        const cmd = thumbnailCommand(buildQscloudCommand());

        expect(() => parseOptionInIsolation(cmd, '--includesheetpart', ['3'])).toThrow(
            /allowed choices/i
        );
    });

    test('qscloud rejects other invalid values', () => {
        const cmd = thumbnailCommand(buildQscloudCommand());

        for (const value of ['0', '5', '9', 'abc']) {
            expect(() => parseOptionInIsolation(cmd, '--includesheetpart', [value])).toThrow(
                /allowed choices/i
            );
        }
    });

    test('qscloud argChoices lists the valid values', () => {
        const option = thumbnailCommand(buildQscloudCommand()).options.find(
            (opt) => opt.long === '--includesheetpart'
        );

        expect(option.argChoices).toEqual(['1', '2', '4']);
    });

    test('qscloud --includesheetpart error comes from choices, not a custom argParser', () => {
        // .choices() overwrites parseArg in Commander, so a custom argParser declared before
        // .choices() never runs. The dead parser was removed; verify the error message is the
        // choices validator's, not the old "must be a non-negative integer" message.
        const cmd = thumbnailCommand(buildQscloudCommand());
        const parse = () => parseOptionInIsolation(cmd, '--includesheetpart', ['abc']);

        expect(parse).toThrow(/allowed choices/i);
        expect(parse).not.toThrow(/non-negative integer/i);
    });

    // The environment variable is how this option is set in practice: the CI workflow, the
    // documented docker examples and any scheduled job all use BSI_..._INCLUDE_SHEET_PART rather
    // than passing the flag. Commander runs the same parseArg for env values as for argv, but via
    // a separate listener and with a different message, so argv coverage alone would not notice
    // the env path losing its validation.
    const envCases = [
        ['qseow', () => buildQseowCommand(), 'BSI_QSEOW_CST_INCLUDE_SHEET_PART', '3'],
        ['qscloud', () => buildQscloudCommand(), 'BSI_QSCLOUD_CST_INCLUDE_SHEET_PART', '4'],
    ];

    /**
     * Parses `--includesheetpart` with only an environment variable set, restoring the previous
     * value afterwards so the variable cannot leak into other tests.
     *
     * @param {() => import('commander').Command} build - Builds the platform command.
     * @param {string} envVar - Environment variable backing the option.
     * @param {string} value - Value to place in the environment variable.
     *
     * @returns {object} The parsed options object.
     */
    const parseFromEnv = (build, envVar, value) => {
        const saved = process.env[envVar];
        process.env[envVar] = value;

        try {
            const option = thumbnailCommand(build()).options.find(
                (opt) => opt.long === '--includesheetpart'
            );
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(option);
            parent.parse(['node', 'test']);

            return parent.opts();
        } finally {
            if (saved === undefined) {
                delete process.env[envVar];
            } else {
                process.env[envVar] = saved;
            }
        }
    };

    test.each(envCases)('%s accepts a valid value from the env var', (_n, build, envVar, valid) => {
        expect(parseFromEnv(build, envVar, valid).includesheetpart).toBe(valid);
    });

    test.each(envCases)('%s rejects an invalid value from the env var', (_n, build, envVar) => {
        // Asserted on "from env" as well as the choices text, so this cannot pass by accidentally
        // exercising the command-line path: Commander words the two messages differently.
        expect(() => parseFromEnv(build, envVar, '9')).toThrow(/allowed choices/i);
        expect(() => parseFromEnv(build, envVar, '9')).toThrow(
            new RegExp(`value '9' from env '${envVar}' is invalid`)
        );
    });

    test('qscloud rejects 3 from the env var, the value only QSEoW supports', () => {
        expect(() =>
            parseFromEnv(() => buildQscloudCommand(), 'BSI_QSCLOUD_CST_INCLUDE_SHEET_PART', '3')
        ).toThrow(/allowed choices/i);
    });
});

describe('variadic sheet-number options collect into arrays', () => {
    // A variadic option that also has an argParser takes Commander's parser branch, not
    // its array-collecting branch. A parser ignoring the accumulator leaves the option a
    // bare string - and the consumers all use `.includes()`, which on a string means
    // substring matching. `--exclude-sheet-number 12` then also excludes sheets 1 and 2.
    const cases = [
        ['qseow', () => buildQseowCommand(), 'excludeSheetNumber', '--exclude-sheet-number'],
        ['qseow', () => buildQseowCommand(), 'blurSheetNumber', '--blur-sheet-number'],
        ['qscloud', () => buildQscloudCommand(), 'excludeSheetNumber', '--exclude-sheet-number'],
        ['qscloud', () => buildQscloudCommand(), 'blurSheetNumber', '--blur-sheet-number'],
    ];

    describe.each(cases)('%s %s', (platform, build, optionKey, flag) => {
        /**
         * Resolves the `create-sheet-thumbnails` subcommand for the platform under test.
         *
         * @returns {import('commander').Command} The subcommand carrying the sheet-number options.
         */
        const subcommand = () =>
            build().commands.find((cmd) => cmd.name() === 'create-sheet-thumbnails');

        test('keeps every value when several are supplied', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ['1', '2', '12']);
            expect(opts[optionKey]).toEqual(['1', '2', '12']);
        });

        test('yields a one-element array for a single value', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ['12']);
            expect(opts[optionKey]).toEqual(['12']);
        });

        test('does not substring-match other sheet numbers', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ['12']);
            // The regression this guards: as the string '12' both of these were true.
            expect(opts[optionKey].includes('1')).toBe(false);
            expect(opts[optionKey].includes('2')).toBe(false);
            expect(opts[optionKey].includes('12')).toBe(true);
        });

        test('still rejects a non-integer value', () => {
            expect(() => parseOptionInIsolation(subcommand(), flag, ['abc'])).toThrow(
                /must be a non-negative integer/i
            );
        });
    });
});

describe('--appid accepts several apps (issue #895)', () => {
    // Processing several named apps in one run was not expressible, even though
    // everything downstream is already list-shaped: the workers build an array and
    // runOverApps() dedupes it. The limitation was purely in the option declaration.
    const cases = [
        ['qseow', () => buildQseowCommand(), 'create-sheet-thumbnails', 'BSI_QSEOW_CST_APP_ID'],
        [
            'qscloud',
            () => buildQscloudCommand(),
            'create-sheet-thumbnails',
            'BSI_QSCLOUD_CST_APP_ID',
        ],
        ['qscloud', () => buildQscloudCommand(), 'remove-sheet-icons', 'BSI_QSCLOUD_RSI_APPID'],
        ['qseow', () => buildQseowCommand(), 'remove-sheet-icons', 'BSI_QSEOW_RSI_APP_ID'],
    ];

    describe.each(cases)('%s %s', (platform, build, leaf, envVar) => {
        /**
         * Resolves the subcommand under test.
         *
         * @returns {import('commander').Command} The subcommand carrying --appid.
         */
        const subcommand = () => build().commands.find((cmd) => cmd.name() === leaf);

        /**
         * Parses with no `--appid` on the command line, so the env var is the only source.
         *
         * `parseOptionInIsolation` always prepends the flag, which for a variadic option
         * with nothing after it is `argument missing` rather than "not supplied".
         *
         * @returns {object} The parsed options object.
         */
        const parseEnvOnly = () => {
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(subcommand().options.find((opt) => opt.long === '--appid'));
            parent.parse(['node', 'test']);

            return parent.opts();
        };

        afterEach(() => {
            delete process.env[envVar];
        });

        test('keeps every id when several are supplied', () => {
            const opts = parseOptionInIsolation(subcommand(), '--appid', ['a', 'b', 'c']);
            expect(opts.appid).toEqual(['a', 'b', 'c']);
        });

        test('yields a one-element array for a single id, as before', () => {
            const opts = parseOptionInIsolation(subcommand(), '--appid', ['a']);
            expect(opts.appid).toEqual(['a']);
        });

        test('splits a comma-separated value', () => {
            const opts = parseOptionInIsolation(subcommand(), '--appid', ['a,b,c']);
            expect(opts.appid).toEqual(['a', 'b', 'c']);
        });

        test('tolerates spaces around the commas', () => {
            const opts = parseOptionInIsolation(subcommand(), '--appid', ['a, b , c']);
            expect(opts.appid).toEqual(['a', 'b', 'c']);
        });

        test('splits a comma-separated environment variable', () => {
            // Commander wraps an env-var value in a one-element array without
            // splitting it, so without the parser this is one app whose id
            // contains commas. Every option here has an .env() binding, so this
            // path is first-class.
            process.env[envVar] = 'a,b,c';
            expect(parseEnvOnly().appid).toEqual(['a', 'b', 'c']);
        });

        test('treats a set-but-empty environment variable as nothing supplied', () => {
            // This repo has been bitten by set-but-empty before: Commander lets a
            // bare `BSI_..._APP_ID=` line in a unit file beat .default().
            process.env[envVar] = '';
            expect(parseEnvOnly().appid).toEqual([]);
        });

        test('lets the command line win over the environment variable', () => {
            process.env[envVar] = 'from-env';
            const opts = parseOptionInIsolation(subcommand(), '--appid', ['from-cli']);
            expect(opts.appid).toEqual(['from-cli']);
        });
    });
});

describe('collectNames', () => {
    test('accumulates names as they were given, commas and all', () => {
        expect(collectNames('Nightly thumbnails')).toEqual(['Nightly thumbnails']);
        expect(collectNames('a,b', ['c'])).toEqual(['c', 'a,b']);
    });

    test('drops a blank value', () => {
        expect(collectNames('')).toEqual([]);
        expect(collectNames('  ', ['a'])).toEqual(['a']);
    });
});

describe('--qliksensetag and --collectionid accept several values (issue #1093)', () => {
    const QSEOW = ['qseow', () => buildQseowCommand(), '--qliksensetag', 'qliksensetag'];
    const CLOUD = ['qscloud', () => buildQscloudCommand(), '--collectionid', 'collectionid'];

    const cases = [
        [...QSEOW, 'create-sheet-thumbnails', 'BSI_QSEOW_CST_QLIKSENSE_TAG'],
        [...QSEOW, 'remove-sheet-icons', 'BSI_QSEOW_RSI_QLIKSENSE_TAG'],
        [...CLOUD, 'create-sheet-thumbnails', 'BSI_QSCLOUD_CST_COLLECTION_ID'],
        [...CLOUD, 'remove-sheet-icons', 'BSI_QSCLOUD_RSI_COLLECTIONID'],
    ];

    describe.each(cases)('%s', (_platform, build, flag, key, leaf, envVar) => {
        // What a comma means for a tag is only known once the server has been asked, so a tag
        // keeps it. An id never has one.
        const splits = key === 'collectionid';

        /**
         * Parses a command line that holds nothing but this option.
         *
         * @param {string[]} [argv] - The words, the flag included.
         *
         * @returns {unknown} The option's value.
         */
        const parse = (argv = []) => {
            const command = build().commands.find((cmd) => cmd.name() === leaf);
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(command.options.find((opt) => opt.long === flag));
            parent.parse(['node', 'test', ...argv]);

            return parent.opts()[key];
        };

        beforeEach(() => {
            delete process.env[envVar];
        });

        afterEach(() => {
            delete process.env[envVar];
        });

        test(`${leaf}: reads ${envVar}`, () => {
            process.env[envVar] = 'x';
            expect(parse()).toEqual(['x']);
        });

        test(`${leaf}: nothing supplied is still an empty string`, () => {
            expect(parse()).toBe('');
        });

        test(`${leaf}: one value, one with a space, and several`, () => {
            expect(parse([flag, 'a'])).toEqual(['a']);
            expect(parse([flag, 'Nightly thumbnails'])).toEqual(['Nightly thumbnails']);
            expect(parse([flag, 'a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
        });

        test(`${leaf}: given twice, both count`, () => {
            expect(parse([flag, 'a', flag, 'b'])).toEqual(['a', 'b']);
        });

        test(`${leaf}: a value with a comma, from both places`, () => {
            const expected = splits ? ['a', 'b'] : ['a,b'];
            expect(parse([flag, 'a,b'])).toEqual(expected);
            process.env[envVar] = 'a,b';
            expect(parse()).toEqual(expected);
        });

        test(`${leaf}: blank values are nothing at all`, () => {
            expect(parse([flag, ''])).toEqual([]);
            expect(parse([flag, '', 'a'])).toEqual(['a']);
            process.env[envVar] = '';
            expect(parse()).toEqual([]);
            process.env[envVar] = '  ';
            expect(parse()).toEqual([]);
        });

        test(`${leaf}: the command line wins over the environment`, () => {
            process.env[envVar] = 'from-env';
            expect(parse([flag, 'from-cli'])).toEqual(['from-cli']);
        });
    });
});

describe('sheet-tag options accept several tags on both platforms', () => {
    // --blur-sheet-tag was declared `<value>` while its --exclude-sheet-tag sibling was
    // `<value...>`. A scalar option stops after one value, so a second tag was parsed as a
    // positional argument and Commander aborted with `too many arguments` before the action
    // handler ran - on qscloud that meant the "not supported" warning never printed. See #840.
    const cases = [
        ['qseow', () => buildQseowCommand(), 'excludeSheetTag', '--exclude-sheet-tag'],
        ['qseow', () => buildQseowCommand(), 'blurSheetTag', '--blur-sheet-tag'],
        ['qscloud', () => buildQscloudCommand(), 'excludeSheetTag', '--exclude-sheet-tag'],
        ['qscloud', () => buildQscloudCommand(), 'blurSheetTag', '--blur-sheet-tag'],
    ];

    describe.each(cases)('%s %s', (platform, build, optionKey, flag) => {
        /**
         * Resolves the `create-sheet-thumbnails` subcommand for the platform under test.
         *
         * @returns {import('commander').Command} The subcommand carrying the sheet-tag options.
         */
        const subcommand = () =>
            build().commands.find((cmd) => cmd.name() === 'create-sheet-thumbnails');

        test('keeps every tag when several are supplied', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ['Secret', 'Draft']);
            expect(opts[optionKey]).toEqual(['Secret', 'Draft']);
        });

        test('yields a one-element array for a single tag', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ['Secret']);
            expect(opts[optionKey]).toEqual(['Secret']);
        });

        test('keeps a tag name containing spaces and punctuation intact', () => {
            const opts = parseOptionInIsolation(subcommand(), flag, ["Q1'25 R&D"]);
            expect(opts[optionKey]).toEqual(["Q1'25 R&D"]);
        });
    });
});

describe('qseow command', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        qseowCreateThumbnails.mockResolvedValue(true);
        // clearAllMocks() drops the resolved value the module mock was created with, so a
        // handler awaiting this would otherwise see undefined and report failure.
        qseowRemoveSheetIcons.mockResolvedValue(true);
    });

    test('registers create-sheet-thumbnails subcommand', () => {
        const qseow = buildQseowCommand();
        expect(qseow.name()).toBe('qseow');
        expect(qseow.commands.map((cmd) => cmd.name())).toContain('create-sheet-thumbnails');
    });

    test('registers remove-sheet-icons subcommand, matching the cloud twin', () => {
        // The worker has existed and been unit-tested all along; nothing reached it from the
        // CLI, so QSEoW administrators had no supported way to undo a thumbnail run while
        // Cloud administrators did (#894, #911).
        const qseow = buildQseowCommand();
        expect(qseow.commands.map((cmd) => cmd.name())).toContain('remove-sheet-icons');
    });

    test('remove-sheet-icons carries the remove-sheet-thumbnails alias, like the cloud twin', () => {
        const remove = buildQseowCommand().commands.find(
            (cmd) => cmd.name() === 'remove-sheet-icons'
        );

        expect(remove.aliases()).toContain('remove-sheet-thumbnails');
    });

    test('remove-sheet-icons declares no browser or web-UI logon options', () => {
        // Removing an icon clears a property over the engine session, so nothing on this path
        // drives a browser. Declaring the rendering and logon options anyway would invite an
        // operator to set credentials that are never read.
        const remove = buildQseowCommand().commands.find(
            (cmd) => cmd.name() === 'remove-sheet-icons'
        );
        const declared = remove.options.map((opt) => opt.long);

        expect(declared).toEqual(
            expect.not.arrayContaining([
                '--logonuserid',
                '--logonpwd',
                '--logonuserdir',
                '--headless',
                '--pagewait',
                '--imagedir',
                '--contentlibrary',
                '--includesheetpart',
                '--browser',
                '--sense-version',
            ])
        );
    });

    test('remove-sheet-icons declares --dry-run, like the cloud twin', () => {
        // The reset step of the demo pipeline (#1000) and the most destructive
        // command on this platform: it must be able to say what it would do.
        const remove = buildQseowCommand().commands.find(
            (cmd) => cmd.name() === 'remove-sheet-icons'
        );

        expect(remove.options.map((opt) => opt.long)).toContain('--dry-run');
    });

    test('invokes qseowRemoveSheetIcons with the options as given', async () => {
        const options = { host: 'sense.example.com', appid: ['abc'] };

        await handleQseowRemoveSheetIcons(options, {});

        expect(qseowRemoveSheetIcons).toHaveBeenCalledWith(
            expect.objectContaining({ host: 'sense.example.com', appid: ['abc'] }),
            {}
        );
    });

    test('logs errors from qseowRemoveSheetIcons under its own prefix', async () => {
        qseowRemoveSheetIcons.mockRejectedValueOnce(new Error('boom'));

        await handleQseowRemoveSheetIcons({}, {});

        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('QSEOW MAIN 2'));
    });

    test('invokes qseowCreateThumbnails with the options as given', async () => {
        // The handler used to re-derive a browser version here. It could never fire - Commander
        // had already applied the option default - so the default now lives in exactly one
        // place, the option declaration, where the tests above assert it.
        const options = { browser: 'chrome', browserVersion: 'recommended', appid: 'abc' };
        /**
         * Stub of a Commander command whose `name()` always returns `'qseow'`.
         *
         * @returns {string} The constant `'qseow'`.
         */
        const nameFn = () => 'qseow';
        const command = { name: nameFn };

        await handleQseowCreateSheetThumbnails(options, command);

        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ browserVersion: 'recommended', appid: 'abc' }),
            command
        );
    });

    test('logs errors from qseowCreateThumbnails', async () => {
        qseowCreateThumbnails.mockRejectedValueOnce(new Error('boom'));

        await handleQseowCreateSheetThumbnails({ browser: 'chrome', browserVersion: '1' }, {});

        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('QSEOW MAIN 1'));
    });
});

describe('qscloud commands', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        qscloudCreateThumbnails.mockResolvedValue(true);
        qscloudListCollections.mockResolvedValue(true);
        qscloudRemoveSheetIcons.mockResolvedValue(true);
    });

    test('buildQscloudCommand wires expected subcommands', () => {
        const cloud = buildQscloudCommand();
        expect(cloud.commands.map((cmd) => cmd.name())).toEqual(
            expect.arrayContaining([
                'create-sheet-thumbnails',
                'list-collections',
                'remove-sheet-icons',
            ])
        );
    });

    test('create-sheet-thumbnails passes the options through unchanged', async () => {
        const options = {
            browser: 'chrome',
            browserVersion: 'recommended',
            tenanturl: 'https://tenant',
            apikey: 'key',
        };

        await handleCloudCreateSheetThumbnails(options, {});

        expect(qscloudCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ browserVersion: 'recommended', tenanturl: 'https://tenant' }),
            {}
        );
    });

    test('create-sheet-thumbnails logs errors from worker', async () => {
        qscloudCreateThumbnails.mockRejectedValueOnce(new Error('nope'));

        await handleCloudCreateSheetThumbnails(
            { browser: 'chrome', browserVersion: '1', tenanturl: 't', apikey: 'a' },
            {}
        );

        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('CLOUD MAIN 3'));
    });

    test('list-collections forwards options', async () => {
        const options = { tenanturl: 'https://tenant', apikey: 'abc', outputformat: 'json' };

        await handleCloudListCollections(options, {});

        expect(qscloudListCollections).toHaveBeenCalledWith(options, {});
    });

    test('remove-sheet-icons forwards options', async () => {
        const options = { tenanturl: 'https://tenant', apikey: 'abc', appid: '123' };

        await handleCloudRemoveSheetIcons(options, {});

        expect(qscloudRemoveSheetIcons).toHaveBeenCalledWith(options, {});
    });
});

describe('browser commands', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('buildBrowserCommand registers expected subcommands', () => {
        const browser = buildBrowserCommand();
        expect(browser.commands.map((cmd) => cmd.name())).toEqual(
            expect.arrayContaining([
                'list-installed',
                'uninstall',
                'uninstall-all',
                'install',
                'list-available',
                'check',
            ])
        );
    });

    test('list-installed delegates to browserInstalled', async () => {
        const options = { loglevel: 'debug' };

        await handleBrowserListInstalled(options, {});

        expect(browserInstalled).toHaveBeenCalledWith(options, {});
    });

    test('uninstall delegates to browserUninstall', async () => {
        const options = { browser: 'chrome', browserVersion: '123' };

        await handleBrowserUninstall(options, {});

        expect(browserUninstall).toHaveBeenCalledWith(options, {});
    });

    test('uninstall-all delegates to browserUninstallAll', async () => {
        const options = { loglevel: 'info' };

        await handleBrowserUninstallAll(options, {});

        expect(browserUninstallAll).toHaveBeenCalledWith(options, {});
    });

    test('list-available delegates to browserListAvailable and logs errors', async () => {
        const options = { browser: 'chrome', channel: 'stable' };

        await handleBrowserListAvailable(options, {});
        expect(browserListAvailable).toHaveBeenCalledWith(options, {});

        browserListAvailable.mockRejectedValueOnce(new Error('bad'));
        await handleBrowserListAvailable(options, {});

        // The handler used to log the same failure three times, prefixed "BROWSER MAIN 10",
        // including a full stack trace. browserListAvailable has already explained the cause by
        // this point, so the handler now adds one line and puts the stack at debug (issue #785).
        const errors = logger.error.mock.calls.map((call) => String(call[0]));
        expect(errors).toContain('Could not list available browsers.');
        expect(errors.join('\n')).not.toContain('BROWSER MAIN 10');
        expect(errors.join('\n')).not.toContain('at ');
    });

    describe('check', () => {
        test('delegates to browserCheck', async () => {
            const options = { browser: 'chrome', browserVersion: 'recommended' };

            await handleBrowserCheck(options, {});

            expect(browserCheck).toHaveBeenCalledWith(options);
        });

        // §7.4. `browser check` is meant to be a gate in a deployment script on the Sense server,
        // so the outcome has to reach the shell. `process.exitCode`, never `process.exit()`: the
        // latter would cut winston off mid-flush and lose the report that explains the exit code.
        test('a healthy machine leaves the exit code alone', async () => {
            browserCheck.mockResolvedValueOnce({ ok: true, findings: [] });

            await handleBrowserCheck({}, {});

            expect(process.exitCode).toBeUndefined();
        });

        test('a failing check exits 1', async () => {
            browserCheck.mockResolvedValueOnce({ ok: false, findings: [] });

            await handleBrowserCheck({}, {});

            expect(process.exitCode).toBe(1);
        });

        test('a thrown check exits 1 rather than reporting success', async () => {
            browserCheck.mockRejectedValueOnce(new Error('bad'));

            await handleBrowserCheck({}, {});

            expect(process.exitCode).toBe(1);
        });

        test('carries the options a real run would use', () => {
            // A doctor that reports OK under different settings than the real run is worse than
            // no doctor. Every option here changes which browser a thumbnail run would pick, or
            // how it would be started.
            const declared = buildBrowserCheckCommand().options.map((opt) => opt.long);

            expect(declared).toEqual(
                expect.arrayContaining([
                    '--browser',
                    '--browser-version',
                    '--browser-cache-dir',
                    '--browser-executable-path',
                    '--headless',
                    '--skip-launch',
                ])
            );
        });

        test('--skip-launch is stored under skipLaunch and defaults to false', () => {
            const option = buildBrowserCheckCommand().options.find(
                (opt) => opt.long === '--skip-launch'
            );

            expect(option.attributeName()).toBe('skipLaunch');
            expect(option.defaultValue).toBe(false);
        });

        test('bare --skip-launch still turns it on', () => {
            const opts = parseOptionInIsolation(buildBrowserCheckCommand(), '--skip-launch', []);

            expect(opts.skipLaunch).toBe(true);
        });

        // The trap this closes: as a no-argument flag, Commander set skipLaunch on the mere
        // PRESENCE of the environment variable and never read its value, so
        // BSI_BROWSER_C_SKIP_LAUNCH=false turned skip-launch ON. The deployment gate then exited 0
        // having never started a browser - the most valuable part of the check - and the generated
        // doc table, which lists the variable with default `false`, invites exactly that line.
        test.each([
            ['false', false],
            ['FALSE', false],
            ['0', false],
            ['no', false],
            ['', false],
            ['true', true],
            ['1', true],
            ['yes', true],
        ])('BSI_BROWSER_C_SKIP_LAUNCH=%s parses to %s', (value, expected) => {
            const saved = process.env.BSI_BROWSER_C_SKIP_LAUNCH;
            process.env.BSI_BROWSER_C_SKIP_LAUNCH = value;

            try {
                const command = buildBrowserCheckCommand();
                command.exitOverride();
                command.parse([], { from: 'user' });

                expect(command.opts().skipLaunch).toBe(expected);
            } finally {
                if (saved === undefined) {
                    delete process.env.BSI_BROWSER_C_SKIP_LAUNCH;
                } else {
                    process.env.BSI_BROWSER_C_SKIP_LAUNCH = saved;
                }
            }
        });

        // A stray word after the flag used to be swallowed as its value and quietly parsed to
        // false, so `browser check --skip-launch oops` ran the full check with the flag the
        // operator typed silently discarded - and no diagnostic. As a bare flag Commander's arity
        // check caught that; making the argument optional removed it, so the parser has to.
        test.each(['oops', 'maybe', 'yes-please'])(
            '--skip-launch %s is refused rather than silently ignored',
            (value) => {
                // Commander converts an argParser's InvalidArgumentError into its own
                // CommanderError, so the assertion is on the message the operator sees.
                expect(() =>
                    parseOptionInIsolation(buildBrowserCheckCommand(), '--skip-launch', [value])
                ).toThrow(/is not a true\/false value/);
            }
        );

        test('--headless reads the same vocabulary as --skip-launch', () => {
            // Two boolean options on one command accepted different words: `--headless off` ran
            // headless while `--skip-launch off` worked. The doc page recommends `--headless` for
            // exactly the case a silent coercion to headless would hide.
            for (const [value, expected] of [
                ['false', false],
                ['FALSE', false],
                ['off', false],
                ['no', false],
                ['0', false],
                ['true', true],
                ['on', true],
            ]) {
                const opts = parseOptionInIsolation(buildBrowserCheckCommand(), '--headless', [
                    value,
                ]);

                expect({ value, headless: opts.headless }).toEqual({ value, headless: expected });
            }
        });

        test('--headless rejects a value it cannot interpret', () => {
            expect(() =>
                parseOptionInIsolation(buildBrowserCheckCommand(), '--headless', ['maybe'])
            ).toThrow(/is not a true\/false value/);
        });

        test('an empty BSI_BROWSER_C_HEADLESS means unset, not headed', () => {
            // Empty means "unset" everywhere else in this codebase, and --headless defaults to
            // true - so a bare `BSI_BROWSER_C_HEADLESS=` line must leave it headless rather than
            // flipping it.
            const saved = process.env.BSI_BROWSER_C_HEADLESS;
            process.env.BSI_BROWSER_C_HEADLESS = '';

            try {
                const command = buildBrowserCheckCommand();
                command.exitOverride();
                command.parse([], { from: 'user' });

                expect(command.opts().headless).toBe(true);
            } finally {
                if (saved === undefined) {
                    delete process.env.BSI_BROWSER_C_HEADLESS;
                } else {
                    process.env.BSI_BROWSER_C_HEADLESS = saved;
                }
            }
        });

        test('--skip-launch false on the command line means do not skip', () => {
            const opts = parseOptionInIsolation(buildBrowserCheckCommand(), '--skip-launch', [
                'false',
            ]);

            expect(opts.skipLaunch).toBe(false);
        });

        test('offers no wizard flag, matching the interactive registry', () => {
            // registry.test.js asserts the other direction; this is the half that fails inside
            // this file if -i is ever added without a wizard behind it.
            const flags = buildBrowserCheckCommand().options.map((opt) => opt.short);

            expect(flags).not.toContain('-i');
        });
    });

    test.each([
        ['chrome', 'recommended'],
        ['chrome', 'stable'],
        ['chrome', '114.0.5735.133'],
    ])('install delegates %s %s to browserInstall unchanged', async (browser, browserVersion) => {
        // The handler used to rewrite browserVersion when it was empty. That could not happen
        // from the CLI, because Commander had already applied the option default - so the branch
        // that mapped chrome to "stable" was unreachable, and these tests were the only thing
        // exercising it. Interpreting the version now happens in one place, browser-version.js.
        const options = { browser, browserVersion };

        await handleBrowserInstall(options, {});

        expect(options.browserVersion).toBe(browserVersion);
        expect(browserInstall).toHaveBeenCalledWith(options, {});
    });

    test('install logs errors from browserInstall', async () => {
        browserInstall.mockRejectedValueOnce(new Error('installation failed'));

        await handleBrowserInstall({ browser: 'chrome', browserVersion: 'stable' }, {});

        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('BROWSER MAIN 9'));
    });

    test('install handles null options gracefully', async () => {
        // Reports failure rather than throwing. It used to resolve undefined, which the
        // caller could not distinguish from success.
        //
        // The handler is a pure delegator now, so the rejection comes from browserInstall - which
        // really does reject a nullish options object; see browser_install_offline.test.js.
        browserInstall.mockRejectedValueOnce(
            new Error('Missing required options: "browser" and "browserVersion"')
        );

        await expect(handleBrowserInstall(null)).resolves.toBe(false);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('BROWSER MAIN 9'));
    });

    test('install delegates with command parameter', async () => {
        const options = { browser: 'chrome', browserVersion: 'latest', loglevel: 'debug' };
        /**
         * Stub of a Commander command whose `name()` always returns `'browser'`.
         *
         * @returns {string} The constant `'browser'`.
         */
        const nameFn = () => 'browser';
        const command = { name: nameFn };

        await handleBrowserInstall(options, command);

        expect(browserInstall).toHaveBeenCalledWith(options, command);
    });
});

describe('exit code reflects whether the command succeeded', () => {
    // process.exitCode is global to the worker, and a stray 1 left behind here would make
    // Jest itself report failure. Every test restores it.
    let originalExitCode;

    beforeEach(() => {
        jest.clearAllMocks();
        originalExitCode = process.exitCode;
        process.exitCode = undefined;
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
    });

    test('leaves the exit code alone when the command succeeds', async () => {
        qscloudCreateThumbnails.mockResolvedValue(true);

        await handleCloudCreateSheetThumbnails({ browser: 'chrome' }, {});

        expect(process.exitCode).toBeUndefined();
    });

    test('sets exit code 1 when the command reports failure', async () => {
        // The whole point of the change: a run in which nothing worked used to exit 0, so
        // no scheduler or CI job could tell it apart from a clean run.
        qscloudCreateThumbnails.mockResolvedValue(false);

        await handleCloudCreateSheetThumbnails({ browser: 'chrome' }, {});

        expect(process.exitCode).toBe(1);
    });

    test('sets exit code 1 when the command throws', async () => {
        qscloudCreateThumbnails.mockRejectedValue(new Error('tenant unreachable'));

        await handleCloudCreateSheetThumbnails({ browser: 'chrome' }, {});

        expect(process.exitCode).toBe(1);
    });

    test('does not let a command failure escape as an unhandled rejection', async () => {
        // Throwing on out of the handler would reach the process-level unhandledRejection
        // handler, which writes a crash dump - the wrong response to an unreachable server.
        qscloudCreateThumbnails.mockRejectedValue(new Error('tenant unreachable'));

        await expect(handleCloudCreateSheetThumbnails({ browser: 'chrome' }, {})).resolves.toBe(
            false
        );
    });

    test('applies to the QSEoW command too', async () => {
        qseowCreateThumbnails.mockResolvedValue(false);

        await handleQseowCreateSheetThumbnails({ browser: 'chrome' }, {});

        expect(process.exitCode).toBe(1);
    });

    test('applies to the cloud remove-sheet-icons command too', async () => {
        qscloudRemoveSheetIcons.mockResolvedValue(false);

        await handleCloudRemoveSheetIcons({}, {});

        expect(process.exitCode).toBe(1);
    });

    test('applies to the qseow remove-sheet-icons command too', async () => {
        qseowRemoveSheetIcons.mockResolvedValue(false);

        await handleQseowRemoveSheetIcons({}, {});

        expect(process.exitCode).toBe(1);
    });
});

describe('option keys match the property names the code reads (issue #890)', () => {
    /**
     * Every command that declares the log-level option, resolved from its real builder.
     *
     * @returns {Array<[string, import('commander').Command]>} Name/command pairs.
     */
    /**
     * Finds a subcommand by name.
     *
     * @param {import('commander').Command} parent - Platform command, e.g. `qseow`.
     * @param {string} name - Subcommand name.
     *
     * @returns {import('commander').Command|undefined} The subcommand, if present.
     */
    const sub = (parent, name) => parent.commands.find((cmd) => cmd.name() === name);

    // Lazy thunks: test.each() is evaluated when the describe block is built, which happens
    // before beforeAll() has resolved the dynamic imports.
    const EVERY_COMMAND = [
        [
            'qseow create-sheet-thumbnails',
            () => sub(buildQseowCommand(), 'create-sheet-thumbnails'),
        ],
        [
            'qscloud create-sheet-thumbnails',
            () => sub(buildQscloudCommand(), 'create-sheet-thumbnails'),
        ],
        ['qscloud list-collections', () => sub(buildQscloudCommand(), 'list-collections')],
        ['qscloud remove-sheet-icons', () => sub(buildQscloudCommand(), 'remove-sheet-icons')],
        ['qseow remove-sheet-icons', () => sub(buildQseowCommand(), 'remove-sheet-icons')],
        ['browser install', () => sub(buildBrowserCommand(), 'install')],
        ['browser list-available', () => sub(buildBrowserCommand(), 'list-available')],
        ['browser list-installed', () => sub(buildBrowserCommand(), 'list-installed')],
        ['browser uninstall', () => sub(buildBrowserCommand(), 'uninstall')],
        ['browser uninstall-all', () => sub(buildBrowserCommand(), 'uninstall-all')],
        ['browser check', () => sub(buildBrowserCommand(), 'check')],
    ];

    /**
     * Finds the log-level option on a command, whichever slot Commander put it in.
     *
     * @param {import('commander').Command} command - Command to search.
     *
     * @returns {import('commander').Option|undefined} The option, if declared.
     */
    const logLevelOption = (command) =>
        command.options.find((opt) => opt.long === '--loglevel' || opt.short === '--loglevel');

    describe('--browser-gpu (issue #1235)', () => {
        // Every command that starts a browser, with one machine-scoped variable between them: the
        // two diagnostics must start the browser exactly as the run they predict does.
        const GPU_COMMANDS = [
            [
                'qseow create-sheet-thumbnails',
                () =>
                    buildQseowCommand().commands.find(
                        (cmd) => cmd.name() === 'create-sheet-thumbnails'
                    ),
            ],
            [
                'qscloud create-sheet-thumbnails',
                () =>
                    buildQscloudCommand().commands.find(
                        (cmd) => cmd.name() === 'create-sheet-thumbnails'
                    ),
            ],
            [
                'browser check',
                () => buildBrowserCommand().commands.find((c) => c.name() === 'check'),
            ],
            ['doctor check', () => buildDoctorCommand().commands.find((c) => c.name() === 'check')],
        ];

        /**
         * The declared `--browser-gpu` option of a command.
         *
         * @param {Function} build - Builds the leaf command.
         *
         * @returns {import('commander').Option} The declared option.
         */
        const gpuOption = (build) => build().options.find((opt) => opt.long === '--browser-gpu');

        /**
         * Parse `--browser-gpu` in isolation, from argv words and a `BSI_BROWSER_GPU` value.
         *
         * @param {Function} build - Builds the leaf command.
         * @param {string[]} argv - Words after the program name.
         * @param {string} [envValue] - What the variable holds; unset when omitted.
         *
         * @returns {{ value: unknown, error: Error|undefined }} The parsed value, or the error.
         */
        const parseGpu = (build, argv, envValue) => {
            const option = gpuOption(build);
            const saved = process.env.BSI_BROWSER_GPU;

            if (envValue === undefined) {
                delete process.env.BSI_BROWSER_GPU;
            } else {
                process.env.BSI_BROWSER_GPU = envValue;
            }

            try {
                const parent = new Command();
                parent.exitOverride().configureOutput({ writeErr: () => {} });
                parent.addOption(option);
                parent.parse(['node', 'test', ...argv]);

                return { value: parent.opts().browserGpu, error: undefined };
            } catch (error) {
                return { value: undefined, error };
            } finally {
                if (saved === undefined) {
                    delete process.env.BSI_BROWSER_GPU;
                } else {
                    process.env.BSI_BROWSER_GPU = saved;
                }
            }
        };

        test.each(GPU_COMMANDS)(
            '%s stores it under browserGpu, read from BSI_BROWSER_GPU',
            (_name, build) => {
                const option = gpuOption(build);

                expect(option.attributeName()).toBe('browserGpu');
                expect(option.envVar).toBe('BSI_BROWSER_GPU');
            }
        );

        test.each(GPU_COMMANDS)('%s leaves it off by default', (_name, build) => {
            // The boolean false, so the `=== true` reads in the launch code see a real value.
            expect(parseGpu(build, []).value).toBe(false);
        });

        test.each(GPU_COMMANDS)('%s takes a bare flag as true', (_name, build) => {
            expect(parseGpu(build, ['--browser-gpu']).value).toBe(true);
        });

        test.each(GPU_COMMANDS)('%s takes an explicit false as false', (_name, build) => {
            expect(parseGpu(build, ['--browser-gpu', 'false']).value).toBe(false);
        });

        // Declared as a bare flag, the variable's mere presence would have turned it on.
        test.each(
            GPU_COMMANDS.flatMap(([name, build]) =>
                ['false', '0', 'off', 'no', ''].map((value) => [
                    name,
                    JSON.stringify(value),
                    build,
                    value,
                ])
            )
        )('%s reads %s from the environment as off', (_name, _label, build, value) => {
            expect(parseGpu(build, [], value).value).toBe(false);
        });

        test.each(GPU_COMMANDS)('%s reads "true" from the environment as on', (_name, build) => {
            expect(parseGpu(build, [], 'true').value).toBe(true);
        });

        test.each(GPU_COMMANDS)('%s refuses a value that is not true or false', (_name, build) => {
            const { error } = parseGpu(build, [], 'oops');

            expect(error).toBeDefined();
            expect(error.code).toBe('commander.invalidArgument');
        });
    });

    describe('--skip-login', () => {
        // Both platforms' create-sheet-thumbnails commands, which share one declaration.
        const SKIP_LOGIN_COMMANDS = [
            ['qseow', () => buildQseowCommand(), 'BSI_QSEOW_CST_SKIP_LOGIN'],
            ['qscloud', () => buildQscloudCommand(), 'BSI_QSCLOUD_CST_SKIP_LOGIN'],
        ];

        /**
         * The declared create-sheet-thumbnails command, taken from the real command builder.
         *
         * @param {Function} build - Builds the platform's root command.
         *
         * @returns {import('commander').Command} The leaf command.
         */
        const createCommand = (build) =>
            build().commands.find((cmd) => cmd.name() === 'create-sheet-thumbnails');

        /**
         * The declared `--skip-login` option.
         *
         * @param {Function} build - Builds the platform's root command.
         *
         * @returns {import('commander').Option} The declared option.
         */
        const skipLoginOption = (build) =>
            createCommand(build).options.find((opt) => opt.long === '--skip-login');

        /**
         * Parse `--skip-login` in isolation, from argv words and an environment value.
         *
         * @param {Function} build - Builds the platform's root command.
         * @param {string[]} argv - Words after the program name.
         * @param {string} [envValue] - What the environment variable holds; unset when omitted.
         *
         * @returns {{ value: unknown, error: Error|undefined }} The parsed value, or the error.
         */
        const parseSkipLogin = (build, argv, envValue) => {
            const option = skipLoginOption(build);
            const saved = process.env[option.envVar];

            if (envValue === undefined) {
                delete process.env[option.envVar];
            } else {
                process.env[option.envVar] = envValue;
            }

            try {
                const parent = new Command();
                parent.exitOverride().configureOutput({ writeErr: () => {} });
                parent.addOption(option);
                parent.parse(['node', 'test', ...argv]);

                return { value: parent.opts().skipLogin, error: undefined };
            } catch (error) {
                return { value: undefined, error };
            } finally {
                if (saved === undefined) {
                    delete process.env[option.envVar];
                } else {
                    process.env[option.envVar] = saved;
                }
            }
        };

        test.each(SKIP_LOGIN_COMMANDS)(
            '%s stores it under skipLogin, which is what the session code reads',
            (_name, build) => {
                // The bug in #890: the flag was read as `options.skiplogin`, which Commander never
                // sets, so the skip branch was unreachable and login was always attempted. Asserted
                // against the real declared Option rather than a hand-built options object - a mock
                // would happily carry whichever spelling the test author chose.
                expect(skipLoginOption(build).attributeName()).toBe('skipLogin');
            }
        );

        test.each(SKIP_LOGIN_COMMANDS)('%s reads it from %s', (_name, build, envVar) => {
            expect(skipLoginOption(build).envVar).toBe(envVar);
        });

        test.each(SKIP_LOGIN_COMMANDS)(
            '%s defaults it to false rather than undefined',
            (_n, build) => {
                expect(parseSkipLogin(build, []).value).toBe(false);
            }
        );

        test.each(SKIP_LOGIN_COMMANDS)('%s takes a bare flag as true', (_name, build) => {
            // A real boolean, so the `=== true` checks in the session code are right.
            expect(parseSkipLogin(build, ['--skip-login']).value).toBe(true);
        });

        test.each(SKIP_LOGIN_COMMANDS)('%s takes an explicit false as false', (_name, build) => {
            expect(parseSkipLogin(build, ['--skip-login', 'false']).value).toBe(false);
        });

        // Declared as a bare flag, Commander set it from the mere presence of the variable, so
        // BSI_QSCLOUD_CST_SKIP_LOGIN=false turned skip-login on.
        test.each(
            SKIP_LOGIN_COMMANDS.flatMap(([name, build]) =>
                ['false', '0', 'off', 'no', ''].map((value) => [
                    name,
                    JSON.stringify(value),
                    build,
                    value,
                ])
            )
        )('%s reads %s from the environment as off', (_name, _label, build, value) => {
            expect(parseSkipLogin(build, [], value).value).toBe(false);
        });

        test.each(SKIP_LOGIN_COMMANDS)(
            '%s reads "true" from the environment as on',
            (_n, build) => {
                expect(parseSkipLogin(build, [], 'true').value).toBe(true);
            }
        );

        test.each(SKIP_LOGIN_COMMANDS)(
            '%s refuses a value that is not true or false',
            (_n, build) => {
                const { error } = parseSkipLogin(build, [], 'oops');

                expect(error).toBeDefined();
                expect(error.code).toBe('commander.invalidArgument');
            }
        );

        // Required only without --skip-login, which Commander cannot express, so the worker
        // checks it - see checkLoginCredentials().
        test.each([
            ['qseow', () => buildQseowCommand(), QSEOW_LOGON_CREDENTIALS],
            ['qscloud', () => buildQscloudCommand(), CLOUD_LOGON_CREDENTIALS],
        ])('%s does not make the logon credentials mandatory', (_name, build, credentials) => {
            const options = createCommand(build).options;

            for (const { flag } of credentials) {
                expect(options.find((opt) => opt.long === flag).mandatory).toBe(false);
            }
        });

        // The credential lists name each flag's variable in their messages, so a value left in
        // a shared .env can be found. Those names must be the ones the options really read.
        test.each([
            ['qseow', () => buildQseowCommand(), QSEOW_LOGON_CREDENTIALS],
            ['qscloud', () => buildQscloudCommand(), CLOUD_LOGON_CREDENTIALS],
        ])('%s credential list matches the declared options', (_name, build, credentials) => {
            const options = createCommand(build).options;

            for (const { key, flag, envVar } of credentials) {
                const option = options.find((opt) => opt.long === flag);

                expect(option).toBeDefined();
                expect(option.attributeName()).toBe(key);
                expect(option.envVar).toBe(envVar);
            }
        });
    });

    describe('--change-app-owner and --change-app-owner-wait (issue #1209)', () => {
        // QSEoW only: on Qlik Cloud the owner change did not make public sheets updatable.
        const CHANGE_OWNER_COMMANDS = [
            ['qseow', () => buildQseowCommand(), 'BSI_QSEOW_CST_CHANGE_APP_OWNER'],
        ];

        /**
         * One declared option of a create-sheet-thumbnails command.
         *
         * @param {Function} build - Builds the platform's root command.
         * @param {string} long - The option's long flag.
         *
         * @returns {import('commander').Option} The declared option.
         */
        const declared = (build, long) =>
            build()
                .commands.find((cmd) => cmd.name() === 'create-sheet-thumbnails')
                .options.find((opt) => opt.long === long);

        /**
         * Parse one declared option in isolation, from argv words and an environment value.
         *
         * @param {Function} build - Builds the platform's root command.
         * @param {string} long - The option's long flag.
         * @param {string[]} argv - Words after the program name.
         * @param {string} [envValue] - What the environment variable holds; unset when omitted.
         *
         * @returns {{ value: unknown, error: Error|undefined }} The parsed value, or the error.
         */
        const parse = (build, long, argv, envValue) => {
            const option = declared(build, long);
            const saved = process.env[option.envVar];

            if (envValue === undefined) {
                delete process.env[option.envVar];
            } else {
                process.env[option.envVar] = envValue;
            }

            try {
                const parent = new Command();
                parent.exitOverride().configureOutput({ writeErr: () => {} });
                parent.addOption(option);
                parent.parse(['node', 'test', ...argv]);

                return { value: parent.opts()[option.attributeName()], error: undefined };
            } catch (error) {
                return { value: undefined, error };
            } finally {
                if (saved === undefined) {
                    delete process.env[option.envVar];
                } else {
                    process.env[option.envVar] = saved;
                }
            }
        };

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s stores the switch under changeAppOwner and the wait under changeAppOwnerWait',
            (_name, build) => {
                expect(declared(build, '--change-app-owner').attributeName()).toBe(
                    'changeAppOwner'
                );
                expect(declared(build, '--change-app-owner-wait').attributeName()).toBe(
                    'changeAppOwnerWait'
                );
            }
        );

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s reads them from %s and its _WAIT twin',
            (_n, build, envVar) => {
                expect(declared(build, '--change-app-owner').envVar).toBe(envVar);
                expect(declared(build, '--change-app-owner-wait').envVar).toBe(`${envVar}_WAIT`);
            }
        );

        test.each(CHANGE_OWNER_COMMANDS)('%s leaves owners alone unless asked', (_n, build) => {
            expect(parse(build, '--change-app-owner', []).value).toBe(false);
        });

        test.each(CHANGE_OWNER_COMMANDS)('%s takes a bare flag as true', (_n, build) => {
            expect(parse(build, '--change-app-owner', ['--change-app-owner']).value).toBe(true);
        });

        // The switch changes who owns the apps, so the bare-flag trap #890's fix closed for
        // --skip-login - the variable's mere presence turning it on - must not reopen here.
        test.each(
            CHANGE_OWNER_COMMANDS.flatMap(([name, build]) =>
                ['false', '0', 'off', 'no', ''].map((value) => [
                    name,
                    JSON.stringify(value),
                    build,
                    value,
                ])
            )
        )('%s reads %s from the environment as off', (_name, _label, build, value) => {
            expect(parse(build, '--change-app-owner', [], value).value).toBe(false);
        });

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s reads "true" from the environment as on',
            (_n, build) => {
                expect(parse(build, '--change-app-owner', [], 'true').value).toBe(true);
            }
        );

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s refuses a switch value that is not a boolean',
            (_n, build) => {
                const { error } = parse(build, '--change-app-owner', [], 'oops');

                expect(error?.code).toBe('commander.invalidArgument');
            }
        );

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s waits 3 seconds by default, as a number',
            (_n, build) => {
                expect(parse(build, '--change-app-owner-wait', []).value).toBe(3);
            }
        );

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s parses a supplied wait to a number, from either source',
            (_n, build) => {
                // A number whatever its source, unlike --pagewait, whose supplied value stays a
                // string: the wait is multiplied into milliseconds.
                expect(
                    parse(build, '--change-app-owner-wait', ['--change-app-owner-wait', '10']).value
                ).toBe(10);
                expect(parse(build, '--change-app-owner-wait', [], '0').value).toBe(0);
                expect(parse(build, '--change-app-owner-wait', [], '300').value).toBe(300);
            }
        );

        test.each(
            CHANGE_OWNER_COMMANDS.flatMap(([name, build]) =>
                ['301', '3000', '-1', '2.5', 'soon'].map((value) => [name, value, build])
            )
        )('%s refuses a wait of %s', (_name, value, build) => {
            const { error } = parse(build, '--change-app-owner-wait', [
                '--change-app-owner-wait',
                value,
            ]);

            expect(error?.code).toBe('commander.invalidArgument');
            expect(error?.message).toContain('from 0 to 300');
        });

        test.each(CHANGE_OWNER_COMMANDS)(
            '%s makes neither option mandatory, so the wizard asks them behind its Advanced gate',
            (_n, build) => {
                expect(declared(build, '--change-app-owner').mandatory).toBe(false);
                expect(declared(build, '--change-app-owner-wait').mandatory).toBe(false);
            }
        );

        // Left out on purpose, not forgotten: making the browser login user a shared-space app's
        // owner did not give BSI `update` on the app's public sheets, so the change only moved
        // someone's app for nothing. Adding it back is a decision for #1209, not a twin fix.
        test('qscloud declares neither option', () => {
            expect(declared(buildQscloudCommand, '--change-app-owner')).toBeUndefined();
            expect(declared(buildQscloudCommand, '--change-app-owner-wait')).toBeUndefined();
        });
    });

    describe('the log-level option', () => {
        // Declared `--log-level, --loglevel <level>`. Commander takes the *second* long form as
        // the attribute name, so this stores `loglevel` - the spelling ~40 reads already use.
        // With the forms the other way round it stored `logLevel`, and twelve handlers each
        // carried an alias shim to bridge the gap. A handler added without the shim silently
        // called setLoggingLevel(undefined).
        test.each(EVERY_COMMAND)('%s stores it as loglevel', (_name, build) => {
            const option = logLevelOption(build());

            expect(option).toBeDefined();
            expect(option.attributeName()).toBe('loglevel');
        });

        test.each(EVERY_COMMAND)('%s accepts both spellings', (_name, build) => {
            const option = logLevelOption(build());

            for (const spelling of ['--loglevel', '--log-level']) {
                const parent = new Command();
                parent.exitOverride();
                parent.addOption(option);
                parent.parse(['node', 'test', spelling, 'debug']);

                expect(parent.opts().loglevel).toBe('debug');
            }
        });

        test('no command stores it under logLevel any more', () => {
            // The shims are gone, so a command that reverted to the old flag order would leave
            // every downstream `options.loglevel` read undefined.
            const wrong = EVERY_COMMAND.filter(([, build]) =>
                build().options.some((opt) => opt.attributeName() === 'logLevel')
            );

            expect(wrong.map(([name]) => name)).toEqual([]);
        });
    });

    describe('every option the platform code reads is actually declared', () => {
        // The guard #890 asked for. Both bugs it catches were invisible to every other kind of
        // test: a hand-built options object in a unit test carries whichever spelling its author
        // chose, so it agrees with the reader and the mismatch never surfaces.
        //
        // Scoped to src/lib/{cloud,qseow,browser,doctor} because those consume CLI options
        // directly. Deliberately no allowlist - it currently passes with none, and an allowlist is
        // where a rule like this rots.
        const optionReads = () => {
            const files = [];
            const walkDir = (dir) => {
                for (const entry of readdirSync(dir, { withFileTypes: true })) {
                    const full = join(dir, entry.name);
                    if (entry.isDirectory()) {
                        if (entry.name !== '__tests__') walkDir(full);
                    } else if (entry.name.endsWith('.js')) {
                        files.push(full);
                    }
                }
            };
            ['cloud', 'qseow', 'browser', 'doctor'].forEach((area) =>
                walkDir(join(PLATFORM_ROOT, area))
            );

            const found = new Map();
            for (const file of files) {
                readFileSync(file, 'utf8')
                    .split('\n')
                    .forEach((line, index) => {
                        const trimmed = line.trim();
                        // Skip comments and JSDoc: they document option names loosely, and a
                        // stale doc line is a different problem from a broken read.
                        if (trimmed.startsWith('*') || trimmed.startsWith('//')) return;
                        for (const match of line.matchAll(/\boptions\??\.([a-zA-Z_][\w]*)/g)) {
                            if (!found.has(match[1])) {
                                found.set(match[1], `${file}:${index + 1}`);
                            }
                        }
                    });
            }
            return found;
        };

        const declaredNames = () => {
            const names = new Set();
            const collect = (command) => {
                command.options.forEach((opt) => names.add(opt.attributeName()));
                command.commands.forEach(collect);
            };
            [
                buildQseowCommand(),
                buildQscloudCommand(),
                buildBrowserCommand(),
                buildDoctorCommand(),
            ].forEach(collect);
            return names;
        };

        test('no options.<name> read has a name commander never stores', () => {
            const declared = declaredNames();
            const unmatched = [...optionReads().entries()]
                .filter(([name]) => !declared.has(name))
                .map(([name, where]) => `options.${name} (${where})`);

            expect(unmatched).toEqual([]);
        });

        test('the scan actually found something, so an empty pass is not a false negative', () => {
            // Without this, a broken walk or regex would make the test above pass vacuously.
            expect(optionReads().size).toBeGreaterThan(30);
            expect(declaredNames().size).toBeGreaterThan(30);
        });
    });

    describe('option argument placeholders', () => {
        // `browser list-available` declared `--channel <browser>` for a long time. Commander
        // takes the stored name from the long flag, so nothing broke and no test failed - it
        // only ever showed up as a confusing `--help` line, which is exactly the kind of defect
        // nobody reads closely enough to catch. Generating the doc site's option tables from
        // these declarations put it on a page, where it was obvious.
        //
        // A placeholder naming a *different* option of the same command is the signature of an
        // option block copy-pasted and not fully edited - but only when it has nothing to do
        // with its own option. `--engineport <port>` and `--qrsport <port>` sit beside a
        // `--port` on the qseow command and are perfectly clear, because each placeholder
        // describes the value that option takes. `--channel <browser>` does not.
        // Walked here rather than through command-tree.js: importing that statically would pull
        // the real worker modules in before this file's mocks are installed.
        const everyLeaf = () => {
            const leaves = [];

            const walk = (command, path) => {
                if (command.commands.length === 0) {
                    leaves.push({ path: path.join(' '), command });

                    return;
                }

                for (const child of command.commands) {
                    walk(child, [...path, child.name()]);
                }
            };

            for (const namespace of [
                buildQseowCommand(),
                buildQscloudCommand(),
                buildBrowserCommand(),
            ]) {
                walk(namespace, [namespace.name()]);
            }

            return leaves;
        };

        test('no placeholder is named after a different option on the same command', () => {
            const offenders = [];

            for (const { path, command } of everyLeaf()) {
                const names = new Set(
                    command.options
                        .filter((option) => option.long)
                        .map((option) => option.long.replace(/^--/, ''))
                );

                for (const option of command.options) {
                    const placeholder = option.flags
                        .match(/[<[]([^>\]]+)[>\]]/)?.[1]
                        ?.replace(/\.\.\.$/, '');
                    const own = option.long?.replace(/^--/, '');

                    // `own.includes(placeholder)` is the "describes its own option" test:
                    // `port` is part of `engineport`, `browser` is no part of `channel`.
                    if (
                        placeholder &&
                        placeholder !== own &&
                        names.has(placeholder) &&
                        !own?.includes(placeholder)
                    ) {
                        offenders.push(
                            `${path}: ${option.flags} (placeholder names --${placeholder})`
                        );
                    }
                }
            }

            expect(offenders).toEqual([]);
        });

        test('the scan actually walked some options, so an empty pass is not a false negative', () => {
            const optionCount = everyLeaf().reduce(
                (total, { command }) => total + command.options.length,
                0
            );

            expect(optionCount).toBeGreaterThan(30);
        });
    });
});

describe('--browser-executable-path (issue #929)', () => {
    // Only the commands that launch a browser. `browser install` deliberately does not carry it:
    // pointing at an executable is the alternative to installing one, so the option would be a
    // knob that does nothing there. `browser check` carries it because a configuration it cannot
    // see is a configuration it cannot diagnose.
    const carriers = [
        ['qseow create-sheet-thumbnails', () => thumbnailCommand(buildQseowCommand())],
        ['qscloud create-sheet-thumbnails', () => thumbnailCommand(buildQscloudCommand())],
        [
            'browser check',
            () => buildBrowserCommand().commands.find((cmd) => cmd.name() === 'check'),
        ],
        ['doctor check', () => buildDoctorCommand().commands.find((cmd) => cmd.name() === 'check')],
    ];

    test.each(carriers)('%s carries the option', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-executable-path');

        expect(option).toBeDefined();
    });

    test.each(carriers)('%s reads the shared environment variable', (_name, build) => {
        const option = build().options.find((opt) => opt.long === '--browser-executable-path');

        expect(option.envVar).toBe('BSI_BROWSER_EXECUTABLE_PATH');
    });

    test.each(carriers)('%s leaves the tiers to the resolver', (_name, build) => {
        // A Commander default would make the value always truthy, so PUPPETEER_EXECUTABLE_PATH
        // would never be consulted.
        const option = build().options.find((opt) => opt.long === '--browser-executable-path');

        expect(option.defaultValue).toBeUndefined();
    });

    test.each(carriers)('%s accepts a set-but-empty environment variable', (_name, build) => {
        // Same reasoning as the cache directory: `PUPPETEER_EXECUTABLE_PATH=""` meaning
        // "ignore this" is a documented Docker idiom, and an argParser would turn the
        // equivalent BSI_ line into a hard CLI error instead of a no-op.
        const option = build().options.find((opt) => opt.long === '--browser-executable-path');

        expect(option.parseArg).toBeUndefined();

        const saved = process.env.BSI_BROWSER_EXECUTABLE_PATH;
        process.env.BSI_BROWSER_EXECUTABLE_PATH = '';

        try {
            const parent = new Command();
            parent.exitOverride();
            parent.addOption(option);

            expect(() => parent.parse(['node', 'test'])).not.toThrow();
            expect(parent.opts().browserExecutablePath).toBe('');
        } finally {
            if (saved === undefined) {
                delete process.env.BSI_BROWSER_EXECUTABLE_PATH;
            } else {
                process.env.BSI_BROWSER_EXECUTABLE_PATH = saved;
            }
        }
    });

    test('browser install does not carry it', () => {
        const option = buildBrowserInstallCommand().options.find(
            (opt) => opt.long === '--browser-executable-path'
        );

        expect(option).toBeUndefined();
    });
});

describe('doctor --help', () => {
    test('says where the options are, because isDefault hides them', () => {
        // Commander answers `doctor --help` with the namespace's help - one subcommand, no
        // options - so every option of the command that bare `doctor` actually runs was
        // invisible at exactly the keystroke an administrator tries first. The namespace cannot
        // adopt the subcommand's help wholesale (more subcommands are coming), so it must point
        // at it. `helpInformation()` does not include addHelpText hooks, which is why this
        // captures `outputHelp()` instead.
        const doctor = buildDoctorCommand();
        let out = '';
        doctor.configureOutput({ writeOut: (chunk) => (out += chunk) });
        doctor.outputHelp();

        expect(out).toContain('doctor check --help');
        expect(out).toContain('Bare "doctor" runs "doctor check"');
    });

    test('the namespace describes itself in the top-level command list', () => {
        // With no description, the `doctor` row in `butler-sheet-icons --help` was blank - the
        // one line most users would ever read about the command.
        expect(buildDoctorCommand().description()).toContain('diagnostic checks');
    });
});

describe('the diagnostic option factory splits its environment variables deliberately', () => {
    // The factory takes an envPrefix and applies it to four of its six options. The other two -
    // the cache directory and the executable path - keep the unprefixed machine-scoped names on
    // every command, because where the browser lives is a property of the machine and a doctor
    // pointed at a different cache than the real run reads is the failure the whole file exists
    // to prevent. This holds both halves of that split, per command, so neither can drift: a
    // prefixed variable quietly going machine-scoped would let two commands fight over one value,
    // and a machine variable quietly gaining a prefix would split the cache location between the
    // diagnostic and the run it predicts.
    const checkCommands = [
        [
            'browser check',
            'BSI_BROWSER_C',
            () => buildBrowserCommand().commands.find((cmd) => cmd.name() === 'check'),
        ],
        [
            'doctor check',
            'BSI_DOCTOR_C',
            () => buildDoctorCommand().commands.find((cmd) => cmd.name() === 'check'),
        ],
    ];

    test.each(checkCommands)('%s prefixes its per-run options with %s', (_name, prefix, build) => {
        const command = build();
        const envOf = (long) => command.options.find((opt) => opt.long === long).envVar;

        expect(envOf('--browser')).toBe(`${prefix}_BROWSER`);
        expect(envOf('--browser-version')).toBe(`${prefix}_BROWSER_VERSION`);
        expect(envOf('--headless')).toBe(`${prefix}_HEADLESS`);
        expect(envOf('--skip-launch')).toBe(`${prefix}_SKIP_LAUNCH`);
    });

    test.each(checkCommands)(
        '%s keeps the machine-scoped variables unprefixed',
        (_n, _p, build) => {
            const command = build();
            const envOf = (long) => command.options.find((opt) => opt.long === long).envVar;

            // In particular: BSI_DOCTOR_C_BROWSER_CACHE_DIR does not exist and must not start
            // existing by accident. An administrator who sets it gets nothing, which is why the
            // factory's JSDoc and the doc site's generated option table both spell out the real
            // variable names.
            expect(envOf('--browser-cache-dir')).toBe('BSI_BROWSER_CACHE_DIR');
            expect(envOf('--browser-executable-path')).toBe('BSI_BROWSER_EXECUTABLE_PATH');
            expect(envOf('--browser-gpu')).toBe('BSI_BROWSER_GPU');
        }
    );
});

describe('qseow create-sheet-thumbnails --login-method (issue #1259)', () => {
    const loginMethodOption = () =>
        thumbnailCommand(buildQseowCommand()).options.find((opt) => opt.long === '--login-method');

    /**
     * Parses `--login-method` in isolation, from argv words and an environment value.
     *
     * @param {string[]} argv - Words after the program name.
     * @param {string} [envValue] - What BSI_QSEOW_CST_LOGIN_METHOD holds; unset when omitted.
     *
     * @returns {{ value: unknown, error: Error|undefined }} The parsed value, or the error.
     */
    const parse = (argv, envValue) => {
        const option = loginMethodOption();
        const saved = process.env[option.envVar];
        if (envValue === undefined) {
            delete process.env[option.envVar];
        } else {
            process.env[option.envVar] = envValue;
        }

        try {
            const parent = new Command();
            parent.exitOverride().configureOutput({ writeErr: () => {} });
            parent.addOption(option);
            parent.parse(['node', 'test', ...argv]);
            return { value: parent.opts().loginMethod, error: undefined };
        } catch (error) {
            return { value: undefined, error };
        } finally {
            if (saved === undefined) {
                delete process.env[option.envVar];
            } else {
                process.env[option.envVar] = saved;
            }
        }
    };

    test('is declared with its three choices, its variable, and no Commander default', () => {
        const option = loginMethodOption();

        expect(option.argChoices).toEqual(['form', 'skip', 'session']);
        expect(option.envVar).toBe('BSI_QSEOW_CST_LOGIN_METHOD');
        // The worker applies `form`: a declared default could not be told apart from an
        // explicit `--login-method form` next to --skip-login.
        expect(option.defaultValue).toBeUndefined();
    });

    test('takes a value from the command line or the environment', () => {
        expect(parse(['--login-method', 'session']).value).toBe('session');
        expect(parse([], 'session').value).toBe('session');
        expect(parse([]).value).toBeUndefined();
    });

    test('refuses a method it does not know, from either source', () => {
        expect(parse(['--login-method', 'ticket']).error?.message).toMatch(/allowed choices/i);
        expect(parse([], 'header').error?.message).toMatch(/allowed choices/i);
    });
});
