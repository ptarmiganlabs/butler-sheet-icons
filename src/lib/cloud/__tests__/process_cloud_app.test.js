import path from 'path';

import {
    describe,
    test,
    expect,
    beforeAll,
    beforeEach,
    afterEach,
    afterAll,
    jest,
} from '@jest/globals';

import { withLoginForm } from '../../browser/test-helpers/login-page.js';

// Mock every dependency of processCloudApp using the ESM-native
// jest.unstable_mockModule + dynamic import pattern. This mirrors the pattern
// used in src/lib/commands/__tests__/commands.test.js and stays compatible
// with puppeteer-core v25's ESM-only package.
const mockPuppeteerCore = jest.unstable_mockModule('puppeteer-core', () => ({
    default: { launch: jest.fn() },
}));

const mockPuppeteerBrowsers = jest.unstable_mockModule('@puppeteer/browsers', () => ({
    computeExecutablePath: jest.fn().mockReturnValue('/test/browser'),
    getInstalledBrowsers: jest.fn(),
    install: jest.fn(),
    resolveBuildId: jest.fn(),
    detectBrowserPlatform: jest.fn(),
    canDownload: jest.fn(),
    uninstall: jest.fn(),
}));

const mockEnigma = jest.unstable_mockModule('enigma.js', () => ({
    default: { create: jest.fn() },
}));

const mockFs = jest.unstable_mockModule('fs', () => ({
    default: {
        mkdirSync: jest.fn(),
        existsSync: jest.fn().mockReturnValue(false),
        rmSync: jest.fn(),
    },
    mkdirSync: jest.fn(),
    existsSync: jest.fn().mockReturnValue(false),
    rmSync: jest.fn(),
}));

const mockJimp = jest.unstable_mockModule('jimp', () => ({
    Jimp: {
        read: jest.fn().mockResolvedValue({
            blur: jest.fn().mockReturnThis(),
            write: jest.fn().mockResolvedValue(true),
        }),
    },
}));

const mockGlobals = jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
    sleep: jest.fn().mockResolvedValue(undefined),
    // browser-paths.js gates the standalone cache location on this, and ESM checks
    // named exports when the module graph is linked, so leaving it out is a hard error
    // rather than an undefined.
    sendConsoleLogToStderr: () => {},
    isSea: false,
    // run-report.js (imported for the report recorders) links these two.
    getLoggingLevel: jest.fn().mockReturnValue('info'),
    setLoggingLevel: jest.fn(),
}));

const mockCloudEnigma = jest.unstable_mockModule('../cloud-enigma.js', () => ({
    setupEnigmaConnection: jest.fn().mockReturnValue({ url: 'wss://test' }),
}));

const mockCloudUpload = jest.unstable_mockModule('../cloud-upload.js', () => ({
    qscloudUploadToApp: jest.fn().mockResolvedValue(true),
}));

const mockCloudUpdateSheets = jest.unstable_mockModule('../cloud-updatesheets.js', () => ({
    qscloudUpdateSheetThumbnails: jest.fn().mockResolvedValue(1),
}));

const mockBrowserInstall = jest.unstable_mockModule('../../browser/browser-install.js', () => ({
    browserInstall: jest.fn(),
}));

const mockBrowserDetect = jest.unstable_mockModule('../../browser/browser-detect.js', () => ({
    detectAvailableBrowser: jest.fn().mockResolvedValue({
        executablePath: '/test/browser',
        source: 'system',
        browser: 'chrome',
        buildId: 'system-installed',
    }),
}));

const mockCloudDeleteThumbnails = jest.unstable_mockModule('../cloud-delete-thumbnails.js', () => ({
    // Covered in cloud_delete_thumbnails.test.js, and as a part of whole runs in
    // cloud_thumbnails_survive_failures.test.js.
    deleteUnusedCloudThumbnails: jest.fn().mockResolvedValue(new Set()),
    deleteReplacedReadableThumbnails: jest.fn().mockResolvedValue(undefined),
}));

/**
 * What `takeSheetScreenshot` resolves to for sheet `n` when capture and blur both succeed.
 *
 * The real function never resolves to anything else: a blur failure rejects. The shape matters
 * since the image transform hook (issue #1158) builds both file paths from it before the entry is
 * pushed, so a mock resolving to a bare `true` now fails the sheet rather than being waved through.
 *
 * @param {number} n - 1-based sheet number.
 *
 * @returns {{sheetPos: number, fileNameShort: string, fileNameShortBlurred: string}} The entry.
 */
const capturedFile = (n) => ({
    sheetPos: n,
    fileNameShort: `thumbnail-${n}.png`,
    fileNameShortBlurred: `thumbnail-${n}-blurred.png`,
});

const mockSheetScreenshot = jest.unstable_mockModule('../sheet-screenshot.js', () => ({
    takeSheetScreenshot: jest.fn().mockResolvedValue(capturedFile(1)),
}));

// The extension point, as the committed default describes it: no hooks. Mutable, so the image
// transform tests at the bottom of this file can install a hook and take it out again - every
// other test in this file runs as a build with none, which is the every-run case.
const extensionHooks = {};
const mockExtensions = jest.unstable_mockModule('#extensions', () => ({
    extensions: { seamVersion: 1, commands: [], options: [], hooks: extensionHooks },
}));

let fs;
let processCloudApp;
let IMAGE_TRANSFORM_CONTEXT_KEYS;
let markInterrupted;
let resetInterruptState;
let runOverAppsWithReport;
let createRunReport;
let resultExitCode;
let isSheetFailure;
let puppeteer;
let enigma;
let logger;
let browserInstall;
let detectAvailableBrowser;
let takeSheetScreenshot;
let qscloudUploadToApp;
let qscloudUpdateSheetThumbnails;

beforeAll(async () => {
    await Promise.all([
        mockPuppeteerCore,
        mockPuppeteerBrowsers,
        mockEnigma,
        mockFs,
        mockJimp,
        mockGlobals,
        mockCloudEnigma,
        mockCloudUpload,
        mockCloudUpdateSheets,
        mockBrowserInstall,
        mockBrowserDetect,
        mockCloudDeleteThumbnails,
        mockSheetScreenshot,
        mockExtensions,
    ]);

    puppeteer = (await import('puppeteer-core')).default;
    enigma = (await import('enigma.js')).default;
    ({ logger } = await import('../../../globals.js'));
    ({ browserInstall } = await import('../../browser/browser-install.js'));
    ({ detectAvailableBrowser } = await import('../../browser/browser-detect.js'));
    ({ takeSheetScreenshot } = await import('../sheet-screenshot.js'));
    fs = (await import('fs')).default;
    ({ qscloudUploadToApp } = await import('../cloud-upload.js'));
    ({ qscloudUpdateSheetThumbnails } = await import('../cloud-updatesheets.js'));
    ({ processCloudApp } = await import('../process-cloud-app.js'));
    ({ IMAGE_TRANSFORM_CONTEXT_KEYS } = await import('../../extensions/apply.js'));
    ({ markInterrupted, resetInterruptState } = await import('../../util/interrupt.js'));
    ({ runOverAppsWithReport, createRunReport } = await import('../../util/run-report.js'));
    ({ resultExitCode, isSheetFailure } = await import('../../util/run-outcome.js'));
});

