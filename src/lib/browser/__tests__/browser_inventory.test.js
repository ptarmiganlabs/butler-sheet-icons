import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import path from 'path';
import fs from 'node:fs';
import { tmpdir } from 'node:os';

const getInstalledBrowsers = jest.fn();
const detectBrowserPlatform = jest.fn(() => 'mac_arm');

jest.unstable_mockModule('@puppeteer/browsers', () => ({
    getInstalledBrowsers,
    detectBrowserPlatform,
}));

jest.unstable_mockModule('os', () => ({
    default: { homedir: () => '/home/tester' },
    homedir: () => '/home/tester',
}));

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
    },
    // browser-paths.js gates the standalone cache location on this, and ESM checks
    // named exports when the module graph is linked, so leaving it out is a hard error
    // rather than an undefined.
    isSea: false,
}));

const { getBrowserInventory, canRunOnHost, executableAdvice, executableProblem } =
    await import('../browser-inventory.js');
const { redactValue } = await import('../../util/redact-secrets.js');

/**
 * Stands in for the `InstalledBrowser` class from `@puppeteer/browsers`, where
 * `path` is a getter over a private cache reference and `executablePath` is a
 * readonly field - which is why the real ones cannot be spread or JSON
 * round-tripped, and why redaction flattens them.
 */
class FakeInstalledBrowser {
    #root;

    /**
     * Build a stand-in for one cached browser.
     *
     * @param {object} build - The build to represent.
     * @param {string} build.browser - Browser name.
     * @param {string} build.buildId - Exact build id.
     * @param {string} build.platform - Platform the build was downloaded for.
     * @param {string} build.root - Installation folder, exposed through the `path` getter.
     */
    constructor({ browser, buildId, platform, root }) {
        this.browser = browser;
        this.buildId = buildId;
        this.platform = platform;
        this.#root = root;
        this.executablePath = `${root}/chrome-mac-arm64/chrome`;
    }

    /**
     * The installation folder, as a getter over private state.
     *
     * A getter rather than a field on purpose: this is what makes the real
     * objects impossible to spread or clone without silently losing the value.
     *
     * @returns {string} Path to the installation folder.
     */
    get path() {
        return this.#root;
    }
}

const fakeBuild = (overrides = {}) =>
    new FakeInstalledBrowser({
        browser: 'chrome',
        buildId: '151.0.7922.77',
        platform: 'mac_arm',
        root: '/home/tester/.cache/puppeteer/chrome/mac_arm-151.0.7922.77',
        ...overrides,
    });

beforeEach(() => {
    jest.clearAllMocks();
    detectBrowserPlatform.mockReturnValue('mac_arm');
    getInstalledBrowsers.mockResolvedValue([fakeBuild()]);
});

// Resolving the cache directory moved to browser-paths.js when it grew tiers, and is covered
// in full by browser_paths.test.js. What matters here is only that this module still asks it.

describe('getBrowserInventory', () => {
    test('defaults to the standard cache directory', async () => {
        await getBrowserInventory();

        expect(getInstalledBrowsers).toHaveBeenCalledWith({
            cacheDir: path.join('/home/tester', '.cache/puppeteer'),
        });
    });

    test('reads an explicitly supplied cache directory', async () => {
        await getBrowserInventory({ cacheDir: '/opt/shared-cache' });

        expect(getInstalledBrowsers).toHaveBeenCalledWith({ cacheDir: '/opt/shared-cache' });
    });

    test('carries both the installation folder and the binary', async () => {
        // The codebase has used `path` in one place and `executablePath` in
        // another; with names this close, an inventory that exposed only one
        // would guarantee the wrong one gets used somewhere.
        const [entry] = await getBrowserInventory();

        expect(entry.path).toBe('/home/tester/.cache/puppeteer/chrome/mac_arm-151.0.7922.77');
        expect(entry.executablePath).toBe(
            '/home/tester/.cache/puppeteer/chrome/mac_arm-151.0.7922.77/chrome-mac-arm64/chrome'
        );
    });

    test('flattens the class instances into plain objects', async () => {
        const [entry] = await getBrowserInventory();

        expect(Object.getPrototypeOf(entry)).toBe(Object.prototype);
        expect(entry).toEqual({
            browser: 'chrome',
            buildId: '151.0.7922.77',
            platform: 'mac_arm',
            path: '/home/tester/.cache/puppeteer/chrome/mac_arm-151.0.7922.77',
            executablePath:
                '/home/tester/.cache/puppeteer/chrome/mac_arm-151.0.7922.77/chrome-mac-arm64/chrome',
            isCurrentPlatform: true,
            canRunHere: true,
        });
    });

    test('survives redaction, which the class instances do not', async () => {
        // redactValue() returns '***redacted***' for anything whose prototype
        // is not Object.prototype, so the previous return value became a wall
        // of markers the moment a caller logged it at debug level.
        const inventory = await getBrowserInventory();

        expect(redactValue(inventory)).toEqual(inventory);
        expect(redactValue([fakeBuild()])).toEqual(['***redacted***']);
    });

    test('preserves the order the cache reports', async () => {
        getInstalledBrowsers.mockResolvedValue([
            fakeBuild({ buildId: '150.0.0.1' }),
            fakeBuild({ buildId: '151.0.7922.77' }),
        ]);

        const inventory = await getBrowserInventory();

        expect(inventory.map((b) => b.buildId)).toEqual(['150.0.0.1', '151.0.7922.77']);
    });

    test('returns an empty array for an empty cache', async () => {
        getInstalledBrowsers.mockResolvedValue([]);

        await expect(getBrowserInventory()).resolves.toEqual([]);
    });

    test('does not swallow a failure to read the cache', async () => {
        // browser-detect.js returns null on error; this one must throw, because
        // its caller reports the failure to the operator.
        getInstalledBrowsers.mockRejectedValue(new Error('EACCES: permission denied'));

        await expect(getBrowserInventory()).rejects.toThrow('EACCES: permission denied');
    });
});

