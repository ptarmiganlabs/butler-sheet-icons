import { getInstalledBrowsers, detectBrowserPlatform } from '@puppeteer/browsers';
import fs from 'fs';

import { logger } from '../../globals.js';
import { resolveBrowserCacheDir } from './browser-paths.js';

/**
 * @typedef {object} InstalledBrowserInfo
 * @property {string} browser - Browser name, e.g. `chrome`.
 * @property {string} buildId - Exact build, e.g. `151.0.7922.77`.
 * @property {string} platform - Platform the build was downloaded for, e.g. `mac_arm`.
 * @property {string} path - Installation folder.
 * @property {string} executablePath - The browser binary itself.
 * @property {boolean} isCurrentPlatform - Whether this build was made for exactly this platform.
 * @property {boolean} canRunHere - Whether this machine can execute the build, which is a wider
 * question than `isCurrentPlatform` - see {@link RUNNABLE_PLATFORMS}.
 */

/**
 * Build platforms each host platform can execute, beyond its own.
 *
 * Equality is the wrong test for "can this machine run that build", and getting it wrong is
 * expensive in exactly the environment this matters most: rejecting a build that would have run
 * sends an air-gapped machine to a download it cannot make.
 *
 * - **64-bit Windows runs 32-bit Chrome.** WOW64 has been standard for two decades. Note that
 *   `detectBrowserPlatform()` also reports `win64` for Windows 11 on ARM, because that emulates
 *   x64 - so this entry covers that case too.
 * - **Apple Silicon runs Intel builds** through Rosetta 2. Rosetta is not guaranteed to be
 *   installed, so this is optimistic; it is the same optimism that shipped before cached builds
 *   were filtered at all, and a build that cannot start still fails at launch as it did then.
 *
 * Everything else is exact: a Linux host cannot run a Windows build, and an ARM Linux host
 * cannot run an x64 one.
 */
const RUNNABLE_PLATFORMS = Object.freeze({
    win64: ['win32'],
    mac_arm: ['mac'],
});

/**
 * What, if anything, stops a cache entry's browser binary from being started.
 *
 * Three ways a build that looks complete is not:
 *
 * - **`missing`** - the binary is not on disk. `computeExecutablePath()` derives the path from the
 *   layout convention without ever stat-ing it, so a cache copied without its binaries - or without
 *   the `.metadata` file, which is what a tar invocation that skips dotfiles produces - yields a
 *   perfectly plausible path to nothing.
 * - **`not-executable`** - the binary is there but no execute permission is left on it, which is
 *   what re-zipping a cache does with PowerShell's `Compress-Archive` and several other zip tools.
 *   The launch fails with `EACCES`, long after detection reported the build as usable (issue #931).
 * - **`not-permitted`** - the binary has an execute permission and the operating system still
 *   refuses this account: the permission is for somebody else, or the disk is mounted `noexec`.
 *   Kept apart from the one above because its remedy is not to be had from `chmod` on every
 *   machine, and advice that changes nothing brings the reader back to the same message.
 *
 * Shared rather than repeated at each call site because the answer has to be the same for every
 * caller: `browser install` reporting a build as already present while detection refuses to use
 * it, or the reverse, is worse than either answer on its own.
 *
 * POSIX only for the last two. Windows has no executable bit for Node to read - `fs.access` with
 * `X_OK` is an existence check there - so asking would only ever repeat the first answer.
 *
 * @param {object} build - An entry from the browser inventory.
 *
 * @returns {'missing'|'not-executable'|'not-permitted'|undefined} The problem, or `undefined` when
 * there is none.
 */
export const executableProblem = (build) => {
    if (!fs.existsSync(build.executablePath)) {
        return 'missing';
    }

    if (process.platform === 'win32') {
        return undefined;
    }

    try {
        fs.accessSync(build.executablePath, fs.constants.X_OK);
        return undefined;
    } catch {
        const { mode } = fs.statSync(build.executablePath);

        return (mode & 0o111) === 0 ? 'not-executable' : 'not-permitted';
    }
};

