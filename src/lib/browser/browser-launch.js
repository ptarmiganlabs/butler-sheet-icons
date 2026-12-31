import puppeteer from 'puppeteer-core';
import fs from 'fs';
import {
    resolveBrowserCacheDirForWriting,
    resolveExecutablePathOverride,
} from './browser-paths.js';
import { computeExecutablePath } from '@puppeteer/browsers';

import { logger } from '../../globals.js';
import { detectAvailableBrowser } from './browser-detect.js';
import { browserInstall } from './browser-install.js';
import {
    resolveBrowserVersion,
    isVersionKeyword,
    isVersionLookupFailure,
    VERSION_RECOMMENDED,
} from './browser-version.js';
import { parseHeadlessOption } from '../util/headless-option.js';
import { activeLiveView } from '../util/run-live.js';
import { markReported } from '../util/reported-error.js';
import { logError } from '../util/log-error.js';
import { registerInterruptAction, interruptAbortSignal } from '../util/interrupt.js';
import { isPuppeteerError } from '../util/sheet-failure-evidence.js';

/**
 * The flag that keeps the browser off the GPU, and the one `--browser-gpu` takes out (issue #1235).
 *
 * Without a GPU, Chrome offers no WebGL at all - not even in a visible window on a Mac that has
 * one - so a chart that draws with WebGL (the Network.qs extension, for example) shows its own error
 * message in the thumbnail instead of the chart.
 *
 * It stays in by default. A GPU driver on a server or in a container is a common source of browser
 * crashes and hangs, and most sheets draw without WebGL, so leaving the GPU alone is the safer
 * default for the many who do not need it.
 */
export const DISABLE_GPU_ARG = '--disable-gpu';

/**
 * The flags `--browser-gpu` adds once {@link DISABLE_GPU_ARG} is gone (issue #1235).
 *
 * Measured, not assumed, on Chrome 151 for Testing on an Apple M4 Max, headless and in a visible
 * window, with and without `--single-process`:
 *
 * - with `--disable-gpu` (today's default): no WebGL and no WebGL 2, in every mode;
 * - without it: WebGL 2 on the Metal renderer, in every mode - `--single-process` does not stop it
 *   on a blank page, and `--enable-gpu` made no difference, which is why it is not here. A real
 *   run is another matter: `buildBrowserArgs` leaves `--single-process` out when the GPU is on,
 *   and says why;
 * - `--enable-unsafe-swiftshader` on top: still the Metal renderer. Chrome prefers the GPU, and uses
 *   SwiftShader only when there is none it can use.
 *
 * `--enable-unsafe-swiftshader` is what makes the option useful where most Sense servers run: a VM
 * or a container with no GPU at all. There, WebGL can only be drawn in software, by SwiftShader, and
 * since Chrome 137 Chrome does that only when this flag asks it to. "Unsafe" is Chrome's word for
 * running untrusted web content through SwiftShader's JIT. Butler Sheet Icons opens only the Sense
 * server it was pointed at, and whatever that server's sheets and extensions load, and it already
 * launches with `--no-sandbox` - so the flag adds little to what is already accepted.
 */
export const BROWSER_GPU_ARGS = Object.freeze(['--enable-unsafe-swiftshader']);

/**
 * Chromium flags used for every Butler Sheet Icons browser launch.
 *
 * Copied verbatim from the two process-app modules this was extracted from; the list was
 * already identical in both. `buildBrowserArgs` takes {@link DISABLE_GPU_ARG} out again when
 * `--browser-gpu` is on.
 *
 * Exported so `scripts/diag/browser-flag-probe.mjs` can A/B the real launch arguments rather than
 * a hand-copied list. A diagnostic that has drifted from the product proves nothing.
 */
export const BASE_BROWSER_ARGS = [
    '--proxy-bypass-list=*',
    DISABLE_GPU_ARG,
    '--disable-dev-shm-usage',
    '--disable-setuid-sandbox',
    '--no-first-run',
    '--no-sandbox',
    '--no-zygote',
    '--ignore-certificate-errors',
    '--ignore-certificate-errors-spki-list',
    '--enable-features=NetworkService',
];

/**
 * How long Puppeteer may spend getting a launched browser to announce its debugging endpoint.
 *
 * This is Puppeteer's own default, pinned here on purpose. Leaving it implicit means the budget
 * can change under us on a dependency bump, which is the same failure mode as letting the browser
 * version float: nothing in this repo changes, and the behaviour does.
 *
 * Note what it does *not* cover - see `launchBrowserForApp`.
 */