describe('process-cloud-app.js — puppeteer launch and click options', () => {
    const defaultOptions = {
        tenanturl: 'test-tenant.eu.qlikcloud.com',
        apikey: 'test-api-key',
        imagedir: './img',
        logonuserid: 'test-user',
        logonpwd: 'password',
        collectionid: '',
        appid: 'test-app-id',
        includesheetpart: '1',
        schemaversion: '12.612.0',
        browser: 'chrome',
        browserVersion: 'recommended',
        headless: true,
        pagewait: 0,
        loglevel: 'info',
        excludeSheetStatus: ['private'],
        excludeSheetNumber: [],
        excludeSheetTitle: [],
        // Off in the shared fixture, on by default in the product. The after-capture opens a
        // *second* browser session, which would double the launch/close counts that the
        // lifecycle tests in this file assert on. It gets its own describe block below.
        captureOverviewAfter: false,
    };

    const defaultSaasInstance = {
        Get: jest.fn(),
    };

    /**
     * Build a mock sheet main-part handle that resolves `screenshot()` to true.
     *
     * @returns {object} Mock sheet main part with a `screenshot` method.
     */
    function buildMockSheetMainPart() {
        return {
            screenshot: jest.fn().mockResolvedValue(true),
        };
    }

    /**
     * Build a fully-wired mock Puppeteer page with jest.fn for every method.
     *
     * @returns {object} Mock page exposing every method invoked by processCloudApp.
     */
    function buildMockPage() {
        return withLoginForm(
            {
                // Sheet-loading detection (#1119). Defaults to "not loading" so every
                // existing test describes a sheet that had finished rendering.
                evaluate: jest.fn().mockResolvedValue(false),
                setViewport: jest.fn().mockResolvedValue(true),
                setDefaultTimeout: jest.fn().mockResolvedValue(true),
                goto: jest.fn().mockResolvedValue(true),
                waitForNavigation: jest.fn().mockResolvedValue(true),
                screenshot: jest.fn().mockResolvedValue(true),
                click: jest.fn().mockResolvedValue(true),
                keyboard: { type: jest.fn().mockResolvedValue(true) },
                waitForSelector: jest.fn().mockResolvedValue(true),
                // A successful form login leaves no login form behind, which is what the
                // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                $: jest
                    .fn()
                    .mockImplementation((selector) =>
                        Promise.resolve(
                            selector === '[id="1-email"]' ? null : buildMockSheetMainPart()
                        )
                    ),
                $$: jest.fn().mockResolvedValue([{ click: jest.fn().mockResolvedValue(true) }]),
            },
            '[id="1-email"]'
        );
    }

    /**
     * Build a mock Puppeteer browser whose `newPage()` returns a mock page.
     *
     * The returned browser carries the underlying page on `_page` so tests can
     * inspect call arguments after `processCloudApp` has run.
     *
     * @returns {object} Mock browser with `_page` and standard Puppeteer methods.
     */
    function buildMockBrowser() {
        const page = buildMockPage();
        return {
            newPage: jest.fn().mockResolvedValue(page),
            close: jest.fn().mockResolvedValue(true),
            // launchBrowserForApp health checks the browser and listens for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            _page: page,
        };
    }

    /**
     * Wire the SaaS `Get` mock to return canned responses for the two endpoints
     * `processCloudApp` calls: media list (no thumbnails) and app metadata.
     *
     * @returns {void}
     */
    function wireSaasGet() {
        defaultSaasInstance.Get.mockImplementation((path) => {
            if (path.includes('media/list') && !path.includes('thumbnails')) {
                return Promise.resolve([]);
            }
            if (path.includes('apps/test-app-id') && !path.includes('media')) {
                return Promise.resolve({
                    attributes: { name: 'Test App', published: true, publishTime: null },
                });
            }
            return Promise.resolve({});
        });
    }

    /**
     * Wire the Enigma.js mocks (session → global → app → generic list) so that
     * `processCloudApp` traverses the sheet-listing path successfully.
     *
     * @returns {void}
     */
    function wireEnigmaSession() {
        const mockSheetList = {
            qAppObjectList: {
                qItems: [
                    {
                        qInfo: { qId: 'engine-sheet-id-1' },
                        qMeta: {
                            title: 'Sheet 1',
                            description: 'First sheet',
                            approved: false,
                            published: false,
                        },
                        qData: { rank: 1, showCondition: null },
                    },
                ],
            },
        };
        const mockGenericListObj = {
            getLayout: jest.fn().mockResolvedValue(mockSheetList),
            evaluateEx: jest
                .fn()
                .mockResolvedValue({ qValue: 0, qIsNumeric: true, qText: '0', qNumber: 0 }),
        };
        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue(mockGenericListObj),
            openDoc: jest.fn(),
            getObject: jest.fn().mockResolvedValue(buildMockSheetMainPart()),
            evaluateEx: jest
                .fn()
                .mockResolvedValue({ qValue: 0, qIsNumeric: true, qText: '0', qNumber: 0 }),
        };
        const mockGlobal = {
            engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '1.0.0' }),
            openDoc: jest.fn().mockResolvedValue(mockApp),
        };
        const mockSession = {
            open: jest.fn().mockResolvedValue(mockGlobal),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        };
        enigma.create.mockResolvedValue(mockSession);
        mockSession._app = mockApp;

        return mockSession;
    }

    /**
     * Wire SaaS, Enigma, and puppeteer.launch with a single mock browser that
     * exposes its underlying page on `_page` for inspection.
     *
     * @returns {object} The mock browser returned by `puppeteer.launch`.
     */
    function setupHappyPath() {
        wireSaasGet();
        wireEnigmaSession();
        const browser = buildMockBrowser();
        puppeteer.launch.mockResolvedValue(browser);
        return browser;
    }

    test('launches puppeteer with v25-compatible options (headless: true, acceptInsecureCerts)', async () => {
        setupHappyPath();

        await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

        expect(puppeteer.launch).toHaveBeenCalledTimes(1);
        expect(puppeteer.launch).toHaveBeenCalledWith(
            expect.objectContaining({
                executablePath: '/test/browser',
                headless: true,
                acceptInsecureCerts: true,
            })
        );
        expect(puppeteer.launch).not.toHaveBeenCalledWith(
            expect.objectContaining({ ignoreHTTPSErrors: expect.anything() })
        );
    });

    test('fails the app with what Qlik Sense said, before any sheet (#1165)', async () => {
        const browser = setupHappyPath();
        browser._page.evaluate.mockImplementation(async (_fn, arg) =>
            String(arg).includes('alert-dialog-content')
                ? ['An error occurred', 'Access is denied.']
                : false
        );

        await expect(
            processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
        ).rejects.toThrow(
            'Qlik Sense showed an error message instead of the app: "An error occurred: Access is denied."'
        );

        const opened = browser._page.goto.mock.calls.map((call) => String(call[0]));
        expect(opened.filter((url) => url.includes('/sheet/'))).toEqual([]);
        expect(browser.close).toHaveBeenCalled();
    });

    test('passes button: "left", delay: 10 to page.click (no clickCount in v25 shape)', async () => {
        const browser = setupHappyPath();

        await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

        const clickOpts = browser._page.click.mock.calls
            .map((call) => call[1])
            .filter((opts) => opts !== undefined);

        expect(clickOpts.length).toBeGreaterThan(0);
        for (const opts of clickOpts) {
            expect(opts).toEqual(
                expect.objectContaining({
                    button: 'left',
                    delay: 10,
                })
            );
            expect(opts).not.toHaveProperty('clickCount');
        }
    });

    test('closes the enigma session without branching on its resolved value', async () => {
        setupHappyPath();

        await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

        const session = await enigma.create.mock.results[0].value;
        expect(session.close).toHaveBeenCalled();

        // The removed `else` branch logged this on any non-true resolution. enigma.js always
        // resolves close() truthy, so it only ever fired on a misreading of the contract.
        const logged = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
        expect(logged).not.toContain('Error closing session');
    });

    describe('--skip-login (issue #890)', () => {
        beforeEach(() => {
            jest.clearAllMocks();
            detectAvailableBrowser.mockResolvedValue({
                executablePath: '/test/browser',
                source: 'system',
                browser: 'chrome',
                buildId: 'system-installed',
            });
            browserInstall.mockReset();
        });

        test('skips the login form when skipLogin is set', async () => {
            // The flag was read as options.skiplogin, which Commander never sets, so this branch
            // was unreachable and credentials were typed even for an operator already signed in.
            const browser = setupHappyPath();
            browser._page._signedInAlready = true;

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                skipLogin: true,
            });

            expect(browser._page.keyboard.type).not.toHaveBeenCalled();
            const atInfo = logger.info.mock.calls.map((call) => String(call[0])).join('\n');
            expect(atInfo).toContain('Skipping login as --skip-login is set to true');
        });

        test('types credentials when skipLogin is false', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                skipLogin: false,
            });

            expect(browser._page.keyboard.type).toHaveBeenCalledWith('test-user');
        });

        test('does not honour the run-together spelling', async () => {
            // Guards the fix from being "helpfully" reverted: skiplogin is not a name Commander
            // ever produces, so honouring it would resurrect the confusion behind #890.
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                skiplogin: true,
            });

            expect(browser._page.keyboard.type).toHaveBeenCalled();
        });
    });

    describe('session and sheet-list wiring', () => {
        beforeEach(() => {
            jest.clearAllMocks();
            detectAvailableBrowser.mockResolvedValue({
                executablePath: '/test/browser',
                source: 'system',
                browser: 'chrome',
                buildId: 'system-installed',
            });
            browserInstall.mockReset();
        });

        test('asks the engine for showCondition, which sheet exclusion depends on', async () => {
            // The screenshot paths need a wider projection than the other callers. Requesting the
            // default set would leave qData.showCondition undefined on every sheet, which reads as
            // "no show condition" rather than as an error - silently disabling that exclusion rule.
            const session = wireEnigmaSession();
            wireSaasGet();
            puppeteer.launch.mockResolvedValue(buildMockBrowser());

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            const qData = session._app.createSessionObject.mock.calls[0][0].qAppObjectListDef.qData;
            expect(qData).toHaveProperty('showCondition', '/showCondition');
            expect(qData).toHaveProperty('rank', '/rank');
            expect(qData).toHaveProperty('title', '/qMetaDef/title');
        });

        test('logs the created session at info, the level operators see by default', async () => {
            // The four non-screenshot callers log this at verbose; these two always logged it at
            // info, and the default log level is info. Letting the shared helper demote it would
            // remove a line from every run.
            wireEnigmaSession();
            wireSaasGet();
            puppeteer.launch.mockResolvedValue(buildMockBrowser());

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            const atInfo = logger.info.mock.calls.map((call) => String(call[0])).join('\n');
            expect(atInfo).toContain(
                'Created session to Qlik Sense Cloud tenant test-tenant.eu.qlikcloud.com'
            );
            expect(atInfo).toContain('engine version is');
        });
    });

    describe('the virtual browser is released when the app fails', () => {
        beforeEach(() => {
            jest.clearAllMocks();
            detectAvailableBrowser.mockResolvedValue({
                executablePath: '/test/browser',
                source: 'system',
                browser: 'chrome',
                buildId: 'system-installed',
            });
            browserInstall.mockReset();
        });

        test('closes the browser when a page operation throws', async () => {
            // The browser was launched ~290 lines above its close and released on the happy
            // path only, so any failure in between stranded a Chrome process for the life of
            // the run - once per failing app, at hundreds of MB each.
            const browser = setupHappyPath();
            browser._page.goto.mockRejectedValue(new Error('navigation timed out'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
            ).rejects.toThrow();

            expect(browser.close).toHaveBeenCalledTimes(1);
        });

        test('closes the browser when creating the page throws', async () => {
            const browser = setupHappyPath();
            browser.newPage.mockRejectedValue(new Error('no page for you'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
            ).rejects.toThrow();

            expect(browser.close).toHaveBeenCalledTimes(1);
        });

        test('a browser that will not close does not mask the real failure', async () => {
            const browser = setupHappyPath();
            browser._page.goto.mockRejectedValue(new Error('navigation timed out'));
            browser.close.mockRejectedValue(new Error('browser is wedged'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
            ).rejects.toThrow();

            const logged = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
            expect(logged).toContain('navigation timed out');
        });

        test('closes the browser exactly once on a clean run', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            expect(browser.close).toHaveBeenCalledTimes(1);
        });
    });

    describe('the engine session is released when the app fails', () => {
        beforeEach(() => {
            // The enclosing describe has no beforeEach, so both call counts and mock
            // implementations accumulate across its tests. clearAllMocks resets the counts but
            // deliberately keeps implementations, so the browser mocks are restored by hand.
            jest.clearAllMocks();
            detectAvailableBrowser.mockResolvedValue({
                executablePath: '/test/browser',
                source: 'system',
                browser: 'chrome',
                buildId: 'system-installed',
            });
            browserInstall.mockReset();
            qscloudUploadToApp.mockResolvedValue(true);
            qscloudUpdateSheetThumbnails.mockResolvedValue(1);
        });

        test('releases the session when the browser cannot be installed', async () => {
            // The session is opened before the browser is launched and was closed ~180 lines
            // later on the happy path only, with no finally. Every failure in between left the
            // engine websocket open for the life of the process, once per failing app.
            setupHappyPath();
            detectAvailableBrowser.mockResolvedValue(null);
            browserInstall.mockRejectedValue(new Error('network unreachable'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
            ).rejects.toThrow();

            const session = await enigma.create.mock.results[0].value;
            expect(session.close).toHaveBeenCalledTimes(1);
        });

        test('releases the session when opening a page fails', async () => {
            const browser = setupHappyPath();
            browser.newPage.mockRejectedValue(new Error('page could not be created'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
            ).rejects.toThrow();

            const session = await enigma.create.mock.results[0].value;
            expect(session.close).toHaveBeenCalledTimes(1);
        });

        test('closes the session before the thumbnails are uploaded and applied', async () => {
            // Ordering, not just occurrence. qscloudUpdateSheetThumbnails opens its own session
            // to the same app - if the close drifted below it, two engine sessions would be held
            // per app.
            const order = [];
            wireSaasGet();
            const session = wireEnigmaSession();
            puppeteer.launch.mockResolvedValue(buildMockBrowser());
            session.close.mockImplementation(async () => {
                order.push('session-close');
                return true;
            });
            qscloudUploadToApp.mockImplementation(async () => {
                order.push('upload');
                return true;
            });
            qscloudUpdateSheetThumbnails.mockImplementation(async () => {
                order.push('update');
                return true;
            });

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            expect(order).toEqual(['session-close', 'upload', 'update']);
        });

        test('opens exactly one engine session per app', async () => {
            setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            expect(enigma.create).toHaveBeenCalledTimes(1);
        });
    });

    test('reports the app context when browser installation fails', async () => {
        setupHappyPath();
        // Force the download branch, then make the install fail. browserInstall() signals
        // failure by throwing, never by returning false.
        detectAvailableBrowser.mockResolvedValue(null);
        browserInstall.mockRejectedValue(new Error('network unreachable'));

        // processCloudApp logs in detail and then rethrows, so the app loop above it can
        // count this app as failed. Isolation between apps is the loop's job, not this
        // function's - it used to swallow here, and the run reported success.
        await expect(
            processCloudApp('test-app-id', defaultSaasInstance, defaultOptions)
        ).rejects.toThrow();

        const logged = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
        expect(logged).toContain('Could not obtain a browser for Qlik Sense Cloud app test-app-id');
        expect(puppeteer.launch).not.toHaveBeenCalled();
    });

    // Issue #735. Mirrors the QSEoW twin: the after-capture is the only part of a run that
    // opens a second browser session, and it does so after the thumbnails are already
    // uploaded and assigned - which is precisely why it must never fail the run.
    describe('app overview captured after the update (#735)', () => {
        beforeEach(() => {
            // The enclosing describe has no beforeEach, so both call counts and mock
            // implementations accumulate across its tests. clearAllMocks resets the counts but
            // deliberately keeps implementations, so the browser mocks are restored by hand.
            jest.clearAllMocks();
            detectAvailableBrowser.mockResolvedValue({
                executablePath: '/test/browser',
                source: 'system',
                browser: 'chrome',
                buildId: 'system-installed',
            });
            browserInstall.mockReset();
            qscloudUploadToApp.mockResolvedValue(true);
            qscloudUpdateSheetThumbnails.mockResolvedValue(1);
        });

        afterEach(() => {
            // These tests queue one-shot launch outcomes. clearAllMocks keeps queued
            // implementations, so an unconsumed one would surface in an unrelated test
            // several describes later, where it makes no sense at all.
            puppeteer.launch.mockReset();
        });

        /**
         * Every path the run passed to `page.screenshot`.
         *
         * @param {object} browser - Mock browser returned by setupHappyPath.
         *
         * @returns {string[]} Screenshot paths, in the order they were written.
         */
        const shotPaths = (browser) => browser._page.screenshot.mock.calls.map(([arg]) => arg.path);

        test('names the main session overview after the state it shows', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, defaultOptions);

            expect(shotPaths(browser)).toContain('./img/cloud/test-app-id/overview-before.png');
        });

        test('signs in again and captures the overview when enabled', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                // The lone fixture sheet is unpublished and unapproved, so the default
                // --exclude-sheet-status private skips it and the run creates nothing. The
                // after-capture is deliberately skipped for a run that changed nothing, so
                // without this the second session could never be observed here.
                excludeSheetStatus: [],
                captureOverviewAfter: true,
            });

            expect(puppeteer.launch).toHaveBeenCalledTimes(2);
            expect(browser.close).toHaveBeenCalledTimes(2);
            expect(shotPaths(browser)).toContain('./img/cloud/test-app-id/overview-after.png');
        });

        test('captures only after the sheets have been pointed at the new thumbnails', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                // The lone fixture sheet is unpublished and unapproved, so the default
                // --exclude-sheet-status private skips it and the run creates nothing. The
                // after-capture is deliberately skipped for a run that changed nothing, so
                // without this the second session could never be observed here.
                excludeSheetStatus: [],
                captureOverviewAfter: true,
            });

            const index = browser._page.screenshot.mock.calls.findIndex(([arg]) =>
                arg.path.endsWith('overview-after.png')
            );
            const capturedAt = browser._page.screenshot.mock.invocationCallOrder[index];
            const updatedAt = qscloudUpdateSheetThumbnails.mock.invocationCallOrder[0];

            expect(capturedAt).toBeGreaterThan(updatedAt);
        });

        test('gives the second login its own screenshots rather than overwriting the first', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                // The lone fixture sheet is unpublished and unapproved, so the default
                // --exclude-sheet-status private skips it and the run creates nothing. The
                // after-capture is deliberately skipped for a run that changed nothing, so
                // without this the second session could never be observed here.
                excludeSheetStatus: [],
                captureOverviewAfter: true,
            });

            const paths = shotPaths(browser);

            expect(paths).toContain('./img/cloud/test-app-id/loginpage-after-1.png');
            expect(paths).toContain('./img/cloud/test-app-id/loginpage-after-2.png');

            expect(paths.filter((path) => path.endsWith('/loginpage-1.png'))).toHaveLength(1);
            expect(paths.filter((path) => path.endsWith('/loginpage-2.png'))).toHaveLength(1);
        });

        test('opens no second session when switched off', async () => {
            const browser = setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                excludeSheetStatus: [],
                captureOverviewAfter: false,
            });

            expect(puppeteer.launch).toHaveBeenCalledTimes(1);
            expect(shotPaths(browser)).not.toContain('./img/cloud/test-app-id/overview-after.png');
        });

        test('clears a stale after-image before attempting the capture', async () => {
            setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                excludeSheetStatus: [],
                captureOverviewAfter: true,
            });

            expect(fs.rmSync).toHaveBeenCalledWith('./img/cloud/test-app-id/overview-after.png', {
                force: true,
            });
        });

        test('survives a rejection that carries no message', async () => {
            const browser = setupHappyPath();
            // The main session gets its page; the after-capture's newPage rejects with a bare
            // undefined. Nothing between there and the caller's catch wraps it - rejecting the
            // browser launch instead would be wrapped in a CloudError and prove nothing.
            browser.newPage.mockResolvedValueOnce(browser._page);
            browser.newPage.mockRejectedValueOnce(undefined);

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, {
                    ...defaultOptions,
                    excludeSheetStatus: [],
                    captureOverviewAfter: true,
                })
            ).resolves.not.toThrow();

            const warnings = logger.warn.mock.calls.map((call) => String(call[0])).join('\n');
            expect(warnings).toContain('Could not capture the app overview after the update');
        });

        test('announces a skipped login once per app, not once per session', async () => {
            const browser = setupHappyPath();
            browser._page._signedInAlready = true;

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                excludeSheetStatus: [],
                skipLogin: true,
                captureOverviewAfter: true,
            });

            // The session helper opens both the main session and the after-capture, so a
            // notice logged inside it is printed twice for every app in a collection.
            const notices = logger.info.mock.calls
                .map((call) => String(call[0]))
                .filter((line) => line.includes('Skipping login'));

            expect(notices).toHaveLength(1);
        });

        test('warns but does not fail the run when the second session cannot start', async () => {
            const browser = setupHappyPath();
            puppeteer.launch.mockResolvedValueOnce(browser);
            puppeteer.launch.mockRejectedValueOnce(new Error('no browser available'));

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, {
                    ...defaultOptions,
                    excludeSheetStatus: [],
                    captureOverviewAfter: true,
                })
            ).resolves.not.toThrow();

            const warnings = logger.warn.mock.calls.map((call) => String(call[0])).join('\n');
            expect(warnings).toContain('Could not capture the app overview after the update');
            expect(qscloudUpdateSheetThumbnails).toHaveBeenCalled();
        });
    });

    describe('the sheet loop stops when the run is interrupted (#1107)', () => {
        afterEach(() => {
            resetInterruptState();
        });

        test('abandons the app rather than failing every remaining sheet', async () => {
            const browser = setupHappyPath();
            markInterrupted('SIGINT');

            await expect(
                processCloudApp('test-app-id', defaultSaasInstance, {
                    ...defaultOptions,
                    pagewait: 0,
                })
            ).rejects.toThrow(/abandoned when the run was interrupted/);

            // No sheet was captured, so nothing was uploaded and no sheet was
            // repointed - the app is left exactly as it was.
            expect(qscloudUploadToApp).not.toHaveBeenCalled();
            expect(qscloudUpdateSheetThumbnails).not.toHaveBeenCalled();
            expect(browser.close).toHaveBeenCalled();
        });

        test('does not report a lost engine session for a browser the shutdown closed', async () => {
            setupHappyPath();
            markInterrupted('SIGINT');

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                pagewait: 0,
            }).catch(() => {});

            const errors = logger.error.mock.calls.map(([line]) => String(line)).join('\n');
            expect(errors).not.toContain('Lost the engine session');
        });

        test('an uninterrupted run is unaffected', async () => {
            setupHappyPath();

            await processCloudApp('test-app-id', defaultSaasInstance, {
                ...defaultOptions,
                pagewait: 0,
            });

            expect(qscloudUpdateSheetThumbnails).toHaveBeenCalled();
        });
    });
});

