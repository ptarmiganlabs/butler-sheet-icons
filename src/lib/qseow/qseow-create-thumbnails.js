import path from 'node:path';

import { logger, appVersion, setLoggingLevel, bsiExecutablePath, isSea } from '../../globals.js';
import { redactOptions } from '../util/redact-secrets.js';
import { restoreLiveTerminal } from '../util/run-live.js';
import { qseowVerifyContentLibraryExists } from './qseow-contentlibrary.js';
import { qseowVerifyCertificatesExist } from './qseow-certificates.js';
import {
    describeSenseRelease,
    senseReleaseOf,
    withQseowSenseRelease,
} from './qseow-sense-release.js';
import { qseowProcessApp } from './qseow-process-app.js';
import { createQseowRunSession } from './qseow-run-session.js';
import { qseowPlanApp } from './qseow-plan-app.js';
import { listAppsByTag } from './qseow-app-lookup.js';
import { readQseowPlanFacts } from './qseow-tagged-sheets.js';
import { runQseowAppTagPreflight, runQseowSheetTagPreflight } from './qseow-preflight.js';
import { isSupplied } from '../util/option-values.js';
import { toAppIdList } from '../util/app-ids.js';
import { QSEOW_SHEET_PARTS, QSEOW_SHEET_PART_LABELS } from './sheet-parts.js';
import { logError } from '../util/log-error.js';
import { noteJsonRunError } from '../util/run-report-json.js';
import { QseowError } from '../util/errors.js';
import { checkQseowLoginMethod } from '../browser/login-credentials.js';
import {
    runOverAppsWithReport,
    announceDryRun,
    emitRunHeader,
    startLiveRunView,
    selectionCounts,
    buildSheetRules,
    buildSheetPartSection,
    buildBrowserPlanSection,
    buildAppOwnerPlanSection,
} from '../util/run-report.js';
import { movesObjectsWithOwner, withAppOwnerChange } from '../util/temporary-app-owner.js';
import { qseowAppOwners, resolveQseowOwnerTarget } from './qseow-app-owner.js';

/**
 * Create thumbnails for Qlik Sense Enterprise on Windows (QSEoW).
 *
 * @param {object} givenOptions - Object containing options for creating thumbnails.
 * @param {string} givenOptions.host - Hostname of QSEoW server.
 * @param {number} givenOptions.port - Port number of QSEoW server.
 * @param {string} givenOptions.username - Username for QSEoW server.
 * @param {string} givenOptions.userdirectory - User directory for QSEoW server.
 * @param {string} givenOptions.password - Password for QSEoW server.
 * @param {string} givenOptions.contentlibrary - Name of content library where thumbnails will be stored.
 * @param {string[]} givenOptions.appid - IDs of apps for which thumbnails will be created. Added to
 *     whatever `qliksensetag` matches rather than replacing it.
 * @param {string} givenOptions.qliksensetag - Tag for which apps will be processed.
 * @param {string} givenOptions.includesheetpart - Optional parameter to include sheet parts in the thumbnails. Values: 1, 2, 3, 4. Normalised to a string on entry, so a number is also accepted.
 * @param {string} givenOptions.certfile - Path to certificate file.
 * @param {string} givenOptions.certkeyfile - Path to certificate key file.
 * @param {string} givenOptions.loglevel - Log level for the operation.
 *
 * @returns {Promise<object|false>} The run outcome (`run-outcome.js`): how many apps were selected,
 *     attempted, succeeded and failed, which `runCommand` grades into the exit code (issue #1090).
 *     `false` when the run stopped before its first app - invalid options, missing certificates,
 *     no content library, a sheet tag or `--qliksensetag` that does not exist, an unreachable
 *     server.
 */