export const BROWSER_LAUNCH_TIMEOUT_MS = 30_000;

/**
 * How long a single DevTools protocol call may take once the browser is running.
 *
 * Also Puppeteer's default, pinned for the same reason. Deliberately generous rather than tight:
 * it bounds every subsequent CDP call, including screenshots of large sheets on a loaded Qlik
 * Sense server, and nothing in issue #870 implicated it. Lower it only with evidence.
 */
export const BROWSER_PROTOCOL_TIMEOUT_MS = 180_000;

/**
 * Detects whether the process is running inside a container.
 *
 * `--single-process` helps on native Linux and macOS but crashes Chromium both in containers and
 * on Windows, so those two cases have to be told apart from a plain native run.
 *
 * The Windows half is not theoretical: it caused issue #742, "Updating thumbnails in QS Cloud
 * fails on Windows, works on macOS", and was fixed in 482559c by skipping the flag there. Do not
 * reintroduce it for Windows.
 *
 * @returns {Promise<boolean>} `true` when a container environment is detected.
 */
const detectDocker = async () => {
    try {
        const fs = await import('node:fs');
        // Check for .dockerenv file (common Docker indicator)
        if (fs.existsSync('/.dockerenv')) return true;
        // Check if running as PID 1 with tini/node (Docker entrypoint pattern)
        if (process.pid === 1) return true;
        // Check for Alpine Linux
        if (fs.existsSync('/etc/alpine-release')) return true;
        return false;
    } catch {
        return false;
    }
};

/**
 * Whether a value is one host name or IP literal and nothing else.
 *
 * `--auth-server-allowlist` takes a comma-separated list in which `*` is a wildcard, and the
 * `--host` parser returns whatever `URL.hostname` accepts - which includes both characters. A host
 * spliced in unchecked could therefore offer the running account's Windows credentials to more
 * servers than the one this run talks to, or to all of them.
 *
 * @param {unknown} host - Candidate host.
 *
 * @returns {boolean} True for a plain host name, IPv4 address or bracketed IPv6 address.
 */
export const isPlainHost = (host) =>
    typeof host === 'string' &&
    /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)$/.test(host);

/**
 * Builds the Chromium argument list for the given platform.
 *
 * @param {object} [options] - Overrides for values normally read from the running process.
 * @param {string} [options.platform] - Node platform identifier, e.g. `win32` or `linux`.
 * Defaults to `process.platform`; tests pass it explicitly so every branch is exercised
 * regardless of which host runs the suite.
 * @param {string} [options.ambientAuthHost] - The one host the browser may sign in to as the
 * account running BSI, for `--skip-login` on QSEoW. Omitted everywhere else.
 * @param {boolean} [options.gpu] - Whether the browser may use the GPU, so charts that draw with
 * WebGL appear in thumbnails (`--browser-gpu`, issue #1235). Off unless exactly `true`.
 *
 * @returns {Promise<string[]>} Browser arguments, including `--single-process` where safe.
 */