describe('process-cloud-app.js — a sheet with no metadata does not abort the app', () => {
    const options = {
        tenanturl: 'test-tenant.eu.qlikcloud.com',
        apikey: 'test-api-key',
        imagedir: './img',
        logonuserid: 'test-user',
        logonpwd: 'password',
        appid: 'test-app-id',
        includesheetpart: '1',
        schemaversion: '12.612.0',
        browser: 'chrome',
        browserVersion: 'recommended',
        headless: true,
        pagewait: 0,
        loglevel: 'info',
        excludeSheetStatus: [],
        excludeSheetNumber: [],
        excludeSheetTitle: [],
    };

    /**
     * Builds a well-formed sheet as the engine's `SheetList` returns it.
     *
     * @param {string} id - Engine object id for the sheet.
     * @param {number} rank - Sheet rank.
     *
     * @returns {object} A sheet object with complete metadata.
     */
    const goodSheet = (id, rank) => ({
        qInfo: { qId: id },
        qMeta: { title: id, description: '', approved: false, published: false },
        qData: { rank, showCondition: null },
    });

    /**
     * Wires the full mock stack, with a caller-supplied sheet list.
     *
     * The whole stack is re-established here rather than shared with the describe block
     * above, because that block's last test leaves `detectAvailableBrowser` and
     * `browserInstall` in a failure state and this file does not reset between tests.
     *
     * @param {Array<object>} qItems - Sheets to return from the SheetList session object.
     *
     * @returns {object} The mock SaaS instance to pass to `processCloudApp`.
     */
    function setup(qItems) {
        jest.clearAllMocks();

        detectAvailableBrowser.mockResolvedValue({
            executablePath: '/test/browser',
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        takeSheetScreenshot.mockResolvedValue(capturedFile(1));
        qscloudUploadToApp.mockResolvedValue(true);
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);

        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue({
                getLayout: jest.fn().mockResolvedValue({ qAppObjectList: { qItems } }),
            }),
            evaluateEx: jest.fn().mockResolvedValue({ qIsNumeric: false, qNumber: 1 }),
        };
        enigma.create.mockResolvedValue({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '1.0.0' }),
                openDoc: jest.fn().mockResolvedValue(mockApp),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        });

        const page = withLoginForm(
            {
                setViewport: jest.fn().mockResolvedValue(true),
                setDefaultTimeout: jest.fn().mockResolvedValue(true),
                goto: jest.fn().mockResolvedValue(true),
                waitForNavigation: jest.fn().mockResolvedValue(true),
                screenshot: jest.fn().mockResolvedValue(true),
                click: jest.fn().mockResolvedValue(true),
                keyboard: { type: jest.fn().mockResolvedValue(true) },
                // A successful form login leaves no login form behind, which is what the
                // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                $: jest.fn().mockResolvedValue(null),
            },
            '[id="1-email"]'
        );
        puppeteer.launch.mockResolvedValue({
            // launchBrowserForApp health checks the browser and watches for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            newPage: jest.fn().mockResolvedValue(page),
            close: jest.fn().mockResolvedValue(true),
        });

        const saasInstance = { Get: jest.fn() };
        saasInstance.Get.mockImplementation((path) => {
            if (path.includes('media/list')) return Promise.resolve([]);
            return Promise.resolve({
                attributes: { name: 'Test App', published: false, publishTime: null },
            });
        });
        return saasInstance;
    }

    test('sorts the rank-less sheet last instead of throwing from the comparator', async () => {
        // Sorting happens before any per-sheet handling, so an unguarded read of
        // sheet.qData.rank inside the comparator aborted the app before a single
        // screenshot was taken.
        const saasInstance = setup([
            goodSheet('sheet-b', 2),
            { qInfo: { qId: 'broken' }, qMeta: { title: 'Broken' } },
            goodSheet('sheet-a', 1),
        ]);

        await processCloudApp('test-app-id', saasInstance, options);

        // The rank-less sheet sorts last but is still a real sheet, with an id and a
        // title, so it is processed like any other once the comparator stops throwing.
        const screenshotted = takeSheetScreenshot.mock.calls.map((call) => call[4].qInfo.qId);
        expect(screenshotted).toEqual(['sheet-a', 'sheet-b', 'broken']);

        const logged = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
        expect(logged).not.toContain("reading 'rank'");
    });

    test.each([
        ['--browser-page-timeout', 3, 3000],
        ['90 seconds when it is not set', undefined, 90000],
    ])('opens a sheet with the limit of %s (issue #1034)', async (_label, seconds, limit) => {
        const saasInstance = setup([goodSheet('sheet-a', 1)]);

        await processCloudApp('test-app-id', saasInstance, {
            ...options,
            browserPageTimeout: seconds,
        });

        expect(takeSheetScreenshot.mock.calls[0][8]).toBe(limit);
    });

    test('finishes the app, uploading the thumbnails it managed to create', async () => {
        // Getting past the sort is not enough on its own: the show-condition read a few
        // lines further down was unguarded too, so the app still died before the upload
        // and every screenshot taken was discarded.
        const saasInstance = setup([
            goodSheet('sheet-a', 1),
            { qInfo: { qId: 'broken' }, qMeta: { title: 'Broken' } },
        ]);

        await processCloudApp('test-app-id', saasInstance, options);

        expect(qscloudUploadToApp).toHaveBeenCalledTimes(1);

        const logged = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
        expect(logged).not.toContain("reading 'showCondition'");
    });
});