export const qseowCreateThumbnails = async (givenOptions) => {
    let options = givenOptions;
    let runSession;

    try {
        setLoggingLevel(options.loglevel);

        // Emitted here rather than in the command handler: the wizard calls
        // this worker directly, and the header's rung must be decided from
        // the options the run actually uses - wizard answers included. The
        // decided rung is threaded through the whole run so the header and
        // the blocks cannot disagree.
        const rung = emitRunHeader({
            version: appVersion,
            jobLabel: 'QSEoW sheet thumbnails',
            options,
        });

        const dryRun = Boolean(options.dryRun);
        if (dryRun) {
            // Before anything connects: without this the log opens exactly like
            // a real run and the first dry-run marker arrives after the last app.
            announceDryRun('qseow create-sheet-thumbnails', rung);
        }

        // The live view (rung C, issue #1075). Null on every other rung and
        // on dry runs; every use below is optional-chained so this worker
        // reads identically with and without it.
        const live = startLiveRunView({ rung, dryRun });

        logger.info('Starting creation of thumbnails for Qlik Sense Enterprise on Windows (QSEoW)');
        logger.verbose(`Running as standalone app: ${isSea}`);
        logger.debug(`BSI executable path: ${bsiExecutablePath}`);
        logger.debug(`Options: ${JSON.stringify(redactOptions(options), null, 2)}`);

        const appIdsToProcess = [];

        // Commander always yields a string here (.default('1') and .env() both produce
        // strings), but programmatic and test callers may pass a number. Normalise once so the
        // check below - and the string-only sheet-part comparisons downstream in
        // qseow-process-app.js - see a consistent type.
        options.includesheetpart = String(options.includesheetpart);

        // CLI callers are validated at parse time by the .choices() on the option definition,
        // built from the same list. This check protects programmatic and test callers that
        // bypass Commander.
        if (!QSEOW_SHEET_PARTS.includes(options.includesheetpart)) {
            logger.error(
                `Invalid --includesheetpart paramater: ${options.includesheetpart}. Aborting`
            );
            throw Error('Invalid --includesheetpart paramater');
        }

        // Before anything connects, and on dry runs too: a run that cannot sign in should say so
        // now, not at the first app's login page. Credentials alongside --skip-login are refused
        // here - the browser signs in as the Windows account running BSI, and a logon user that
        // is never used suggests the operator expects a different identity. --login-method is
        // settled here too (issue #1259): it and --skip-login must agree, and `session` takes no
        // password.
        checkQseowLoginMethod(options, { logPrefix: 'QSEOW', ErrorClass: QseowError });

        // Verify QSEoW certificates exist. The live rows here and below are
        // bound to these awaits - each resolves only when its real call has
        // returned, so a hang shows as the row that never resolves.
        live?.beginStep('certificates');
        const certsExist = await qseowVerifyCertificatesExist(options);
        if (certsExist === false) {
            live?.stepFailed('certificates');
            logger.error('Missing certificate file(s). Aborting');
            throw Error('Missing certificate file(s)');
        } else {
            live?.stepDone(
                'certificates',
                [path.basename(options.certfile), path.basename(options.certkeyfile)].join(live.sep)
            );
            logger.verbose(`Certificate files found`);
        }

        // Verify content library exists
        live?.beginStep('content library');
        const contentLibraryExists = await qseowVerifyContentLibraryExists(options);
        if (contentLibraryExists === false) {
            live?.stepFailed('content library', `"${options.contentlibrary}"`);
            logger.error(`Content library '${options.contentlibrary}' does not exist - aborting`);
            throw Error('Content library does not exist');
        } else {
            live?.stepDone('content library', `"${options.contentlibrary}" exists`);
            logger.verbose(`Content library '${options.contentlibrary}' exists`);
        }

        // Which Qlik Sense release the server runs (issue #1088), once per run: a sign-out can depend
        // on it. Here, because the check above has shown that the repository service answers, and
        // because --change-app-owner may sign in, and out, before the first app. On dry runs too, so
        // that they say what a real run would use. From here on `options` is a copy that names it.
        options = await withQseowSenseRelease(options);

        // The one Qlik Sense session every app is opened with (issue #1312). Nothing is signed in yet:
        // that happens at the first app, or below for --change-app-owner.
        runSession = createQseowRunSession(options);

        // Every tag named by --blur-sheet-tag and --exclude-sheet-tag must exist before any app is
        // opened (issue #1099). A misspelled blur tag matches no sheet in any app, and the run
        // would publish readable thumbnails of the sheets it was meant to hide. Dry runs check
        // too: a dry run that passes and a real run that then refuses would be worse than none.
        await runQseowSheetTagPreflight(options, live);

        // The tag --qliksensetag selects apps by must exist as well (issue #1286). One that does
        // not selects no apps: without --appid the run would stop with "No apps to process", which
        // reads like a tag nobody has put on an app yet, and with --appid it would quietly process
        // only the named apps. Checked before the app list is read, on dry runs too.
        await runQseowAppTagPreflight(options, live);

        // Apps named directly. --appid is variadic, so this is a list.
        const namedAppIds = toAppIdList(options.appid);
        appIdsToProcess.push(...namedAppIds);

        // --appid and --qliksensetag are additive, not alternatives: apps named either
        // way are all processed. runOverApps() dedupes, so an app that is both named by
        // --appid and carries the tag is still processed once.
        live?.beginStep('app list');
        let taggedAppIds = [];
        // The same rule the pre-flight applied: a blank --qliksensetag is no tag at all, neither
        // looked up nor refused.
        const useTag = isSupplied(options.qliksensetag);
        if (useTag) {
            // Get all apps matching the tag in --qliksensetag. listAppsByTag returns
            // { id, name } so a picker can label them; only the ids matter here.
            let taggedApps;
            try {
                taggedApps = await listAppsByTag(options);
            } catch (err) {
                // Resolved before the error is passed on, or the row would vanish with the
                // animation and nothing would say which step failed (issue #1287). Same in the
                // Cloud twin.
                live?.stepFailed('app list');
                throw err;
            }
            taggedAppIds = taggedApps.map((app) => app.id);
            appIdsToProcess.push(...taggedAppIds);
        }

        // Plan-time facts for the run card: published-app count and the tag
        // rules' match counts across the selected apps. Read-only, and
        // degrades to nulls rather than failing the run.
        const planFacts = await readQseowPlanFacts(options, appIdsToProcess);

        // Resolved only now, after every pre-run read: the row states what
        // the loop will actually iterate. Counts come from the same
        // deduplicating rule the report's plan block uses, so the two rows
        // cannot disagree about a repeated --appid - and an empty selection
        // resolves the row as FAILED, because the very next thing the run
        // does is abort with "No apps to process" (issue #1110).
        if (live) {
            const counts = selectionCounts({ namedAppIds, selectorAppIds: taggedAppIds });
            const detail = [
                `${counts.total} apps`,
                `${counts.named} named`,
                ...(useTag ? [`${counts.fromSelector} tagged`] : []),
            ].join(live.sep);
            if (counts.total === 0) {
                live.stepFailed('app list', detail);
            } else {
                live.stepDone('app list', detail);
            }
        }

        // --change-app-owner (issue #1209): who owns each app while it is processed, decided once
        // and before any app is touched, so a run that cannot tell stops here having changed
        // nothing. Skipped for an empty selection: the run is about to stop with "No apps to
        // process", and with --skip-login finding out takes a browser sign-in.
        let ownerTarget = null;
        if (options.changeAppOwner === true && appIdsToProcess.length > 0) {
            live?.beginStep('app owner');
            try {
                ownerTarget = await resolveQseowOwnerTarget(options, { dryRun, runSession });
            } catch (err) {
                live?.stepFailed('app owner');
                throw err;
            }
            live?.stepDone('app owner', ownerTarget?.label ?? 'browser login user');
        }

        const owners = qseowAppOwners(options);
        const { planApp, processApp } = withAppOwnerChange(
            {
                options,
                owners,
                target: ownerTarget,
                logPrefix: 'QSEOW APP OWNER',
                ErrorClass: QseowError,
            },
            {
                planApp: (appId, report) => qseowPlanApp(appId, options, report),
                processApp: (appId, report) => qseowProcessApp(appId, options, report, runSession),
            }
        );

        return await runOverAppsWithReport({
            command: 'qseow create-sheet-thumbnails',
            dryRun,
            options,
            rung,
            appIds: appIdsToProcess,
            namedAppIds,
            selectorAppIds: taggedAppIds,
            selector: useTag ? { option: 'qliksensetag', value: options.qliksensetag } : null,
            plan: {
                target: {
                    platform: 'qseow',
                    host: options.host,
                    port: options.port ?? null,
                    secure: options.secure,
                    prefix: options.prefix ?? '',
                    enginePort: options.engineport,
                    qrsPort: options.qrsport,
                    schemaVersion: options.schemaversion,
                    release: {
                        label: options.senseVersion,
                        origin: describeSenseRelease(senseReleaseOf(options)),
                    },
                },
                auth: {
                    apiUser: { directory: options.apiuserdir, userId: options.apiuserid },
                    certFile: options.certfile,
                    // No logon user with --skip-login: none is typed, and the one the proxy
                    // signs in is only known once the browser is in - the live view names it.
                    logonUser:
                        options.skipLogin === true
                            ? null
                            : { directory: options.logonuserdir, userId: options.logonuserid },
                    skipLogin: options.skipLogin === true,
                    loginMethod: options.loginMethod,
                },
                appOwner: buildAppOwnerPlanSection(options, ownerTarget, {
                    givesObjectsBack: movesObjectsWithOwner(owners),
                }),
                sheetPart: buildSheetPartSection(options.includesheetpart, QSEOW_SHEET_PART_LABELS),
                rules: buildSheetRules(options, {
                    includeTagRules: true,
                    excludeTagSheetCount: planFacts.excludeTagSheetCount,
                    blurTagSheetCount: planFacts.blurTagSheetCount,
                }),
                browser: buildBrowserPlanSection(options),
                output: { imageDir: options.imagedir, platformDir: 'qseow' },
                writes: {
                    kind: 'thumbnails',
                    contentLibrary: options.contentlibrary,
                    publishedAppCount: planFacts.publishedAppCount,
                },
            },
            logPrefix: { plan: 'QSEOW PLAN APP', process: 'QSEOW PROCESS APP' },
            emptySelectionHint: 'Check the --appid and --qliksensetag options.',
            planApp,
            processApp,
            // Signs out while a stop is still handled gracefully, and before the verdict.
            afterApps: runSession.end,
        });
    } catch (err) {
        // First, unconditionally: a throw mid-animation must hand the cursor
        // and the console transport back before anything else is logged.
        // No-op when no live view is active.
        restoreLiveTerminal();

        logError('QSEOW CREATE THUMBNAILS 2', err);
        // For the JSON run report: the reason the run never reached an app (issue #1090).
        noteJsonRunError(err);

        return false;
    } finally {
        // For a run that signed in and then stopped before its first app. After any other run the
        // session has been ended already, and this does nothing.
        await runSession?.end();
    }
};
