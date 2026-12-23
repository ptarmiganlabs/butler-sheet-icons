import { jest, test, expect, describe, beforeEach, afterEach } from '@jest/globals';
import path from 'node:path';
import { homedir } from 'node:os';

jest.unstable_mockModule('@puppeteer/browsers', () => ({
    getInstalledBrowsers: jest.fn(),
    // Real comparator semantics: build ids are not comparable as strings, and the "newest cached
    // build" behaviour depends on ordering them correctly.
    getVersionComparator: jest.fn(
        () => (a, b) =>
            a.split('.').map(Number)[3] - b.split('.').map(Number)[3] ||
            a.localeCompare(b, undefined, { numeric: true })
    ),
    // `mockReturnValue`, not `mockResolvedValue`: the real `detectBrowserPlatform()` is
    // synchronous and returns `BrowserPlatform | undefined`. A promise here would be truthy,
    // match no entry's `platform`, and empty the cache funnel in every test - a failure that
    // looks like a bug in the filter rather than a bug in the mock.
    detectBrowserPlatform: jest.fn().mockReturnValue('mac_arm'),
    resolveBuildId: jest.fn(),
}));
const { getInstalledBrowsers, detectBrowserPlatform } = await import('@puppeteer/browsers');

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
    // browser-paths.js gates the standalone cache location on this, and ESM checks
    // named exports when the module graph is linked, so leaving it out is a hard error
    // rather than an undefined.
    isSea: false,
}));
const { logger } = await import('../../../globals.js');

// `accessSync`, `statSync` and `constants` because executableProblem() asks whether the binary can
// be run, and if not, whether any execute bit is left on it (issue #931). A stub that does not throw
// reads as "executable", so existing tests keep meaning what they meant; the cases about a browser
// that cannot be started make it throw.
jest.unstable_mockModule('fs', () => ({
    default: {
        existsSync: jest.fn(),
        accessSync: jest.fn(),
        statSync: jest.fn(),
        constants: { X_OK: 1 },
    },
    existsSync: jest.fn(),
}));
const fs = (await import('fs')).default;

const { detectAvailableBrowser } = await import('../browser-detect.js');
const { BrowserNotFoundError } = await import('../../util/errors.js');

// These are ambient and leak between test files, so capture and restore them around every
// test rather than assuming they start unset. PUPPETEER_CACHE_DIR joined the list when the
// cache directory became configurable - until then it did nothing at all in Butler Sheet
// Icons, and now it decides where this function looks.
const AMBIENT_ENV = ['PUPPETEER_EXECUTABLE_PATH', 'PUPPETEER_CACHE_DIR', 'BSI_BROWSER_CACHE_DIR'];
let savedEnv;

beforeEach(() => {
    savedEnv = Object.fromEntries(AMBIENT_ENV.map((name) => [name, process.env[name]]));
    for (const name of AMBIENT_ENV) {
        delete process.env[name];
    }

    // `clearMocks` clears call records but keeps implementations, so both of these are set here
    // rather than in the factory: a test that overrides either one would otherwise leak its
    // override into every test that follows it.
    detectBrowserPlatform.mockReturnValue('mac_arm');

    // Path-aware rather than a blanket boolean. Detection now checks that a cached executable
    // exists, so `mockReturnValue(false)` for a missing *system* browser would delete the cached
    // entries too and prove the wrong thing.
    fs.existsSync.mockImplementation((candidate) => String(candidate).startsWith('/cache/'));

    // Every binary executable unless a test says otherwise; reset because `clearMocks` keeps
    // implementations and a throwing stub would leak into the tests after it.
    fs.accessSync.mockImplementation(() => undefined);
});