describe('process-cloud-app.js — a failed upload must not update the sheets', () => {
    /**
     * Wires just enough of the stack to reach the upload step with one sheet.
     *
     * @returns {object} The mock SaaS instance to pass to `processCloudApp`.
     */
    function setupToUploadStep() {
        jest.clearAllMocks();

        detectAvailableBrowser.mockResolvedValue({
            executablePath: '/test/browser',
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        takeSheetScreenshot.mockResolvedValue(capturedFile(1));
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);

        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue({
                getLayout: jest.fn().mockResolvedValue({
                    qAppObjectList: {
                        qItems: [
                            {
                                qInfo: { qId: 'sheet-a' },
                                qMeta: {
                                    title: 'Sheet A',
                                    description: '',
                                    approved: false,
                                    published: false,
                                },
                                qData: { rank: 1, showCondition: null },
                            },
                        ],
                    },
                }),
            }),
            evaluateEx: jest.fn().mockResolvedValue({ qIsNumeric: false, qNumber: 1 }),
        };
        enigma.create.mockResolvedValue({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '1.0.0' }),
                openDoc: jest.fn().mockResolvedValue(mockApp),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        });

        puppeteer.launch.mockResolvedValue({
            // launchBrowserForApp health checks the browser and watches for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            newPage: jest.fn().mockResolvedValue(
                withLoginForm(
                    {
                        setViewport: jest.fn().mockResolvedValue(true),
                        setDefaultTimeout: jest.fn().mockResolvedValue(true),
                        goto: jest.fn().mockResolvedValue(true),
                        waitForNavigation: jest.fn().mockResolvedValue(true),
                        screenshot: jest.fn().mockResolvedValue(true),
                        click: jest.fn().mockResolvedValue(true),
                        keyboard: { type: jest.fn().mockResolvedValue(true) },
                        // A successful form login leaves no login form behind, which is what the
                        // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                        $: jest.fn().mockResolvedValue(null),
                    },
                    '[id="1-email"]'
                )
            ),
            close: jest.fn().mockResolvedValue(true),
        });

        const saasInstance = { Get: jest.fn() };
        saasInstance.Get.mockImplementation((p) => {
            if (p.includes('media/list')) return Promise.resolve([]);
            return Promise.resolve({
                attributes: { name: 'Test App', published: false, publishTime: null },
            });
        });
        return saasInstance;
    }

    test('does not point sheets at images that failed to upload', async () => {
        // The upload used to swallow every failure and return normally, so the caller
        // went straight on to repoint every sheet at files that were never uploaded.
        // Sheets that had working icons ended up showing broken ones.
        const saasInstance = setupToUploadStep();
        qscloudUploadToApp.mockRejectedValue(new Error('Failed to upload 1 of 1 image(s)'));

        await expect(
            processCloudApp('test-app-id', saasInstance, {
                tenanturl: 'test-tenant.eu.qlikcloud.com',
                apikey: 'test-api-key',
                imagedir: './img',
                logonuserid: 'test-user',
                logonpwd: 'password',
                appid: 'test-app-id',
                includesheetpart: '1',
                schemaversion: '12.612.0',
                browser: 'chrome',
                browserVersion: 'recommended',
                headless: true,
                pagewait: 0,
                loglevel: 'info',
                excludeSheetStatus: [],
                excludeSheetNumber: [],
                excludeSheetTitle: [],
            })
        ).rejects.toThrow('Failed to upload 1 of 1 image(s)');

        expect(qscloudUploadToApp).toHaveBeenCalledTimes(1);
        expect(qscloudUpdateSheetThumbnails).not.toHaveBeenCalled();
    });
});