export const buildBrowserArgs = async ({
    platform = process.platform,
    ambientAuthHost,
    gpu = false,
} = {}) => {
    // `=== true` rather than truthiness: the string "false" is truthy, and a caller handing on a raw
    // option value must not be able to turn the GPU on by accident.
    const useGpu = gpu === true;
    const browserArgs = useGpu
        ? [...BASE_BROWSER_ARGS.filter((arg) => arg !== DISABLE_GPU_ARG), ...BROWSER_GPU_ARGS]
        : [...BASE_BROWSER_ARGS];

    if (useGpu) {
        logger.verbose(
            `Letting the browser use the GPU, and draw WebGL in software where there is none (--browser-gpu): without ${DISABLE_GPU_ARG}, with ${BROWSER_GPU_ARGS.join(' ')}`
        );
    }

    // Windows authentication without a prompt needs Chromium's permission to offer the running
    // account's credentials. Without an allowlist, Chromium on Windows decides by security zone,
    // and a host name containing a dot - which is how Sense servers are normally addressed - is
    // outside the Local Intranet zone by default, so the browser would want to prompt instead,
    // which a headless browser cannot.
    //
    // Scoped to the one Sense host. The trade-off is real: an allowlist *replaces* the zone check,
    // so any other server a sheet loads content from - an image or extension asset on an intranet
    // server that also uses Windows authentication - no longer gets the account's credentials and
    // renders as it would for an anonymous visitor. Widening the list would offer the account to
    // every server a sheet happens to reference, which is the worse failure. The host itself is
    // checked by launchBrowserForApp before it gets here; see isPlainHost.
    if (ambientAuthHost) {
        browserArgs.push(`--auth-server-allowlist=${ambientAuthHost}`);
        logger.verbose(
            `Allowing Windows authentication to ${ambientAuthHost} (--skip-login or --login-method skip)`
        );
    }

    const isDocker = await detectDocker();

    // At verbose rather than debug: --single-process is the first thing suspected whenever the
    // browser misbehaves, and during the investigation of issue #878 the fact that it could not be
    // seen at the default log level cost real time. It was ruled out as the cause there, but only
    // by reproducing the run outside Butler Sheet Icons.
    //
    // Left out whenever the GPU is on (issue #1235). On macOS, with both, a real run on a Qlik Sense
    // app whose sheets draw Network.qs charts hung on Page.captureScreenshot at the third sheet, in
    // both of two runs - after capturing the first two with their networks drawn. The same sheet on
    // its own captured fine, and the same app without --single-process captured all eight sheets in
    // each of the runs tried. Why the combination hangs is not known; that it does is.
    if (platform !== 'win32' && !isDocker && !useGpu) {
        browserArgs.push('--single-process');
        logger.verbose('Added --single-process flag for non-Windows native environment');
    } else if (isDocker) {
        logger.verbose('Skipping --single-process flag in Docker/containerized environment');
    } else if (platform === 'win32') {
        logger.verbose('Skipping --single-process flag on Windows to keep Chromium stable');
    } else {
        logger.verbose(
            'Skipping --single-process flag because --browser-gpu is on: together they hung screenshots of sheets drawn with WebGL'
        );
    }

    return browserArgs;
};

/**
 * Resolves the requested version to a build id, degrading gracefully only when a floating
 * keyword cannot be looked up.
 *
 * `recommended`, the default, resolves from a constant and never needs the network. `stable`,
 * the `latest` alias and the release channels need the vendor's version service, and a machine
 * that cannot reach it used to work offline against whatever was cached - so for those, and
 * only those, a failed lookup returns `undefined`, which tells detection to accept the newest
 * cached build of the right type instead.
 *
 * Everything else rethrows. A malformed version, an unsupported browser or an unresolvable
 * value is the user's input being wrong, and an explicit pin (milestone or build prefix) whose
 * lookup fails is a promise that cannot be kept - in both cases, quietly running some other
 * cached build would reintroduce the exact failure mode issue #878 is about: a build nobody
 * chose, selected silently.
 *
 * The fallback is only useful if the cache can still answer. If no browser is cached either,
 * the original resolution error is the honest one to report, so it is rethrown by the caller.
 *
 * @param {object} options - Options object carrying `browser` and `browserVersion`.
 *
 * @returns {Promise<object>} `{ buildId, resolveError }`. `buildId` is `undefined` when a
 * keyword lookup failed, in which case `resolveError` carries the reason.
 */
const resolveRequestedBuildId = async (options) => {
    try {
        const { buildId } = await resolveBrowserVersion(options.browser, options.browserVersion);
        return { buildId };
    } catch (err) {
        if (!(isVersionKeyword(options.browserVersion) && isVersionLookupFailure(err))) {
            throw err;
        }

        logger.warn(
            `Could not resolve --browser-version "${options.browserVersion}": ${err?.message ?? err}`
        );
        logger.warn('Falling back to the newest browser already in the local cache.');

        return { buildId: undefined, resolveError: err };
    }
};

/**
 * Resolves a usable browser executable, downloading one only if neither a system nor a cached
 * browser is available.
 *
 * @param {object} options - Options object, passed through to browser detection and install.
 *
 * @returns {Promise<object>} `{ executablePath, browser, buildId, source }`. The build id and
 * source travel with the path so that the launch step can name the exact build in an error - a
 * browser that cannot be driven is otherwise reported as an anonymous protocol failure with
 * nothing tying it to `--browser-version` (issue #878).
 *
 * @throws {import('../util/errors.js').BrowserNotFoundError} If `--browser-executable-path` names
 * a file that does not exist. Raised before any download is attempted, so it is not an install
 * failure - which is why the caller wrapping this says "could not obtain" rather than "failed to
 * install".
 * @throws {Error} If no browser is available and the install fails. Callers are expected to wrap
 * this in a platform-specific typed error carrying the app id.
 */