afterEach(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

/**
 * Builds an InstalledBrowser-shaped entry as returned by `@puppeteer/browsers`.
 *
 * @param {string} browser - Browser type, e.g. `chrome`.
 * @param {string} buildId - Build id, e.g. `138.0.7204.94`.
 * @param {string} [platform] - Puppeteer platform the build was made for. Defaults to the host
 * platform the mocked `detectBrowserPlatform()` reports, so an entry is usable unless a test
 * deliberately says otherwise.
 *
 * @returns {object} Entry with `browser`, `buildId`, `platform` and `executablePath`.
 */
function cachedBrowser(browser, buildId, platform = 'mac_arm') {
    return {
        browser,
        buildId,
        platform,
        executablePath: `/cache/${browser}/${platform}-${buildId}/${browser}`,
    };
}

describe('detectAvailableBrowser — cached browsers', () => {
    test('returns a cached browser when one matches', async () => {
        // Regression test for the missing `await` on getInstalledBrowsers(). Without it the
        // value is a Promise: truthy, but `.length` is undefined and `undefined > 0` is
        // false, so the whole cache block was skipped and this returned null.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result).toEqual({
            executablePath: '/cache/chrome/mac_arm-138.0.7204.94/chrome',
            source: 'cache',
            browser: 'chrome',
            buildId: '138.0.7204.94',
        });
    });

    test('returns null when the cache is empty', async () => {
        getInstalledBrowsers.mockResolvedValue([]);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
    });

    test('ignores cached browsers of a different type', async () => {
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome-headless-shell', '130.0.6099.109'),
        ]);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
    });
});

describe('detectAvailableBrowser — cached builds this machine cannot run', () => {
    // Issue #943, reproduced against the released 4.0.0 image: a cache staged on the
    // administrator's Mac and copied to a Windows server was accepted, logged as
    // "Using cached browser", and then failed at launch with an unrelated-looking error.
    test('ignores a cached build made for another platform', async () => {
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94', 'mac_arm'),
        ]);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
    });

    test('names both platforms when the cache was staged on another operating system', async () => {
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94', 'mac_arm'),
            cachedBrowser('chrome', '131.0.6778.204', 'mac_arm'),
        ]);

        await detectAvailableBrowser({ browser: 'chrome' });

        // Both sides of the mismatch have to appear: "wrong platform" alone leaves the reader
        // guessing which machine is wrong, and this text is quoted verbatim by the
        // troubleshooting documentation.
        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('win64');
        expect(warned).toContain('mac_arm');
        expect(warned).toContain('2 cached chrome build(s)');
    });

    test('names the cache directory that was searched', async () => {
        // Quoted verbatim by the troubleshooting documentation, and the single most useful fact
        // in the message now that --browser-cache-dir can point somewhere unexpected.
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94', 'mac_arm'),
        ]);

        await detectAvailableBrowser({ browser: 'chrome', browserCacheDir: '/qlik/browsers' });

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain(path.resolve('/qlik/browsers'));
    });

    test('logs each build it skipped for being unrunnable', async () => {
        // The per-entry lines are what let a support log account for every build the funnel
        // discarded; the summary warning only gives counts.
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94', 'mac_arm'),
        ]);

        await detectAvailableBrowser({ browser: 'chrome' });

        const verbose = logger.verbose.mock.calls.map(([msg]) => msg).join('\n');
        expect(verbose).toContain('138.0.7204.94');
        expect(verbose).toContain('mac_arm');
    });

    test('logs each build it skipped for a missing executable', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        fs.existsSync.mockReturnValue(false);

        await detectAvailableBrowser({ browser: 'chrome' });

        const verbose = logger.verbose.mock.calls.map(([msg]) => msg).join('\n');
        expect(verbose).toContain('executable not found');
        expect(verbose).toContain('138.0.7204.94');
    });

    test('accepts a 32-bit Windows build on a 64-bit Windows host', async () => {
        // WOW64 has been standard for two decades, so rejecting this would break a setup that
        // works - and offline, a rejection means a download that cannot succeed.
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94', 'win32')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result?.buildId).toBe('138.0.7204.94');
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('accepts an Intel macOS build on Apple Silicon', async () => {
        // Runs under Rosetta 2. Optimistic if Rosetta is absent, but that was the behaviour
        // before cached builds were filtered at all, and it still fails at launch as it did.
        detectBrowserPlatform.mockReturnValue('mac_arm');
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94', 'mac')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result?.buildId).toBe('138.0.7204.94');
    });

    test('still rejects a Windows build on macOS', async () => {
        // The compatibility rule widens equality; it does not abandon it.
        detectBrowserPlatform.mockReturnValue('mac_arm');
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94', 'win64')]);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
    });

    test('does not filter by platform when the host platform is unknown', async () => {
        // `detectBrowserPlatform()` returns undefined off darwin/linux/win32. Filtering on that
        // would empty the funnel and break a setup that works today.
        detectBrowserPlatform.mockReturnValue(undefined);
        // A real BrowserPlatform value, and deliberately not the host's: with no host platform
        // to compare against, even a foreign build has to survive the filter.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94', 'linux')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result?.buildId).toBe('138.0.7204.94');
    });

    test('ignores a cached build whose executable is missing', async () => {
        // What a `tar` invocation that skips dotfiles produces: the directory is there and
        // parses, but `computeExecutablePath()` points at a file that was never copied.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        fs.existsSync.mockReturnValue(false);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
    });

    test('says the cache may be incomplete when no executable is present', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        fs.existsSync.mockReturnValue(false);

        await detectAvailableBrowser({ browser: 'chrome' });

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('usable executable');
    });

    test('stays quiet when a usable build sits beside an unusable one', async () => {
        // The funnel never empties here, so a single stale directory in an otherwise healthy
        // cache must not produce a warning. Warn on every successful run and administrators
        // learn to ignore the warnings that matter.
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '131.0.6778.204', 'win64'),
            cachedBrowser('chrome', '138.0.7204.94'),
        ]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result?.buildId).toBe('138.0.7204.94');
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