describe('process-cloud-app.js — a sheet whose thumbnail cannot be produced', () => {
    /**
     * Wires the stack with two sheets, both processable.
     *
     * @returns {object} The mock SaaS instance.
     */
    function setupTwoSheets() {
        jest.clearAllMocks();

        detectAvailableBrowser.mockResolvedValue({
            executablePath: '/test/browser',
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        qscloudUploadToApp.mockResolvedValue(true);
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);

        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue({
                getLayout: jest.fn().mockResolvedValue({
                    qAppObjectList: {
                        qItems: ['sheet-a', 'sheet-b'].map((id, i) => ({
                            qInfo: { qId: id },
                            qMeta: {
                                title: id,
                                description: '',
                                approved: false,
                                published: false,
                            },
                            qData: { rank: i + 1, showCondition: null },
                        })),
                    },
                }),
            }),
            evaluateEx: jest.fn().mockResolvedValue({ qIsNumeric: false, qNumber: 1 }),
        };
        enigma.create.mockResolvedValue({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '1.0.0' }),
                openDoc: jest.fn().mockResolvedValue(mockApp),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        });
        puppeteer.launch.mockResolvedValue({
            // launchBrowserForApp health checks the browser and watches for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            newPage: jest.fn().mockResolvedValue(
                withLoginForm(
                    {
                        setViewport: jest.fn().mockResolvedValue(true),
                        setDefaultTimeout: jest.fn().mockResolvedValue(true),
                        goto: jest.fn().mockResolvedValue(true),
                        waitForNavigation: jest.fn().mockResolvedValue(true),
                        screenshot: jest.fn().mockResolvedValue(true),
                        click: jest.fn().mockResolvedValue(true),
                        keyboard: { type: jest.fn().mockResolvedValue(true) },
                        // A successful form login leaves no login form behind, which is what the
                        // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                        $: jest.fn().mockResolvedValue(null),
                    },
                    '[id="1-email"]'
                )
            ),
            close: jest.fn().mockResolvedValue(true),
        });

        const saasInstance = { Get: jest.fn() };
        saasInstance.Get.mockImplementation((p2) => {
            if (p2.includes('media/list')) return Promise.resolve([]);
            return Promise.resolve({
                attributes: { name: 'Test App', published: false, publishTime: null },
            });
        });
        return saasInstance;
    }

    const OPTIONS = {
        tenanturl: 'test-tenant.eu.qlikcloud.com',
        apikey: 'test-api-key',
        imagedir: './img',
        logonuserid: 'u',
        logonpwd: 'p',
        appid: 'test-app-id',
        includesheetpart: '1',
        schemaversion: '12.612.0',
        browser: 'chrome',
        browserVersion: 'recommended',
        headless: true,
        pagewait: 0,
        loglevel: 'info',
        excludeSheetStatus: [],
        excludeSheetNumber: [],
        excludeSheetTitle: [],
    };

    test('leaves that sheet out of the files handed on for upload', async () => {
        // takeSheetScreenshot rethrows when blurring fails. --blur-sheet-* is a redaction
        // control, so the sheet must not fall back to the unredacted screenshot, and must
        // not be repointed at an image that was never produced. It keeps its old icon.
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet) =>
            sheet.qInfo.qId === 'sheet-a'
                ? Promise.reject(new Error('Failed to create blurred image'))
                : capturedFile(2)
        );

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow();

        const uploaded = qscloudUploadToApp.mock.calls[0][0];
        expect(uploaded.map((f) => f.fileNameShort)).toEqual(['thumbnail-2.png']);
    });

    test('still uploads and applies the sheets that did work', async () => {
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet) =>
            sheet.qInfo.qId === 'sheet-a'
                ? Promise.reject(new Error('Failed to create blurred image'))
                : capturedFile(2)
        );

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow();

        expect(qscloudUploadToApp).toHaveBeenCalledTimes(1);
        expect(qscloudUpdateSheetThumbnails).toHaveBeenCalledTimes(1);
    });

    test('reports the app as failed, naming the sheet count', async () => {
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet) =>
            sheet.qInfo.qId === 'sheet-a'
                ? Promise.reject(new Error('Failed to create blurred image'))
                : capturedFile(2)
        );

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow(
            'Failed to create a thumbnail for 1 of 2 sheet(s)'
        );
    });

    test('a sheet that failed leaves the app partly done: marked, with the update recorded (issue #1096)', async () => {
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet) =>
            sheet.qInfo.qId === 'sheet-a'
                ? Promise.reject(new Error('Failed to create blurred image'))
                : capturedFile(2)
        );
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
        });

        const err = await processCloudApp('test-app-id', saasInstance, OPTIONS, report).catch(
            (e) => e
        );

        // The same two facts as on QSEoW: thrown unwrapped and marked, and the update recorded
        // on the entry before the throw.
        expect(err.message).toBe(
            'Failed to create a thumbnail for 1 of 2 sheet(s) in app test-app-id'
        );
        expect(isSheetFailure(err)).toBe(true);
        expect(report.apps[0].sheetsUpdated).toBe(1);
    });
});

