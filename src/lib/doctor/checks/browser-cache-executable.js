import { SEVERITY, finding } from '../findings.js';
import { stoppedTheRun } from './cache-severity.js';

// Which builds a finding is about, in words for its detail and as data for its evidence.
const named = (builds) =>
    builds.map((build) => `${build.browser} ${build.buildId} (${build.executablePath})`).join('; ');
const asEvidence = (builds) =>
    builds.map(({ browser, buildId, executablePath }) => ({ browser, buildId, executablePath }));

/**
 * Whether the cached builds have a browser behind them.
 *
 * `computeExecutablePath()` derives the binary's path from the cache layout without ever stat-ing
 * it, so a cache copied without its binaries - or without the `.metadata` file, which is what a
 * `tar` invocation that skips dotfiles produces - yields a perfectly plausible path to nothing.
 * The directory listing looks right, `browser list-installed` looks right, and the run fails at
 * launch.
 *
 * A binary can also be present and useless, in two ways that are reported separately because their
 * remedies are different, and much cheaper than copying ~150 MB again (issue #931):
 *
 * - BSI-BROWSER-029: no execute permission is left on it, which is what re-zipping a cache with
 *   PowerShell's `Compress-Archive` and several other zip tools does. `chmod` repairs it.
 * - BSI-BROWSER-030: it has an execute permission, and this account may still not run it, because
 *   the permission is for somebody else or the disk is mounted `noexec`. Which of the two it is
 *   cannot be told from here, so the advice is how to find out, never a repair.
 *
 * Renders under the same heading as {@link ./browser-cache-platform.js}, which carries the cache
 * overview facts. This check adds only its verdict.
 */