describe('detectAvailableBrowser — where the cache is', () => {
    test('reads the directory named by --browser-cache-dir', async () => {
        getInstalledBrowsers.mockResolvedValue([]);

        await detectAvailableBrowser({ browser: 'chrome', browserCacheDir: '/qlik/browsers' });

        expect(getInstalledBrowsers).toHaveBeenCalledWith({
            cacheDir: path.resolve('/qlik/browsers'),
        });
    });

    test('reads PUPPETEER_CACHE_DIR when no directory was named', async () => {
        // Widely known, and until now it did nothing here at all.
        process.env.PUPPETEER_CACHE_DIR = '/qlik/puppeteer';
        getInstalledBrowsers.mockResolvedValue([]);

        await detectAvailableBrowser({ browser: 'chrome' });

        expect(getInstalledBrowsers).toHaveBeenCalledWith({
            cacheDir: path.resolve('/qlik/puppeteer'),
        });
    });

    test('falls back to the home directory cache', async () => {
        getInstalledBrowsers.mockResolvedValue([]);

        await detectAvailableBrowser({ browser: 'chrome' });

        expect(getInstalledBrowsers).toHaveBeenCalledWith({
            cacheDir: path.join(homedir(), '.cache', 'puppeteer'),
        });
    });
});

describe('detectAvailableBrowser — build id matching', () => {
    test('returns the requested build when it is cached', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' }, '138.0.7204.94');

        expect(result.buildId).toBe('138.0.7204.94');
    });

    test('falls through to download when the requested build is not cached', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' }, '121.0.6167.85');

        expect(result).toBeNull();
    });

    // The regression behind issue #878: with several builds cached, matching had to be exact,
    // because "any cached build of this type" meant two machines on the same Butler Sheet Icons
    // version silently ran different Chrome builds - one of which could not be driven.
    test('picks the requested build out of several cached builds', async () => {
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '151.0.7922.109'),
            cachedBrowser('chrome', '150.0.7871.24'),
            cachedBrowser('chrome', '151.0.7922.77'),
        ]);

        const result = await detectAvailableBrowser({ browser: 'chrome' }, '150.0.7871.24');

        expect(result.buildId).toBe('150.0.7871.24');
    });

    test('reports a build miss as a build miss, not a type miss', async () => {
        // Saying "no browsers of type chrome" here, as this once did, sends the reader looking
        // for the wrong problem. The report was a debug line until the cache funnel landed; a
        // pin that misses on an offline machine is a failed run, so it is now a warning.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        await detectAvailableBrowser({ browser: 'chrome' }, '121.0.6167.85');

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('No cached chrome build matches');
        expect(warned).not.toContain('matching type');
    });

    test('names the usable cached builds when the pin misses', async () => {
        // The pin missed but the machine does have a browser it can run. Offline that is the
        // difference between a fixable situation and a run that dies on a download it can
        // never make, so the alternatives have to be named rather than logged at debug.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        await detectAvailableBrowser(
            { browser: 'chrome', browserVersion: '121.0.6167.85' },
            '121.0.6167.85'
        );

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('138.0.7204.94');
        expect(warned).toContain('121.0.6167.85');
        expect(warned).toContain('internet access');
    });

    test('quotes the version the user set, not the build it resolved to', async () => {
        // `recommended` is the default, and resolves from a constant to a concrete build. Naming
        // the resolved id as the value of --browser-version describes a command line nobody
        // typed, and sends the reader hunting through scheduled tasks for a version they never
        // set.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '131.0.6778.204')]);

        await detectAvailableBrowser(
            { browser: 'chrome', browserVersion: 'recommended' },
            '138.0.7204.94'
        );

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('--browser-version "recommended"');
        expect(warned).toContain('build 138.0.7204.94');
    });

    test('does not advise --browser-version latest, which is also an exact pin', async () => {
        // Since issue #878 every version resolves to exactly one build before the cache is
        // searched, so `latest` misses in precisely the same way. Advising it would send the
        // administrator round the same loop with a different build id.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        await detectAvailableBrowser(
            { browser: 'chrome', browserVersion: 'latest' },
            '121.0.6167.85'
        );

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).not.toContain('--browser-version latest');
        expect(warned).toContain('Set --browser-version to one of those build ids');
    });

    test('does not offer alternatives that this machine cannot run', async () => {
        // The pinned build is absent and the only other cached build is foreign. Listing it as
        // an alternative would send the administrator to a build that fails at launch.
        detectBrowserPlatform.mockReturnValue('win64');
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94', 'mac_arm'),
        ]);

        await detectAvailableBrowser({ browser: 'chrome' }, '121.0.6167.85');

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('mac_arm');
        expect(warned).not.toContain('Use --browser-version latest');
    });
});