describe('isCurrentPlatform', () => {
    test('is true for a build matching the host', async () => {
        const [entry] = await getBrowserInventory();

        expect(entry.isCurrentPlatform).toBe(true);
    });

    test('is false for a build downloaded for another platform', async () => {
        getInstalledBrowsers.mockResolvedValue([fakeBuild({ platform: 'win64' })]);

        const [entry] = await getBrowserInventory();

        expect(entry.isCurrentPlatform).toBe(false);
    });

    test('is true when the host platform cannot be detected', async () => {
        detectBrowserPlatform.mockReturnValue(undefined);
        getInstalledBrowsers.mockResolvedValue([fakeBuild({ platform: 'win64' })]);

        const [entry] = await getBrowserInventory();

        expect(entry.isCurrentPlatform).toBe(true);
    });

    test('is false for a build the host can run but was not built for', async () => {
        // The narrower of the two fields on purpose: `browser uninstall` picks between several
        // builds sharing an id and wants the exact host build, not merely a runnable one.
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([fakeBuild({ platform: 'win32' })]);

        const [entry] = await getBrowserInventory();

        expect(entry.isCurrentPlatform).toBe(false);
        expect(entry.canRunHere).toBe(true);
    });

    test('detects the host platform once, not once per build', async () => {
        getInstalledBrowsers.mockResolvedValue([fakeBuild(), fakeBuild(), fakeBuild()]);

        await getBrowserInventory();

        expect(detectBrowserPlatform).toHaveBeenCalledTimes(1);
    });
});

describe('canRunOnHost', () => {
    test.each([
        ['win64', 'win64', true],
        // WOW64: 64-bit Windows runs 32-bit builds. detectBrowserPlatform() also reports win64
        // for Windows 11 on ARM, which emulates x64, so this covers that host too.
        ['win64', 'win32', true],
        // Not the other way round: a 32-bit Windows host cannot run a 64-bit build.
        ['win32', 'win64', false],
        ['mac_arm', 'mac_arm', true],
        // Rosetta 2.
        ['mac_arm', 'mac', true],
        ['mac', 'mac_arm', false],
        ['linux', 'linux', true],
        ['linux', 'linux_arm', false],
        ['linux_arm', 'linux', false],
        ['win64', 'mac_arm', false],
        ['mac_arm', 'win64', false],
        ['linux', 'win64', false],
    ])('host %s running a %s build -> %s', (host, build, expected) => {
        expect(canRunOnHost(host, build)).toBe(expected);
    });

    test('treats every build as runnable when the host platform is unknown', () => {
        // Absence of evidence that a build is foreign is not evidence that it is.
        expect(canRunOnHost(undefined, 'win64')).toBe(true);
        expect(canRunOnHost('', 'linux_arm')).toBe(true);
    });
});

// POSIX only. Windows has no executable bit for Node to read - `fs.access` with `X_OK` behaves as
// an existence check there - so these cases cannot be constructed on the Windows runner.
const testOnPosix = process.platform === 'win32' ? test.skip : test;
// Root may run any file that has one execute bit, so nothing is forbidden to it by a mode.
const testAsOrdinaryUser = process.getuid?.() === 0 ? test.skip : testOnPosix;

describe('executableProblem', () => {
    // Real files with real modes rather than a mocked `fs.accessSync`: a stub would only confirm
    // what the stub was told to say.
    let dir;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(tmpdir(), 'bsi-exec-bit-'));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const fileWithMode = (mode) => {
        const file = path.join(dir, 'chrome');
        fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
        fs.chmodSync(file, mode);
        return { executablePath: file };
    };

    test('reports a binary that is not on disk as missing', () => {
        expect(executableProblem({ executablePath: path.join(dir, 'nope') })).toBe('missing');
    });

    testOnPosix('reports nothing wrong with an executable binary', () => {
        expect(executableProblem(fileWithMode(0o755))).toBeUndefined();
    });

    testOnPosix('reports a binary that lost its executable bit', () => {
        // What a tree re-zipped by PowerShell's Compress-Archive, or several other zip tools,
        // produces: every file still there, none of them runnable.
        expect(executableProblem(fileWithMode(0o644))).toBe('not-executable');
    });

    testAsOrdinaryUser(
        'tells a permission this account does not have from one that is lost',
        () => {
            // Everybody may run this file except its owner, who is the account running this test. It
            // stands in for a browser that belongs to somebody else: `chmod` has nothing to restore.
            expect(executableProblem(fileWithMode(0o655))).toBe('not-permitted');
        }
    );
});

describe('executableAdvice', () => {
    test('restores a lost permission for every account, not only for the owner', () => {
        // Staged by an administrator and run by a service account, `u+x` would leave the browser
        // closed to the second one.
        const advice = executableAdvice('not-executable', '/opt/bsi/browser-cache');

        expect(advice).toContain('chmod -R a+x "/opt/bsi/browser-cache"');
        expect(advice).toContain('tar');
    });

    test('offers no command where it might change nothing', () => {
        const advice = executableAdvice('not-permitted', '/opt/bsi/browser-cache');

        expect(advice).not.toContain('chmod');
        expect(advice).toContain('who owns the file');
        expect(advice).toContain('noexec');
    });
});