describe('process-cloud-app.js — the image transform hook (#1158)', () => {
    const imageTransform = jest.fn();

    /**
     * Wires the stack with two processable sheets, a capture that succeeds for both, and the hook
     * installed. Returns what a test needs to assert against: the SaaS stub, the browser the run
     * will launch, and the sheet objects the loop will hold.
     *
     * @returns {{saasInstance: object, browser: object, sheets: object[]}} The wiring.
     */
    function setupTwoSheetsWithHook() {
        jest.clearAllMocks();
        imageTransform.mockReset();
        extensionHooks.imageTransform = imageTransform;

        detectAvailableBrowser.mockResolvedValue({
            executablePath: '/test/browser',
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        qscloudUploadToApp.mockResolvedValue(true);
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet, iSheetNum) =>
            capturedFile(iSheetNum)
        );

        const sheets = ['sheet-a', 'sheet-b'].map((id, i) => ({
            qInfo: { qId: id },
            qMeta: { title: `Title ${id}`, description: '', approved: false, published: false },
            qData: { rank: i + 1, showCondition: null },
        }));
        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue({
                getLayout: jest.fn().mockResolvedValue({ qAppObjectList: { qItems: sheets } }),
            }),
            evaluateEx: jest.fn().mockResolvedValue({ qIsNumeric: false, qNumber: 1 }),
            getAppProperties: jest.fn().mockResolvedValue({ qTitle: 'Test App' }),
        };
        enigma.create.mockResolvedValue({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '12.2941.5' }),
                openDoc: jest.fn().mockResolvedValue(mockApp),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        });

        const browser = {
            // launchBrowserForApp health checks the browser and watches for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            newPage: jest.fn().mockResolvedValue(
                withLoginForm(
                    {
                        setViewport: jest.fn().mockResolvedValue(true),
                        setDefaultTimeout: jest.fn().mockResolvedValue(true),
                        goto: jest.fn().mockResolvedValue(true),
                        waitForNavigation: jest.fn().mockResolvedValue(true),
                        screenshot: jest.fn().mockResolvedValue(true),
                        click: jest.fn().mockResolvedValue(true),
                        keyboard: { type: jest.fn().mockResolvedValue(true) },
                        // A successful form login leaves no login form behind, which is what the
                        // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                        $: jest.fn().mockResolvedValue(null),
                    },
                    '[id="1-email"]'
                )
            ),
            close: jest.fn().mockResolvedValue(true),
        };
        puppeteer.launch.mockResolvedValue(browser);

        const saasInstance = { Get: jest.fn() };
        saasInstance.Get.mockImplementation((p2) => {
            if (p2.includes('media/list')) return Promise.resolve([]);
            return Promise.resolve({
                attributes: { name: 'Test App', published: false, publishTime: null },
            });
        });

        return { saasInstance, browser, sheets, mockApp };
    }

    const OPTIONS = {
        tenanturl: 'test-tenant.eu.qlikcloud.com',
        apikey: 'test-api-key',
        imagedir: './img',
        logonuserid: 'u',
        logonpwd: 'p',
        appid: 'test-app-id',
        includesheetpart: '1',
        schemaversion: '12.612.0',
        browser: 'chrome',
        browserVersion: 'recommended',
        headless: true,
        pagewait: 0,
        loglevel: 'info',
        excludeSheetStatus: [],
        excludeSheetNumber: [],
        excludeSheetTitle: [],
        captureOverviewAfter: false,
    };

    afterAll(() => {
        delete extensionHooks.imageTransform;
    });

    test.each([
        ['uses section access', { qHasSectionAccess: true }, true, ', uses section access'],
        ['does not use it', {}, false, ''],
        ['cannot be asked', new Error('no'), null, ', section access not known'],
    ])(
        'an app that %s gets its thumbnails (issue #1105)',
        async (_what, answer, expected, note) => {
            const { saasInstance, mockApp } = setupTwoSheetsWithHook();
            if (answer instanceof Error) {
                mockApp.getAppProperties.mockRejectedValue(answer);
            } else {
                mockApp.getAppProperties.mockResolvedValue(answer);
            }
            const report = createRunReport({
                command: 'qscloud create-sheet-thumbnails',
                dryRun: false,
            });

            await processCloudApp('test-app-id', saasInstance, OPTIONS, report);

            expect(report.apps[0].sectionAccess).toBe(expected);
            expect(logger.info).toHaveBeenCalledWith(
                `  "Test App" -- 2 sheet(s), not published${note}`
            );
            // Said, and nothing more: both sheets are captured like any other.
            expect(report.apps[0].sheets.map((sheet) => sheet.action)).toEqual([
                'update',
                'update',
            ]);
        }
    );

    test('names the numbers and titles that match no sheet, even if the browser never starts (issue #1280)', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        puppeteer.launch.mockRejectedValue(new Error('no browser here'));
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
        });

        await expect(
            processCloudApp(
                'test-app-id',
                saasInstance,
                {
                    ...OPTIONS,
                    blurSheetTitle: ['Title sheet-b', 'Salse'],
                    excludeSheetNumber: ['2', '7'],
                },
                report
            )
        ).rejects.toThrow();

        expect(report.apps[0].unmatchedSheetSelectors).toEqual([
            { option: 'blur-sheet-title', value: 'Salse' },
            { option: 'exclude-sheet-number', value: '7' },
        ]);
        expect(logger.info).toHaveBeenCalledWith(
            '  no sheet matches --blur-sheet-title "Salse" or --exclude-sheet-number 7'
        );
    });

    test('records each sheet with its engine id, captured or excluded (issue #1257)', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
        });

        await processCloudApp(
            'test-app-id',
            saasInstance,
            { ...OPTIONS, excludeSheetNumber: ['2'] },
            report
        );

        expect(report.apps[0].sheets.map(({ n, id, action }) => [n, id, action])).toEqual([
            [1, 'sheet-a', 'update'],
            [2, 'sheet-b', 'skip'],
        ]);
    });

    test.each([
        ['published', '2026-01-01T00:00:00.000Z', ['update', 'update']],
        ['not published', null, ['blur', 'update']],
    ])(
        '--blur-sheet-status public goes by whether the app is %s',
        async (_what, publishTime, expected) => {
            const { saasInstance, sheets, mockApp } = setupTwoSheetsWithHook();
            // A sheet that is to be blurred is asked for the image it shows now.
            mockApp.getObject = jest.fn().mockResolvedValue({
                getProperties: jest.fn().mockResolvedValue({}),
            });
            const answer = saasInstance.Get.getMockImplementation();
            saasInstance.Get.mockImplementation(async (path) => {
                const body = await answer(path);
                return body.attributes ? { attributes: { ...body.attributes, publishTime } } : body;
            });
            // A public sheet, if the app is not published. Otherwise one that a user added to it.
            Object.assign(sheets[0].qMeta, { published: true, approved: false });
            const report = createRunReport({
                command: 'qscloud create-sheet-thumbnails',
                dryRun: false,
            });

            await processCloudApp(
                'test-app-id',
                saasInstance,
                { ...OPTIONS, blurSheetStatus: ['public'] },
                report
            );

            expect(report.apps[0].sheets.map(({ action }) => action)).toEqual(expected);
        }
    );

    test("is called once per captured sheet, with both files as absolute paths and the loop's own context", async () => {
        const { saasInstance, browser, sheets } = setupTwoSheetsWithHook();

        await processCloudApp('test-app-id', saasInstance, OPTIONS);

        expect(imageTransform).toHaveBeenCalledTimes(2);

        const [images, context] = imageTransform.mock.calls[0];
        // Absolute, and exactly the files the upload step goes on to read: `<imagedir>/cloud/<app>/`
        // plus the names the capture returned.
        expect(images).toEqual({
            image: path.resolve('./img', 'cloud', 'test-app-id', 'thumbnail-1.png'),
            blurredImage: path.resolve('./img', 'cloud', 'test-app-id', 'thumbnail-1-blurred.png'),
        });
        // Exactly the documented keys - the list both pipelines are held to, so a field added to one
        // platform's literal and not the other's fails here rather than surfacing as `undefined`.
        expect(Object.keys(context)).toEqual([...IMAGE_TRANSFORM_CONTEXT_KEYS]);
        expect(context.platform).toBe('cloud');
        expect(context.appId).toBe('test-app-id');
        expect(context.sheetPos).toBe(1);
        // The loop's own object, not a copy - so qMeta.title and qMeta.description are the ones the
        // loop logs.
        expect(context.sheet).toBe(sheets[0]);
        expect(context.blurSheet).toBe(false);
        expect(context.browser).toBe(browser);
        expect(context.options).toBe(OPTIONS);
        expect(context.logger).toBe(logger);

        expect(imageTransform.mock.calls[1][1]).toMatchObject({ sheetPos: 2, sheet: sheets[1] });
    });

    test('runs while the browser is still open and before anything is uploaded', async () => {
        const { saasInstance, browser } = setupTwoSheetsWithHook();
        const seen = [];
        imageTransform.mockImplementation(async () => {
            seen.push({
                browserClosed: browser.close.mock.calls.length > 0,
                uploaded: qscloudUploadToApp.mock.calls.length > 0,
            });
        });

        await processCloudApp('test-app-id', saasInstance, OPTIONS);

        expect(seen).toEqual([
            { browserClosed: false, uploaded: false },
            { browserClosed: false, uploaded: false },
        ]);
    });

    test('is not called for an excluded sheet', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();

        await processCloudApp('test-app-id', saasInstance, {
            ...OPTIONS,
            excludeSheetNumber: ['1'],
        });

        expect(imageTransform).toHaveBeenCalledTimes(1);
        expect(imageTransform.mock.calls[0][1].sheetPos).toBe(2);
    });

    test('a hook that throws fails that sheet the way a failed capture does, and the run goes on', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        imageTransform.mockImplementation(async (images, { sheetPos }) => {
            if (sheetPos === 1) {
                throw new Error('transform exploded');
            }
        });

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow(
            'Failed to create a thumbnail for 1 of 2 sheet(s) in app test-app-id'
        );

        // The sheet never entered the upload list - it keeps the icon it had - and the one that
        // worked was still uploaded and applied.
        const uploaded = qscloudUploadToApp.mock.calls[0][0];
        expect(uploaded.map((f) => f.fileNameShort)).toEqual(['thumbnail-2.png']);
        expect(qscloudUpdateSheetThumbnails).toHaveBeenCalledTimes(1);

        // Two lines: the hook's own error, with the stage named (and its stack at debug); then the
        // loop's existing per-sheet line, carrying the neutral wrapper message.
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringMatching(
                /^IMAGE TRANSFORM: Failed to transform the images of sheet 1 in app test-app-id: transform exploded/
            )
        );
        expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('transform exploded'));
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringMatching(
                /Failed to create a thumbnail for sheet 1 .*Image transform failed \(see the IMAGE TRANSFORM error above\)/
            )
        );
    });

    // runOverSheets classifies a callback's error by its wording - `timeout`, `target closed`,
    // ECONNREFUSED and friends mean "lost the engine session, abandon the app". A transform that
    // renders in a page of its own fails with exactly those words. The wrapper in runImageTransform
    // is what keeps such a failure on the per-sheet path; this is the end-to-end proof.
    test('a hook error worded like a lost session still fails only that sheet', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        imageTransform.mockImplementation(async (images, { sheetPos }) => {
            if (sheetPos === 1) {
                throw new Error('Navigation timeout of 30000 ms exceeded');
            }
        });

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow(
            'Failed to create a thumbnail for 1 of 2 sheet(s) in app test-app-id'
        );

        // Sheet 2 was still captured and uploaded; nothing said the session was lost.
        expect(imageTransform).toHaveBeenCalledTimes(2);
        const uploaded = qscloudUploadToApp.mock.calls[0][0];
        expect(uploaded.map((f) => f.fileNameShort)).toEqual(['thumbnail-2.png']);
        expect(logger.error).not.toHaveBeenCalledWith(
            expect.stringMatching(/Lost the engine session/)
        );
    });

    // The QSEoW twin has the same case for its blur step; here capture and blur are one call that
    // rejects as a unit, and the hook must not see a sheet that never produced both files.
    test('is not called for a sheet whose capture or blur rejected', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet, iSheetNum) =>
            iSheetNum === 1
                ? Promise.reject(new Error('Failed to create blurred image'))
                : capturedFile(iSheetNum)
        );

        await expect(processCloudApp('test-app-id', saasInstance, OPTIONS)).rejects.toThrow(
            'Failed to create a thumbnail for 1 of 2 sheet(s)'
        );

        expect(imageTransform).toHaveBeenCalledTimes(1);
        expect(imageTransform.mock.calls[0][1].sheetPos).toBe(2);
    });

    test('a build with no hook behaves exactly as before', async () => {
        const { saasInstance } = setupTwoSheetsWithHook();
        delete extensionHooks.imageTransform;

        await processCloudApp('test-app-id', saasInstance, OPTIONS);

        expect(imageTransform).not.toHaveBeenCalled();
        const uploaded = qscloudUploadToApp.mock.calls[0][0];
        expect(uploaded.map((f) => f.fileNameShort)).toEqual([
            'thumbnail-1.png',
            'thumbnail-2.png',
        ]);
    });
});

