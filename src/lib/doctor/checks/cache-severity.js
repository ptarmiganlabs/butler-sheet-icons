/**
 * Whether a problem with the browser cache actually stopped this run.
 *
 * Shared by every cache check, because getting it wrong in either direction breaks the command's
 * one job. `browser check` is documented as a deployment gate, so:
 *
 * - reporting a cache fault as an **error** when a browser was found and launched anyway fails a
 *   Sense server that works. A leftover build directory from an interrupted install, or an
 *   unreadable cache that a configured `--browser-executable-path` means nothing will ever read,
 *   both produced exactly that - a report saying `Launched: yes` and then `Result: FAILED`;
 * - reporting it as a **warning** when it is the reason nothing could be selected lets a broken
 *   machine pass.
 *
 * Two conditions, and both must hold for it to be a failure: the cache had to be the thing being
 * consulted, and nothing can have been selected in the end. The second is what the checks were
 * missing - they judged the cache's contents in isolation, never asking whether a browser was
 * found regardless.
 *
 * Note this deliberately does not ask *which* build was selected. A run that selected a browser is
 * a run that works, whatever else is lying about in the directory.
 *
 * @param {object} ctx - The check context.
 *
 * @returns {boolean} `true` when the cache problem is why this machine has no browser.
 */
export const failedTheRun = (ctx) => Boolean(ctx.cache.inUse) && !ctx.detection.selection;

/**
 * Whether a fault in these cached builds is why this run has no browser.
 *
 * Narrower than {@link failedTheRun}, which asks about the cache as a whole. A run needs one exact
 * build, so a fault in another one did not stop it: with the needed build absent, repairing an
 * older one beside it leaves the run where it was. Reported as an error all the same, the older
 * build took over the `Result:` line and the first of the next steps, and silenced the finding that
 * names the real obstacle.
 *
 * No build id is known for a version that only the internet can resolve, such as `stable`. Any
 * build of the right type will do then, so a fault in any of them counts.
 *
 * @param {object} ctx - The check context.
 * @param {object[]} builds - The cached builds that have the fault.
 *
 * @returns {boolean} `true` when the fault is why this machine has no browser.
 */
export const stoppedTheRun = (ctx, builds) => {
    const needed = ctx.detection.resolvedBuildId;

    return failedTheRun(ctx) && (!needed || builds.some((build) => build.buildId === needed));
};