export const resolveBrowserExecutablePath = async (options) => {
    // The writing resolver, because this value is only used to locate a browser this function
    // has just installed. Detection does its own read-side resolution, which is what may fall
    // back to the previous default location.
    const browserPath = resolveBrowserCacheDirForWriting(options);

    // A browser named by the operator, and actually present, decides everything: detection will
    // return it whatever version was asked for. Resolving the version first would then be a
    // network round trip whose answer is discarded - and on the air-gapped machine this option
    // exists for, it is a lookup that fails slowly and logs two warnings about a build nobody
    // is going to download.
    //
    // Only when the file is really there. A named path that is missing still needs the resolved
    // build id: an explicit one is about to throw, and a stale PUPPETEER_EXECUTABLE_PATH falls
    // through to the cache, where a pinned version must still match exactly (issue #878).
    const namedBrowser = resolveExecutablePathOverride(options);
    const namedBrowserExists = Boolean(namedBrowser && fs.existsSync(namedBrowser.path));

    const { buildId: requestedBuildId, resolveError } = namedBrowserExists
        ? { buildId: undefined, resolveError: undefined }
        : await resolveRequestedBuildId(options);

    logger.info(`Checking for available browsers...`);
    const browserInfo = await detectAvailableBrowser(options, requestedBuildId);

    if (browserInfo) {
        // Found system or cached browser
        logger.info(
            `Browser ready from ${browserInfo.source}: ${browserInfo.browser} ${browserInfo.buildId}`
        );
        return {
            executablePath: browserInfo.executablePath,
            browser: browserInfo.browser,
            buildId: browserInfo.buildId,
            source: browserInfo.source,
        };
    }

    // Nothing cached, and the version could not be resolved either. The resolution failure is the
    // real obstacle - downloading is not possible without knowing what to download - so report
    // that rather than a misleading install error.
    if (resolveError) {
        throw resolveError;
    }

    // No browser found - download required
    logger.info(`No local browser found. Downloading and installing browser...`);

    // browserInstall() signals failure by throwing - see its JSDoc. The throw propagates to the
    // caller, which attaches the app context. The already-resolved build id is passed through so
    // the install cannot pick a different build than the cache was searched for.
    const browserInstallResult = await browserInstall(options, undefined, requestedBuildId);

    // The path browserInstall() reports, in preference to deriving one. Deriving it from
    // `browserPath` assumes the browser ended up in the directory this function would install
    // into, and that is not guaranteed: browserInstall() returns without downloading when the
    // build is already staged, and it looks for a staged build through the *reading* resolver,
    // which still honours the previous default cache location. Recomputing would then name a
    // path in an empty directory. The fallback keeps older callers and doubles working when the
    // result carries no path of its own.
    const executablePath =
        browserInstallResult.executablePath ??
        computeExecutablePath({
            browser: browserInstallResult.browser,
            buildId: browserInstallResult.buildId,
            cacheDir: browserPath,
        });

    logger.info(`Browser downloaded successfully`);

    return {
        executablePath,
        browser: browserInstallResult.browser,
        buildId: browserInstallResult.buildId,
        source: 'download',
    };
};

/**
 * Browsers that Butler Sheet Icons is closing on purpose.
 *
 * The `disconnected` event cannot tell a crash from a normal shutdown, so intentional closes are
 * recorded here and the handler stays quiet for them. A `WeakSet` rather than a flag on the
 * browser object: it adds no enumerable property to a Puppeteer handle, and entries disappear with
 * the browser rather than accumulating over a long run.
 */
const intentionallyClosing = new WeakSet();

/**
 * Explains that a browser build cannot be driven, and what to do about it.
 *
 * The remedy for this failure is always "use a different browser version", and nothing in the
 * protocol error says so. Message shape follows `logVersionHistoryFailure` in
 * `browser-list-available.js`: what failed, then the command to run next, with diagnostics
 * demoted so they do not bury the advice.
 *
 * @param {string} buildId - The browser build that failed.
 * @param {string} logPrefix - Log line prefix, e.g. `'QSEOW'`.
 * @param {Error|unknown} [err] - The underlying failure, logged at debug.
 *
 * @returns {void}
 */