describe('process-cloud-app.js — an interrupt inside the sheet loop (#1210)', () => {
    const OPTIONS = {
        tenanturl: 'test-tenant.eu.qlikcloud.com',
        apikey: 'test-api-key',
        imagedir: './img',
        logonuserid: 'u',
        logonpwd: 'p',
        appid: 'test-app-id',
        includesheetpart: '1',
        schemaversion: '12.612.0',
        browser: 'chrome',
        browserVersion: 'recommended',
        headless: true,
        pagewait: 0,
        loglevel: 'info',
        excludeSheetStatus: [],
        excludeSheetNumber: [],
        excludeSheetTitle: [],
        captureOverviewAfter: false,
    };

    /**
     * Wires the stack with two processable sheets. What a sheet capture does is left to the
     * test, through the `takeSheetScreenshot` mock.
     *
     * @returns {object} The mock SaaS instance.
     */
    function setupTwoSheets() {
        jest.clearAllMocks();

        detectAvailableBrowser.mockResolvedValue({
            executablePath: '/test/browser',
            source: 'system',
            browser: 'chrome',
            buildId: 'system-installed',
        });
        qscloudUploadToApp.mockResolvedValue(true);
        qscloudUpdateSheetThumbnails.mockResolvedValue(1);

        const mockApp = {
            createSessionObject: jest.fn().mockResolvedValue({
                getLayout: jest.fn().mockResolvedValue({
                    qAppObjectList: {
                        qItems: ['sheet-a', 'sheet-b'].map((id, i) => ({
                            qInfo: { qId: id },
                            qMeta: {
                                title: id,
                                description: '',
                                approved: false,
                                published: false,
                            },
                            qData: { rank: i + 1, showCondition: null },
                        })),
                    },
                }),
            }),
            evaluateEx: jest.fn().mockResolvedValue({ qIsNumeric: false, qNumber: 1 }),
        };
        enigma.create.mockResolvedValue({
            open: jest.fn().mockResolvedValue({
                engineVersion: jest.fn().mockResolvedValue({ qComponentVersion: '1.0.0' }),
                openDoc: jest.fn().mockResolvedValue(mockApp),
            }),
            close: jest.fn().mockResolvedValue(true),
            on: jest.fn(),
        });
        puppeteer.launch.mockResolvedValue({
            // launchBrowserForApp health checks the browser and watches for an unexpected
            // disconnect, so a browser-shaped mock has to answer both (issue #878).
            version: jest.fn().mockResolvedValue('Chrome/150.0.7871.24'),
            on: jest.fn(),
            newPage: jest.fn().mockResolvedValue(
                withLoginForm(
                    {
                        setViewport: jest.fn().mockResolvedValue(true),
                        setDefaultTimeout: jest.fn().mockResolvedValue(true),
                        goto: jest.fn().mockResolvedValue(true),
                        waitForNavigation: jest.fn().mockResolvedValue(true),
                        screenshot: jest.fn().mockResolvedValue(true),
                        click: jest.fn().mockResolvedValue(true),
                        keyboard: { type: jest.fn().mockResolvedValue(true) },
                        // A successful form login leaves no login form behind, which is what the
                        // post-login assertion in browser/form-login.js checks for (#1087 phase 1).
                        $: jest.fn().mockResolvedValue(null),
                    },
                    '[id="1-email"]'
                )
            ),
            close: jest.fn().mockResolvedValue(true),
        });

        const saasInstance = { Get: jest.fn() };
        saasInstance.Get.mockImplementation((p2) => {
            if (p2.includes('media/list')) return Promise.resolve([]);
            return Promise.resolve({
                attributes: { name: 'Test App', published: false, publishTime: null },
            });
        });
        return saasInstance;
    }

    /**
     * Runs the app through the real report loop, the way the create-sheet-thumbnails worker does,
     * so the verdict is decided by the same code an operator's run goes through.
     *
     * @param {object} saasInstance - From {@link setupTwoSheets}.
     *
     * @returns {Promise<boolean>} The run's result.
     */
    const runApp = (saasInstance) =>
        runOverAppsWithReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
            appIds: ['test-app-id'],
            namedAppIds: ['test-app-id'],
            selectorAppIds: [],
            selector: null,
            rung: 'plain',
            plan: { writes: { kind: 'thumbnails', publishedAppCount: 0 } },
            logPrefix: { plan: 'CLOUD PLAN APP', process: 'CLOUD PROCESS APP' },
            emptySelectionHint: '',
            planApp: jest.fn(),
            processApp: (appId, report) => processCloudApp(appId, saasInstance, OPTIONS, report),
        });

    afterEach(() => {
        resetInterruptState();
        takeSheetScreenshot.mockResolvedValue(capturedFile(1));
    });

    test('a sheet that failed before the interrupt leaves the app failed, not partly done (issue #1096)', async () => {
        // The QSEoW twin's case: sheet 1 fails on its own, the signal arrives during sheet 2, and
        // the app stops before the upload, so nothing landed.
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(async (page, url, dir, appId, sheet, iSheetNum) => {
            if (iSheetNum === 1) {
                throw new Error('Screenshot failed: element has zero width');
            }
            markInterrupted('SIGINT');
            throw new Error('Protocol error (Page.captureScreenshot): Target closed');
        });
        let seen;

        const result = await runOverAppsWithReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
            appIds: ['test-app-id'],
            namedAppIds: ['test-app-id'],
            selectorAppIds: [],
            selector: null,
            rung: 'plain',
            plan: { writes: { kind: 'thumbnails', publishedAppCount: 0 } },
            logPrefix: { plan: 'CLOUD PLAN APP', process: 'CLOUD PROCESS APP' },
            emptySelectionHint: '',
            planApp: jest.fn(),
            processApp: (appId, report) => {
                seen = report;
                return processCloudApp(appId, saasInstance, OPTIONS, report);
            },
        });

        expect(resultExitCode(result)).toBe(130);
        expect(result).toMatchObject({ interrupted: true, failed: 1, partial: 0, abandoned: 0 });
        expect(seen.apps[0]).toMatchObject({ failed: true, partial: false });
        // Nothing was recorded as landed: the processor never reached recordAppOutcome.
        expect(seen.apps[0].sheetsUpdated).toBeUndefined();
        expect(qscloudUploadToApp).not.toHaveBeenCalled();
        expect(qscloudUpdateSheetThumbnails).not.toHaveBeenCalled();
    });

    test.each([
        [
            'while a sheet is being captured',
            async () => {
                // What closing the browser under the run does to the capture in flight.
                markInterrupted('SIGINT');
                throw new Error('Protocol error (Page.captureScreenshot): Target closed');
            },
        ],
        [
            'between two sheets',
            async (page, url, dir, appId, sheet, iSheetNum) => {
                // The capture finishes; the loop stops at the next sheet's boundary instead.
                markInterrupted('SIGINT');
                return capturedFile(iSheetNum);
            },
        ],
    ])('an app stopped %s is reported as interrupted, not failed', async (_label, capture) => {
        const saasInstance = setupTwoSheets();
        takeSheetScreenshot.mockImplementation(capture);

        // Graded as an interrupted run (issue #1090): the signal's own code, with the app counted
        // as abandoned rather than failed.
        const result = await runApp(saasInstance);
        expect(resultExitCode(result)).toBe(130);
        expect(result).toMatchObject({ interrupted: true, failed: 0, abandoned: 1 });

        // The verdict's `apps` line - the plan block has one of its own.
        const verdict = logger.info.mock.calls
            .map(([line]) => String(line))
            .filter((line) => /^ {2}apps +\d+ ok/.test(line));
        expect(verdict).toEqual(['  apps          0 ok, 1 interrupted']);
        // Nothing went wrong, so nothing may say it did - neither the processor's own catch nor
        // the app loop.
        expect(logger.error).not.toHaveBeenCalled();
        // And nothing was written: no upload, no sheet repointed.
        expect(qscloudUploadToApp).not.toHaveBeenCalled();
        expect(qscloudUpdateSheetThumbnails).not.toHaveBeenCalled();
    });
});