describe('detectAvailableBrowser — no resolved build id (offline fallback)', () => {
    // Reached when the requested version could not be looked up, e.g. `stable` on a machine with
    // no internet access. Any cached build is better than failing outright, but it must be the
    // newest rather than whatever the filesystem happened to list first.
    test('accepts any cached build of the requested type', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result.buildId).toBe('138.0.7204.94');
    });

    test('chooses the newest cached build, not the first listed', async () => {
        // Listed oldest-first on purpose: taking entry [0] unsorted, as this used to, would
        // return 150.0.7871.24. Note 151.0.7922.109 sorts *before* 151.0.7922.77 as a plain
        // string, which is why a version-aware comparator is needed.
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '150.0.7871.24'),
            cachedBrowser('chrome', '151.0.7922.77'),
            cachedBrowser('chrome', '151.0.7922.109'),
        ]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result.buildId).toBe('151.0.7922.109');
    });
});

// POSIX only: Windows has no executable bit, so these cases cannot arise on the Windows runner.
const testOnPosix = process.platform === 'win32' ? test.skip : test;

describe('detectAvailableBrowser — a cached browser that cannot be started (issue #931)', () => {
    // What is left of the permissions: none to execute, or one that is the owner's alone.
    const LOST = 0o100644;
    const SOMEBODY_ELSES = 0o100700;

    /**
     * Makes the operating system refuse to run cached browsers.
     *
     * @param {number} mode - The file mode those browsers have.
     * @param {string} [buildId] - The only build it concerns. Every one of them when left out.
     *
     * @returns {void}
     */
    const refuse = (mode, buildId = '') => {
        fs.accessSync.mockImplementation((file) => {
            if (file.includes(buildId)) {
                throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
            }
        });
        fs.statSync.mockReturnValue({ mode });
    };

    const said = (level) => logger[level].mock.calls.map(([msg]) => msg).join('\n');

    testOnPosix.each([
        ['that lost its executable bit', LOST],
        ['that only another account may run', SOMEBODY_ELSES],
    ])('does not offer a build %s', async (_what, mode) => {
        // Until now this was accepted, logged as "Using cached browser", and failed at launch
        // with EACCES - the same "confident success, unrelated failure" #943 removed for
        // foreign-platform builds.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        refuse(mode);

        expect(await detectAvailableBrowser({ browser: 'chrome' })).toBeNull();
        expect(said('verbose')).toContain('Skipping cached chrome 138.0.7204.94');
    });

    testOnPosix('names the lost permission and how to restore it', async () => {
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        refuse(LOST);

        await detectAvailableBrowser({ browser: 'chrome' });

        expect(said('warn')).toContain('not marked as executable');
        expect(said('warn')).toContain('chmod -R a+x');
        // "copied without the browser binary" is the diagnosis for a missing file, and its remedy -
        // copy everything again - is far more work than restoring a permission.
        expect(said('warn')).not.toContain('may be incomplete');
    });

    testOnPosix('does not call a permission lost that belongs to another account', async () => {
        // The permission is there, so the command that restores one could leave everything as it
        // was, and the same message would come back.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);
        refuse(SOMEBODY_ELSES);

        await detectAvailableBrowser({ browser: 'chrome' });

        expect(said('warn')).toContain('this account is not allowed to run: 138.0.7204.94');
        expect(said('warn')).toContain('noexec');
        expect(said('warn')).not.toContain('chmod');
    });

    testOnPosix('says that the needed build is there, however many others would work', async () => {
        // The ordinary upgrade: the old browser works, and the new one was copied in beside it
        // without its permission. "No cached build matches" would deny the copy that the
        // administrator just made, and no download follows - `browser install` refuses it.
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94'),
            cachedBrowser('chrome', '151.0.7922.71'),
        ]);
        refuse(LOST, '151.0.7922.71');

        const found = await detectAvailableBrowser(
            { browser: 'chrome', browserVersion: 'recommended' },
            '151.0.7922.71'
        );

        expect(found).toBeNull();
        expect(logger.warn.mock.calls.map(([msg]) => msg)).toEqual([
            expect.stringMatching(/not marked as executable.*: 151\.0\.7922\.71\. .*chmod -R a\+x/),
            'This run needs --browser-version "recommended" (build 151.0.7922.71). ' +
                'Other cached chrome builds that this machine can run: 138.0.7204.94. ' +
                'Set --browser-version to one of those build ids to use it instead.',
        ]);
    });

    testOnPosix('keeps quiet about a build that the run did not need', async () => {
        // The needed build is not here, and the download that this announces does happen.
        getInstalledBrowsers.mockResolvedValue([
            cachedBrowser('chrome', '138.0.7204.94'),
            cachedBrowser('chrome', '137.0.7100.10'),
        ]);
        refuse(LOST, '137.0.7100.10');

        await detectAvailableBrowser({ browser: 'chrome' }, '151.0.7922.71');

        expect(said('warn')).toContain('No cached chrome build matches build 151.0.7922.71');
        expect(said('warn')).toContain('will now try to download');
        expect(said('warn')).not.toContain('137.0.7100.10');
    });
});