const logUnusableBrowser = (buildId, logPrefix, err) => {
    logger.error(
        `${logPrefix}: Browser build ${buildId} started but stopped responding immediately. This build cannot be driven by Butler Sheet Icons.`
    );
    logger.error(
        `Use a different browser build: "--browser-version ${VERSION_RECOMMENDED}" selects the build Butler Sheet Icons is tested with. The same value can be set via the command's BSI_*_BROWSER_VERSION environment variable.`
    );

    if (err) {
        logger.debug(err?.stack ?? String(err));
    }
};

/**
 * Reports a browser that dies after the health check has already passed.
 *
 * The health check covers the common case, where the build is unusable from the first command.
 * A build can also survive that and die on the next one - reports of this failure name
 * `Target.createTarget` and `Emulation.setTouchEmulationEnabled` as well as `Browser.getVersion`,
 * depending on timing. Listening for the disconnect catches every variant at the browser layer,
 * so the advice is emitted once no matter which call was in flight.
 *
 * @param {object} browser - Puppeteer browser handle.
 * @param {string} buildId - Build id in use, named in the message.
 * @param {string} logPrefix - Log line prefix, e.g. `'CLOUD APP'`.
 *
 * @returns {void}
 */
const watchForUnexpectedDisconnect = (browser, buildId, logPrefix) => {
    browser.on('disconnected', () => {
        if (intentionallyClosing.has(browser)) {
            return;
        }

        logUnusableBrowser(buildId, logPrefix);
    });
};

/**
 * Reports a browser launch that took longer than the timeout supposedly bounding it.
 *
 * This is the part of issue #870 that has teeth. `timeout` bounds the wait for the browser to
 * print its debugging endpoint - it does not bound getting the process off the ground in the
 * first place. `puppeteer.launch()` spawns the browser before that clock starts, and on Windows
 * process creation is synchronous inside libuv, so anything that stalls it stalls the Node event
 * loop with it. No JavaScript timer can fire while that is happening, which is why a 30s launch
 * timeout produced 30 minutes of silence in CI run 31148836253 rather than a timeout error: the
 * time was spent somewhere no timeout reaches.
 *
 * Two shapes follow from that, and both are worth a line in the log:
 *
 * - the stall clears, the launch *succeeds*, and the run is merely inexplicably slow - the case
 *   no timeout will ever catch, and the one this exists for;
 * - the stall clears past the 30s budget and Puppeteer then times out, in which case the elapsed
 *   time is what distinguishes "browser is broken" from "something held the process at startup".
 *
 * Anything over the launch budget is by definition time the launch timeout did not account for,
 * which makes it the natural threshold - no second number to keep in sync.
 *
 * That subtraction is why `timedOut` exists. When the launch times out, the budget was spent
 * waiting exactly as designed, so it is accounted for and has to come off before asking whether
 * anything is unexplained. Without that, every ordinary launch timeout would report itself as a
 * stall: the measurement starts before `puppeteer.launch()` and Puppeteer's own clock starts
 * later still, so a timeout always elapses a little over the budget, and the advice below - go
 * reconfigure endpoint protection - would be given for a browser build that simply cannot run.
 *
 * @param {number} elapsedMs - Time spent in `puppeteer.launch()`, from a monotonic clock.
 * @param {string} logPrefix - Log line prefix, e.g. `'QSEOW'`.
 * @param {object} [options] - Reporting options.
 * @param {boolean} [options.timedOut] - Whether the launch ended in Puppeteer's own timeout.
 *
 * @returns {void}
 */
const reportSlowLaunch = (elapsedMs, logPrefix, { timedOut = false } = {}) => {
    const unaccountedMs = timedOut ? elapsedMs - BROWSER_LAUNCH_TIMEOUT_MS : elapsedMs;

    if (unaccountedMs <= BROWSER_LAUNCH_TIMEOUT_MS) {
        logger.verbose(`Browser launch took ${Math.round(elapsedMs)} ms`);
        return;
    }

    logger.warn(
        `${logPrefix}: Browser launch took ${Math.round(elapsedMs / 1000)}s, longer than the ${BROWSER_LAUNCH_TIMEOUT_MS / 1000}s launch timeout allows for. The extra time went into starting the browser process, which no timeout covers.`
    );
    logger.warn(
        `${logPrefix}: On Windows this is typically antivirus or endpoint protection scanning a browser executable it has not seen before. Excluding the Butler Sheet Icons browser cache directory from real-time scanning avoids it.`
    );
};