export const check = {
    id: 'browser-cache-executable',
    title: 'Cached browsers have their executables',
    section: 'Browser cache',
    area: 'browser',
    needsNetwork: false,
    findingIds: ['BSI-BROWSER-008', 'BSI-BROWSER-009', 'BSI-BROWSER-029', 'BSI-BROWSER-030'],

    // Applies only when there is a build whose binary is the *remaining* question: of the
    // requested browser, and able to run here. Everything else is the platform check's subject.
    //
    // That precedence is `unusableReason`'s, and honouring it is what stops one build producing
    // two diagnoses. A cache that is both foreign-platform and binary-less used to emit
    // BSI-BROWSER-006 and BSI-BROWSER-009 together, giving a four-step "Next steps" whose last two
    // entries told the administrator to re-copy the cache preserving hidden files - advice that
    // cannot help a build compiled for another operating system.
    //
    // An empty or unreadable cache is excluded for the same reason: the platform check reports
    // both, and "0 of 0 builds are missing their binaries" is noise.
    appliesTo: (ctx) =>
        !ctx.cache.readError &&
        ctx.cache.builds.some(
            (build) => build.browser === (ctx.options.browser ?? 'chrome') && build.canRunHere
        ),

    /**
     * Reports which cached builds are missing their binary, or have one that cannot be run.
     *
     * @param {object} ctx - The check context.
     *
     * @returns {Promise<import('../findings.js').Finding[]>} One finding, or one for each kind of
     * fault when a cache has several.
     */
    run: async (ctx) => {
        const { cache } = ctx;
        // Only builds a real run would actually reach for. A chrome-headless-shell build with no
        // binary behind it is not this run's problem, and reporting it as an error would fail a
        // machine over a browser Butler Sheet Icons never looks at.
        const requestedBrowser = ctx.options.browser ?? 'chrome';
        const ofType = cache.builds.filter(
            (build) => build.browser === requestedBrowser && build.canRunHere
        );
        const incomplete = ofType.filter((build) => !build.executableExists);
        const notExecutable = ofType.filter(
            (build) => build.executableProblem === 'not-executable'
        );
        const notPermitted = ofType.filter((build) => build.executableProblem === 'not-permitted');

        if (incomplete.length + notExecutable.length + notPermitted.length === 0) {
            return [
                finding({
                    id: 'BSI-BROWSER-008',
                    severity: SEVERITY.OK,
                    title: 'Every cached browser has its executable',
                    detail: `All ${ofType.length} cached ${requestedBrowser} build(s) in ${cache.dir} have their browser binary on disk, and it can be run.`,
                    evidence: { cacheDir: cache.dir, buildCount: ofType.length },
                }),
            ];
        }

        const findings = [];

        if (notExecutable.length > 0) {
            findings.push(
                finding({
                    id: 'BSI-BROWSER-029',
                    // Same policy as BSI-BROWSER-009 below: only a failure when it is why the run
                    // could not proceed, a warning when the fault is in a build it did not need.
                    severity: stoppedTheRun(ctx, notExecutable) ? SEVERITY.ERROR : SEVERITY.WARNING,
                    title: 'cached browsers have lost their executable permission',
                    detail: `${notExecutable.length} of ${ofType.length} cached ${requestedBrowser} build(s) in ${cache.dir} have their browser binary on disk, but it is not marked as executable, so it cannot be started: ${named(notExecutable)}. This happens when a browser cache is copied with a tool that drops file permissions - PowerShell's Compress-Archive and several zip tools do.`,
                    evidence: {
                        cacheDir: cache.dir,
                        notExecutable: asEvidence(notExecutable),
                    },
                    remediation: [
                        {
                            text: 'Restore the permission on the files that are already there:',
                            command: {
                                bash: `chmod -R a+x "${cache.dir}"`,
                            },
                        },
                        {
                            text: 'Or copy the browser cache again with tar, which keeps file permissions, rather than with a zip tool.',
                        },
                    ],
                    docs: 'guide/advanced/air-gapped',
                })
            );
        }

        if (notPermitted.length > 0) {
            const [{ executablePath }] = notPermitted;

            findings.push(
                finding({
                    id: 'BSI-BROWSER-030',
                    severity: stoppedTheRun(ctx, notPermitted) ? SEVERITY.ERROR : SEVERITY.WARNING,
                    title: 'this account is not allowed to run the cached browsers',
                    detail: `${notPermitted.length} of ${ofType.length} cached ${requestedBrowser} build(s) in ${cache.dir} have a browser binary that is marked as executable, but that the account this runs as (${ctx.host.user}) is not allowed to run: ${named(notPermitted)}.`,
                    evidence: {
                        cacheDir: cache.dir,
                        notPermitted: asEvidence(notPermitted),
                    },
                    remediation: [
                        {
                            text: `If ${ctx.host.user} may not run the browser file, give that account permission to read and run the files in the browser cache. This shows who owns the file and who may run it:`,
                            command: {
                                bash: `ls -l "${executablePath}"`,
                            },
                        },
                        {
                            text: 'If the permissions do allow it, the disk may be mounted with the noexec option, which stops every program on it. Keep the browser cache on another disk then, and point Butler Sheet Icons at it with --browser-cache-dir or BSI_BROWSER_CACHE_DIR. On Linux, this shows the options of the disk:',
                            command: {
                                bash: `findmnt --target "${executablePath}"`,
                            },
                        },
                    ],
                    docs: 'guide/advanced/air-gapped',
                })
            );
        }

        if (incomplete.length === 0) {
            return findings;
        }

        findings.push(
            finding({
                id: 'BSI-BROWSER-009',
                // Only a failure when it actually stopped the run. An incomplete build sitting
                // beside a working one is cruft, not a fault: the real run selected the good build
                // and took its screenshots. Judging every build in isolation made `browser check`
                // print "Launched: yes / Reported version: Chrome/..." and then FAIL, blocking a
                // Sense server that demonstrably works - and one leftover directory from an
                // interrupted install is ordinary, which is what made this the likeliest way for
                // the gate to reject a healthy machine.
                //
                // The real run's own policy, from browser-detect.js: "a healthy run with one stale
                // directory beside a usable build stays quiet, because warnings that fire on
                // success get ignored."
                severity: stoppedTheRun(ctx, incomplete) ? SEVERITY.ERROR : SEVERITY.WARNING,
                title: 'cached browsers are missing their executable files',
                detail: `${incomplete.length} of ${ofType.length} cached ${requestedBrowser} build(s) in ${cache.dir} have no browser binary where one should be: ${incomplete.map((build) => `${build.browser} ${build.buildId} (expected at ${build.executablePath})`).join('; ')}. The cache directory is incomplete - copied without the browser binary, or left behind by a failed install.`,
                evidence: {
                    cacheDir: cache.dir,
                    incomplete: asEvidence(incomplete),
                },
                remediation: [
                    {
                        text: 'Copy the browser cache directory again, preserving hidden files - a tar or robocopy invocation that skips dotfiles leaves the .metadata file behind and produces exactly this.',
                    },
                    {
                        text: 'Or install the browser again on a machine with internet access, and copy the whole cache directory here.',
                        command: {
                            powershell:
                                'butler-sheet-icons.exe browser install --browser chrome --browser-version recommended',
                            bash: './butler-sheet-icons browser install --browser chrome --browser-version recommended',
                        },
                    },
                ],
                docs: 'guide/advanced/air-gapped',
            })
        );

        return findings;
    },
};