describe('detectAvailableBrowser — an explicitly named browser', () => {
    test('prefers --browser-executable-path over PUPPETEER_EXECUTABLE_PATH', async () => {
        // Which is also how a container user overrides the browser the Docker image sets.
        process.env.PUPPETEER_EXECUTABLE_PATH = '/usr/bin/chromium';
        fs.existsSync.mockReturnValue(true);

        const result = await detectAvailableBrowser({
            browser: 'chrome',
            browserExecutablePath: '/opt/edge',
        });

        expect(result.executablePath).toBe(path.resolve('/opt/edge'));
        expect(result.source).toBe('system');
    });

    test('throws when an explicitly named executable is missing', async () => {
        // The asymmetry with PUPPETEER_EXECUTABLE_PATH is deliberate: naming a path with a
        // Butler Sheet Icons option states an intent, and downloading a different browser
        // instead is a compliance problem in a regulated estate - and offline, a guaranteed
        // failure reported as something else entirely.
        fs.existsSync.mockReturnValue(false);

        await expect(
            detectAvailableBrowser({ browser: 'chrome', browserExecutablePath: '/nope/chrome' })
        ).rejects.toThrow(BrowserNotFoundError);
    });

    test('never consults the cache when an explicit executable is missing', async () => {
        fs.existsSync.mockReturnValue(false);
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        await detectAvailableBrowser({
            browser: 'chrome',
            browserExecutablePath: '/nope/chrome',
        }).catch(() => undefined);

        expect(getInstalledBrowsers).not.toHaveBeenCalled();
    });

    test('names the path and the way out when an explicit executable is missing', async () => {
        fs.existsSync.mockReturnValue(false);

        const err = await detectAvailableBrowser({
            browser: 'chrome',
            browserExecutablePath: '/nope/chrome',
        }).catch((caught) => caught);

        expect(err.message).toContain('/nope/chrome');
        expect(err.message).toContain('--browser-executable-path');
    });

    test('does not also log the failure it is throwing', async () => {
        // `logError` renders an error together with its whole cause chain, so the caller that
        // attaches the app context prints this message in full. Logging it here as well is how
        // one failure ends up described twice - the symptom issue #785 is about.
        fs.existsSync.mockReturnValue(false);

        await detectAvailableBrowser({
            browser: 'chrome',
            browserExecutablePath: '/nope/chrome',
        }).catch(() => undefined);

        expect(logger.error).not.toHaveBeenCalled();
    });

    test('quotes a relative path as it was written, not as it resolved', async () => {
        // An operator hunting through a unit file cannot find an absolute path they never typed.
        process.env.PUPPETEER_EXECUTABLE_PATH = 'browsers/chrome';
        fs.existsSync.mockReturnValue(false);
        getInstalledBrowsers.mockResolvedValue([]);

        await detectAvailableBrowser({ browser: 'chrome' });

        const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
        expect(warned).toContain('"browsers/chrome"');
    });

    test.each([
        [
            '--browser-executable-path',
            { browserExecutablePath: '/opt/edge' },
            'Remove --browser-executable-path',
        ],
        ['PUPPETEER_EXECUTABLE_PATH', {}, 'Unset PUPPETEER_EXECUTABLE_PATH'],
    ])(
        'warns that %s overrides an exact --browser-version, and names what to remove',
        async (_label, extra, remedy) => {
            // Untested until now, and the wording is quoted verbatim by a published doc page.
            process.env.PUPPETEER_EXECUTABLE_PATH = '/opt/edge';
            fs.existsSync.mockReturnValue(true);

            await detectAvailableBrowser({
                browser: 'chrome',
                browserVersion: '121.0.6167.85',
                ...extra,
            });

            const warned = logger.warn.mock.calls.map(([msg]) => msg).join('\n');
            expect(warned).toContain('overrides --browser-version "121.0.6167.85"');
            expect(warned).toContain(remedy);
        }
    );

    test('says nothing about a version keyword being overridden', async () => {
        // A keyword is Butler Sheet Icons' own choice, so overriding it is unremarkable.
        process.env.PUPPETEER_EXECUTABLE_PATH = '/opt/edge';
        fs.existsSync.mockReturnValue(true);

        await detectAvailableBrowser({ browser: 'chrome', browserVersion: 'recommended' });

        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('still falls through to the cache when PUPPETEER_EXECUTABLE_PATH is missing', async () => {
        // Unchanged legacy behaviour, and the Docker documentation depends on it.
        process.env.PUPPETEER_EXECUTABLE_PATH = '/nope/chromium';
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result.source).toBe('cache');
    });
});

describe('detectAvailableBrowser — system browser', () => {
    test('prefers PUPPETEER_EXECUTABLE_PATH and does not consult the cache', async () => {
        // Compared and asserted through `path.resolve`, never against the literal. The resolver
        // resolves a configured path, and `path.resolve('/usr/bin/chromium-browser')` is
        // `C:\usr\bin\chromium-browser` on Windows - so a hardcoded POSIX comparison here
        // matched nothing there, detection fell through to the cache, and this test failed on
        // the Windows runner alone.
        const configuredPath = '/usr/bin/chromium-browser';
        const resolvedPath = path.resolve(configuredPath);

        process.env.PUPPETEER_EXECUTABLE_PATH = configuredPath;
        fs.existsSync.mockImplementation(
            (candidate) => candidate === resolvedPath || String(candidate).startsWith('/cache/')
        );

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result).toEqual({
            executablePath: resolvedPath,
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        expect(getInstalledBrowsers).not.toHaveBeenCalled();
    });

    test('warns and falls back to the cache when the configured path does not exist', async () => {
        process.env.PUPPETEER_EXECUTABLE_PATH = '/nope/chromium';
        // The default implementation already answers `false` for this path and `true` for the
        // cached executable. A blanket `mockReturnValue(false)` would also hide the cached build
        // and turn a fall-through test into a no-browser-anywhere test.
        getInstalledBrowsers.mockResolvedValue([cachedBrowser('chrome', '138.0.7204.94')]);

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('/nope/chromium'));
        expect(result.source).toBe('cache');
    });
});

describe('detectAvailableBrowser — failure handling', () => {
    test('returns null and logs when the cache lookup rejects', async () => {
        // Before the missing `await` was added the rejection escaped the surrounding
        // try/catch entirely and surfaced as an unhandled rejection.
        getInstalledBrowsers.mockRejectedValue(new Error('cache unreadable'));

        const result = await detectAvailableBrowser({ browser: 'chrome' });

        expect(result).toBeNull();
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('cache unreadable'));
    });
});