/**
 * Resolves a browser and launches it, ready for page work.
 *
 * Extracted from `process-cloud-app.js` and `qseow-process-app.js`, which carried this sequence
 * as ~90 lines of duplicated code differing only in log prefix and error type (see issue #834).
 *
 * @param {object} options - Options object. `headless` is parsed here; the rest is passed through
 * to browser detection and install.
 * @param {object} context - Platform-specific labelling and error construction.
 * @param {string} context.appId - App being processed, used in error messages.
 * @param {string} context.logPrefix - Log line prefix without a trailing colon, e.g. `'QSEOW'`
 *     or `'CLOUD APP'`. The colon is added here, so both platforms render the same shape.
 * @param {string} context.appLabel - Human-readable app description, e.g. `QSEoW app`.
 * @param {Function} context.ErrorClass - Typed error to throw, e.g. `QseowError` or `CloudError`.
 * @param {string} [context.ambientAuthHost] - The one host the browser may offer the running
 *     account's Windows credentials to. Passed by the QSEoW callers for `--skip-login`, and by
 *     nobody else: whether the browser signs in with Windows authentication is a decision about
 *     the session, so the caller makes it rather than this launcher inferring it from the options.
 *
 * @returns {Promise<object>} The launched Puppeteer browser instance.
 *
 * @throws {Error} An instance of `context.ErrorClass` if the browser cannot be installed or
 * launched, with the original error attached as `cause`, or if `ambientAuthHost` is not a plain
 * host name.
 */