/**
 * What an administrator can do about a browser that is on disk but cannot be started.
 *
 * One copy for the two places that say it in the log, a screenshot run and `browser install`,
 * because the documentation quotes these sentences word for word.
 *
 * `a+x` rather than `u+x`: the browser is often staged by an administrator and run by a service
 * account, and an execute permission for the owner alone would leave that account outside.
 *
 * @param {'not-executable'|'not-permitted'} problem - What {@link executableProblem} answered.
 * @param {string} dir - Directory whose files the command should repair.
 *
 * @returns {string} The advice, without a closing full stop.
 */
export const executableAdvice = (problem, dir) =>
    problem === 'not-executable'
        ? `This happens when a browser cache is copied with a tool that drops file permissions - PowerShell's Compress-Archive and several zip tools do. ` +
          `Copy the cache again with tar, which keeps permissions, or restore them in place with: chmod -R a+x "${dir}"`
        : `Check who owns the file and who may run it, and whether its disk is mounted with the noexec option, which stops every program on it`;

/**
 * Whether a cached build can be executed on the host.
 *
 * With no host platform detected there is no evidence a build is foreign, and claiming otherwise
 * would label every entry unusable. Absence of evidence is reported as runnable, not as broken.
 *
 * Note this is the right rule for *using* a browser, and the wrong one for deciding whether the
 * build a download would fetch is already present - see `findStagedBuild` in browser-install.js.
 *
 * @param {string} [hostPlatform] - Platform this machine runs, if it could be detected.
 * @param {string} buildPlatform - Platform the cached build was made for.
 *
 * @returns {boolean} `true` when the build can run here.
 */
export const canRunOnHost = (hostPlatform, buildPlatform) => {
    if (!hostPlatform) {
        return true;
    }

    return (
        buildPlatform === hostPlatform ||
        (RUNNABLE_PLATFORMS[hostPlatform]?.includes(buildPlatform) ?? false)
    );
};

/**
 * List the browsers in the cache, as plain data.
 *
 * `getInstalledBrowsers()` hands back `InstalledBrowser` class instances, which
 * are awkward for everything except the one thing they were used for here
 * (logging a list). They cannot be spread or cloned - `path` is a getter over a
 * private cache reference, so a copy silently loses it - and `redactValue()`
 * collapses any object whose prototype is not `Object.prototype` to
 * `***redacted***`, which means passing the class instances through
 * `redactOptions()` turns real diagnostic data into redaction markers.
 *
 * Both `path` (the installation folder) and `executablePath` (the binary) are
 * carried through explicitly. The codebase has used one in one place and the
 * other in another, and the distinction is easy to get wrong when the names are
 * this close.
 *
 * `isCurrentPlatform` makes visible something the cache does not say on its own:
 * `getInstalledBrowsers()` does not filter by platform, so a cache directory
 * copied between machines - or mounted into a container - genuinely can contain
 * builds that cannot run here.
 *
 * @param {object} [options] - Options.
 * @param {string} [options.cacheDir] - Cache directory to read. Defaults to the location
 * {@link resolveBrowserCacheDir} resolves with no command options, which is the right answer only
 * for callers that have none - every worker passes the directory it resolved itself.
 *
 * @returns {Promise<InstalledBrowserInfo[]>} The installed builds, in the order the cache reports them.
 */
export const getBrowserInventory = async ({ cacheDir = resolveBrowserCacheDir() } = {}) => {
    const installed = await getInstalledBrowsers({ cacheDir });

    // Synchronous, despite three call sites in this codebase awaiting it.
    const hostPlatform = detectBrowserPlatform();

    if (!hostPlatform) {
        logger.debug(
            'Could not detect the host browser platform; every cached build will be reported as usable here.'
        );
    }

    return installed.map((browser) => ({
        browser: browser.browser,
        buildId: browser.buildId,
        platform: browser.platform,
        path: browser.path,
        executablePath: browser.executablePath,
        // With no host platform detected there is no evidence a build is
        // foreign, and claiming otherwise would label every entry "cannot run
        // here". Absence of evidence is reported as usable, not as unusable.
        isCurrentPlatform: hostPlatform ? browser.platform === hostPlatform : true,
        // Deliberately a second field rather than a widening of the one above. They answer
        // different questions and have different callers: `browser uninstall` picks between
        // several builds of the same id and wants the exact host build, while detection asks
        // only whether a build will start.
        canRunHere: canRunOnHost(hostPlatform, browser.platform),
    }));
};