export const launchBrowserForApp = async (
    options,
    { appId, logPrefix, appLabel, ErrorClass, ambientAuthHost }
) => {
    if (ambientAuthHost !== undefined && !isPlainHost(ambientAuthHost)) {
        throw new ErrorClass(
            `${logPrefix}: "${ambientAuthHost}" is not a single host name, so it cannot be the one ` +
                'server the browser offers the Windows account running Butler Sheet Icons to. ' +
                'Give --host as one host name or IP address, with no commas or wildcards.'
        );
    }

    // The live `browser` row (issue #1075) is bound to this resolve-and-launch
    // sequence. Living here rather than in the processors keeps the two
    // platform twins wired identically by construction. No-op off rung C.
    activeLiveView()?.beginStep('browser');
    activeLiveView()?.appPhase('browser');

    let browserInfo;
    try {
        browserInfo = await resolveBrowserExecutablePath(options);
    } catch (err) {
        // "Could not obtain", not "Failed to install": nothing necessarily tried to install.
        // An explicitly named --browser-executable-path that does not exist fails here without
        // a download ever being attempted, and reporting that as an install failure sends the
        // reader looking for a network problem they do not have.
        throw new ErrorClass(`Could not obtain a browser for ${appLabel} ${appId}`, {
            cause: err,
        });
    }

    const { executablePath, buildId } = browserInfo;

    logger.info(`Browser setup complete. Launching browser...`);
    logger.verbose(`Using browser at ${executablePath}`);

    const headless = parseHeadlessOption(options.headless);
    // Read from the options, unlike `ambientAuthHost`: whether the browser may use the GPU is the
    // administrator's setting for this machine, not a decision about how the session signs in.
    const browserArgs = await buildBrowserArgs({
        ambientAuthHost,
        gpu: options.browserGpu === true,
    });

    let browser;
    // performance.now() rather than Date.now(): this measures a duration, and the machines the
    // measurement matters most on are virtualised CI runners, where an NTP step correction after
    // a guest pause is routine. A wall clock that jumps mid-launch would invent a stall that
    // never happened, or hide a real one behind a negative elapsed time.
    const launchStartedAt = performance.now();
    try {
        browser = await puppeteer.launch({
            // Both timeouts match Puppeteer's own defaults; see the constants for why they are
            // stated rather than inherited.
            //
            // They are NOT what issue #870 asked for. That issue proposed adding a launch timeout
            // to explain a 30-minute Windows CI hang, on the assumption there was none. There was:
            // puppeteer-core v25 already defaults `timeout` to 30s and `protocolTimeout` to 180s,
            // so adding them changes no behaviour and would not have shortened that hang by a
            // second. The reason is spelled out on `reportSlowLaunch`.
            timeout: BROWSER_LAUNCH_TIMEOUT_MS,
            protocolTimeout: BROWSER_PROTOCOL_TIMEOUT_MS,
            // Puppeteer removed `ignoreHTTPSErrors` in v23 and replaced it with
            // `acceptInsecureCerts`. Butler Sheet Icons kept passing the old name through the v25
            // upgrade, and because Puppeteer ignores unknown options in silence, the intent behind
            // that line - tolerate the self-signed certificates that are normal on a QSEoW server -
            // had quietly stopped being expressed at all. Certificate tolerance was resting
            // entirely on the --ignore-certificate-errors browser flag in BASE_BROWSER_ARGS.
            //
            // The name is not interchangeable: grep the installed puppeteer-core for
            // `ignoreHTTPSErrors` and there are zero hits, in the code and in the type definitions.
            acceptInsecureCerts: true,
            // Butler Sheet Icons owns signal handling now (issue #1107), and
            // these three must be off or it does not.
            //
            // Puppeteer's defaults are all `true`, and its handler in
            // `@puppeteer/browsers` is `case 'SIGINT': this.kill();
            // process.exit(130)`. That exit is unconditional and immediate: it
            // runs the moment Ctrl-C arrives, so the run never unwinds, the app
            // loop never reaches its next boundary, and the report saying which
            // apps were already written is never printed. The whole feature is
            // silently defeated by a library default.
            //
            // It hid well, which is why this comment is long. Puppeteer exits
            // 130 - exactly the code BSI uses for SIGINT - so an interrupted run
            // still looked completely correct from the shell. Only the missing
            // report gave it away, on a live run against a real server.
            //
            // Nothing is lost by turning them off. The browser is closed on
            // interrupt through the teardown registered below, which is the
            // same `closeBrowserQuietly` every other path uses, and unlike
            // Puppeteer's version it lets the run finish reporting first.
            handleSIGINT: false,
            handleSIGTERM: false,
            handleSIGHUP: false,
            // Covers the launch itself, which the teardown registry cannot:
            // the browser is only registered once `version()` has answered,
            // and `launch()` may sit here for BROWSER_LAUNCH_TIMEOUT_MS on a
            // cold cache or with security software holding startup. Without
            // this, a Ctrl-C in that window reached nothing at all - the
            // registry was empty and Puppeteer's own handlers are off - and
            // shutdown stalled the full watchdog before hard-exiting, on the
            // one path where BSI has nothing useful to report anyway.
            // Puppeteer closes the browser when this aborts.
            signal: interruptAbortSignal(),
            executablePath,
            headless,
            args: browserArgs,
        });
    } catch (err) {
        logError(`${logPrefix}: Could not launch virtual browser`, err);

        // A launch timeout reads like any other launch failure in the log, but the remedy is
        // completely different - nothing is wrong with the arguments or the certificate setup,
        // the browser simply never reported itself ready. Say so where the distinction is known.
        const timedOut = isPuppeteerError(err, 'TimeoutError');
        if (timedOut) {
            logger.error(
                `${logPrefix}: The browser did not become ready within ${BROWSER_LAUNCH_TIMEOUT_MS / 1000}s. It was started but never reported a debugging endpoint - usually a browser build that cannot run on this machine, or security software holding it at startup.`
            );
        }

        reportSlowLaunch(performance.now() - launchStartedAt, logPrefix, { timedOut });

        throw new ErrorClass(`Failed to launch virtual browser for ${appLabel} ${appId}`, {
            cause: err,
        });
    }

    reportSlowLaunch(performance.now() - launchStartedAt, logPrefix);

    // A browser build that Puppeteer cannot drive starts perfectly well and then dies on the first
    // command sent to it - after launch() has already resolved. Without this check the failure
    // surfaces further along as a bare protocol error such as "Protocol error
    // (Emulation.setTouchEmulationEnabled): Session closed", attributed to whichever call happened
    // to be in flight, in a catch that knows nothing about browsers (issue #878).
    //
    // browser.version() is the cheapest possible round trip to the browser, and is exactly the
    // Browser.getVersion call seen failing in those reports. Doing it here means the failure is
    // reported where the build id is known.
    watchForUnexpectedDisconnect(browser, buildId, logPrefix);

    try {
        const version = await browser.version();
        logger.verbose(`Browser responded to version query: ${version}`);

        // Registered here, and here only, so both platform twins are wired
        // identically by construction - the same argument as the live-view
        // call above. This is how a Ctrl-C reaches a browser that otherwise
        // lives in a local variable inside a processor: closing it makes every
        // in-flight Puppeteer await reject, which unwinds the run through the
        // error paths that already exist (issue #1107).
        //
        // After the version query, not after `launch()`: a browser that cannot
        // answer a protocol call is closed on the failure path below, and
        // registering earlier would leave a stale action pointing at it.
        registerBrowserForInterrupt(browser, logPrefix);

        // Resolved only now: the browser is not just found and started but
        // has answered a protocol call - the same bar the launch itself sets.
        const live = activeLiveView();
        live?.stepDone(
            'browser',
            [`${browserInfo.browser} ${browserInfo.buildId}`, `from ${browserInfo.source}`].join(
                live.sep
            )
        );
    } catch (err) {
        logUnusableBrowser(buildId, logPrefix, err);

        await closeBrowserQuietly(browser, logPrefix);

        throw markReported(
            new ErrorClass(
                `Browser build ${buildId} could not be driven, and no thumbnails could be created for ${appLabel} ${appId}`,
                { cause: err }
            )
        );
    }

    return browser;
};

/**
 * Unregister thunks for browsers currently registered as interrupt teardown.
 *
 * Keyed by the browser handle so `closeBrowserQuietly` can drop exactly the
 * one it is closing. Normally holds at most one entry - BSI processes apps
 * sequentially - but a map rather than a single slot, because a second browser
 * appearing would otherwise silently overwrite the first and strand it.
 *
 * A `WeakMap` so a browser that is closed without going through
 * `closeBrowserQuietly` cannot be kept alive by this bookkeeping.
 *
 * @type {WeakMap<object, () => void>}
 */
const interruptUnregister = new WeakMap();

/**
 * Registers a launched browser to be closed if the run is interrupted.
 *
 * @param {object} browser - Puppeteer browser handle.
 * @param {string} logPrefix - Prefix for the error line, e.g. `'QSEOW'`.
 *
 * @returns {void}
 */
const registerBrowserForInterrupt = (browser, logPrefix) => {
    interruptUnregister.set(
        browser,
        registerInterruptAction(() => closeBrowserQuietly(browser, logPrefix))
    );
};

/**
 * Drops a browser's interrupt registration.
 *
 * @param {object} browser - Puppeteer browser handle.
 *
 * @returns {void}
 */
const unregisterBrowserForInterrupt = (browser) => {
    const unregister = interruptUnregister.get(browser);

    if (unregister) {
        interruptUnregister.delete(browser);
        unregister();
    }
};

/**
 * Closes a virtual browser, swallowing and logging any failure.
 *
 * Belongs in a `finally`. Both screenshot paths launched the browser and closed it ~290 lines
 * later on the happy path only, so any failure in between - navigation, login, a screenshot,
 * image processing - stranded a Chrome process for the life of the run, once per failing app.
 * Each of those holds hundreds of MB.
 *
 * Failures are logged rather than thrown on purpose: this runs on the way out of a region that
 * may already be unwinding, and a throw here would replace the real cause. That mirrors what the
 * two hand-written copies did, minus the drifted log prefix.
 *
 * @param {object} browser - Puppeteer browser handle. A nullish value is ignored, so callers can
 *     put this in a `finally` that also covers a failed launch.
 * @param {string} logPrefix - Prefix for the error line, e.g. `'QSEOW'`.
 *
 * @returns {Promise<void>} Resolves once the browser is closed, or the failure is logged.
 */
export const closeBrowserQuietly = async (browser, logPrefix) => {
    if (!browser) {
        return;
    }

    // Whoever closes it first wins: an ordinary `finally` on the way out of an
    // app, or the signal handler on the way out of the run. Dropping the
    // registration here means the second one finds nothing to do rather than
    // closing a browser that has already gone (issue #1107).
    unregisterBrowserForInterrupt(browser);

    // Recorded before the close so the `disconnected` handler installed at launch stays quiet:
    // every successful run ends with a disconnect, and reporting those as "the build cannot be
    // driven" would make the advice worthless.
    intentionallyClosing.add(browser);

    try {
        await browser.close();
        logger.verbose('Closed virtual browser');
    } catch (err) {
        logError(`${logPrefix}: Could not close virtual browser`, err);
    }
};
