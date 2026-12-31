/**
 * Helpers for working with the sheet list returned by the Qlik engine's `SheetList`
 * session object, shared by the Qlik Sense Cloud and QSEoW code paths.
 */

import errorCodes from 'enigma.js/error-codes.js';

import { logger } from '../../globals.js';
import { getErrorCategory } from './error-categorizer.js';
import { isPuppeteerError } from './sheet-failure-evidence.js';
import { isInterrupted, interruptAbortSignal } from './interrupt.js';
import { markSheetFailure } from './run-outcome.js';

/**
 * The `qData` projection every caller needs: enough to place a sheet and see its thumbnail.
 */
export const SHEET_LIST_FIELDS = {
    thumbnail: '/thumbnail',
    rank: '/rank',
};

/**
 * The wider projection the icon-removal paths ask for. Kept as a distinct constant rather than
 * always requesting the superset, so no caller silently starts pulling fields it does not read.
 */
export const SHEET_LIST_FIELDS_EXTENDED = {
    title: '/qMetaDef/title',
    description: '/qMetaDef/description',
    thumbnail: '/thumbnail',
    cells: '/cells',
    rank: '/rank',
    columns: '/columns',
    rows: '/rows',
};

/**
 * What the screenshot paths ask for: the wider projection plus the sheet's show condition.
 *
 * Only these two callers evaluate show conditions, so the field is not folded into
 * {@link SHEET_LIST_FIELDS_EXTENDED} - spelled as an extension of it, because that is the
 * relationship, and a hand-copied superset is how the three variants drifted apart originally.
 */
export const SHEET_LIST_FIELDS_WITH_SHOW_CONDITION = {
    ...SHEET_LIST_FIELDS_EXTENDED,
    showCondition: '/showCondition',
};

/**
 * Whether a sheet has no objects on it, judged from the `cells` field of the sheet list.
 *
 * Only a `cells` array that is present and empty counts: a projection that did not ask for
 * `cells` leaves it undefined, and that must not make every sheet look empty.
 *
 * @param {object} sheet - A sheet list item.
 *
 * @returns {boolean} True when the sheet has no objects.
 */
export const sheetHasNoObjects = (sheet) =>
    Array.isArray(sheet?.qData?.cells) && sheet.qData.cells.length === 0;

/**
 * Fetches an app's sheets through a `SheetList` session object.
 *
 * The same ~15-line session-object literal was written out in all six modules that walk an app's
 * sheets, in two variants that differed only in which `qData` fields they asked for. Sonar
 * counted it as the largest duplicated block between the twins.
 *
 * @param {object} app - Open engine app handle.
 * @param {object} [qData] - The `qData` projection to request. Defaults to
 *     {@link SHEET_LIST_FIELDS}; the removal paths pass {@link SHEET_LIST_FIELDS_EXTENDED}.
 *
 * @returns {Promise<object[]>} The sheet list items, in the order the engine returned them.
 *     Sort with {@link sortSheetsByRank} before assigning sheet numbers.
 */
export const getSheetList = async (app, qData = SHEET_LIST_FIELDS) => {
    const genericListObj = await app.createSessionObject({
        qInfo: {
            qId: 'SheetList',
            qType: 'SheetList',
        },
        qAppObjectListDef: {
            qType: 'sheet',
            qData,
        },
    });
    const sheetListObj = await genericListObj.getLayout();

    return sheetListObj.qAppObjectList.qItems;
};

/**
 * Reads the address of the thumbnail a sheet shows.
 *
 * From the sheet's own properties, because the thumbnail in the sheet list has no address in it
 * (see `test-helpers/sheet-icon-state.js`).
 *
 * @param {object} app - Open engine app handle.
 * @param {object} sheet - A sheet list item.
 *
 * @returns {Promise<string>} The address. Empty for a sheet without a thumbnail.
 */
export const readSheetThumbnailUrl = async (app, sheet) => {
    const sheetObj = await app.getObject(sheet.qInfo.qId);
    const properties = await sheetObj.getProperties();

    return properties?.thumbnail?.qStaticContentUrlDef?.qUrl ?? '';
};

/**
 * Sorts a list of app sheets by their engine rank, in place.
 *
 * Sheet order matters beyond presentation: it assigns each sheet its 1-based sheet
 * number, which names the thumbnail file and decides what `--exclude-sheet-number` and
 * `--blur-sheet-number` select.
 *
 * Two things are handled here that the six hand-written copies of this comparator did
 * not:
 *
 * 1. **Missing metadata no longer aborts the app.** Reading `sheet.qData.rank`
 *    unguarded throws `TypeError: Cannot read properties of undefined (reading 'rank')`
 *    on a sheet the engine returned without `qData`. Because sorting happens before the
 *    per-sheet try/catch blocks, a single such sheet took down the whole app before one
 *    icon had been touched.
 * 2. **The ordering is now total.** The previous comparator reported "equal" for any
 *    pair involving an absent rank, which is not transitive - so one rank-less sheet
 *    could perturb the relative order of the well-formed sheets around it, and with it
 *    their sheet numbers. Sheets without a usable rank are now placed after all sheets
 *    that have one, leaving the numbering of the well-formed sheets predictable.
 *
 * Ranks are compared with `<` / `>` on their raw values rather than being coerced, which
 * keeps the ordering of valid data identical to before. Equal ranks keep their original
 * relative order, as `Array.prototype.sort` is stable.
 *
 * @param {Array<object>} sheets - Sheets from `qAppObjectList.qItems`. Sorted in place.
 *
 * @returns {Array<object>} The same array, sorted, so the call can be chained.
 */
export const sortSheetsByRank = (sheets) =>
    sheets.sort((sheet1, sheet2) => {
        const rank1 = sheet1?.qData?.rank;
        const rank2 = sheet2?.qData?.rank;
        const hasRank1 = rank1 !== undefined && rank1 !== null;
        const hasRank2 = rank2 !== undefined && rank2 !== null;

        // Sheets with no usable rank sort after every sheet that has one, keeping their
        // own relative order.
        if (!hasRank1 && !hasRank2) return 0;
        if (!hasRank1) return 1;
        if (!hasRank2) return -1;

        if (rank1 < rank2) return -1;
        if (rank1 > rank2) return 1;
        return 0;
    });

/**
 * Reports whether a sheet appears in a list of sheets carrying some QRS tag.
 *
 * Both sides of the identity comparison are guarded, and that matters more than it looks.
 * `element.engineObjectId === sheet.qInfo.qId` throws when a sheet arrives without
 * `qInfo`; adding optional chaining to only the right-hand side replaces the crash with
 * `undefined === undefined`, which is `true` - so every sheet missing its id would match
 * the tag list and be silently excluded or blurred. A sheet with no id matches nothing.
 *
 * @param {Array<object>} taggedSheets - Sheets carrying the tag, each exposing
 *     `engineObjectId`. May be undefined or empty, in which case nothing matches.
 * @param {object} sheet - Sheet from `qAppObjectList.qItems`.
 *
 * @returns {boolean} `true` only when the sheet has an engine id and that id is present in
 *     the tagged list.
 */
export const isSheetTagged = (taggedSheets, sheet) => {
    const engineObjectId = sheet?.qInfo?.qId;

    if (engineObjectId === undefined || engineObjectId === null) {
        return false;
    }

    return (taggedSheets ?? []).some((element) => element?.engineObjectId === engineObjectId);
};

/**
 * Sentinel a `runOverSheets` worker returns to say it did no work for this sheet.
 *
 * A symbol rather than a falsy value on purpose: a worker that forgets to return anything
 * yields `undefined`, and treating that as "skipped" would silently report an app in which
 * every sheet was updated as one in which nothing was attempted. The safe default is to
 * count a sheet as attempted unless the worker says otherwise.
 */
export const SHEET_SKIPPED = Symbol('sheet skipped');

/**
 * Decides whether a failure belongs to one sheet or to the whole app.
 *
 * Per-sheet isolation is right for a sheet that cannot be written - read-only, deleted
 * mid-run, owned by someone else. It is wrong for a dead engine session: every remaining
 * sheet then fails for the same reason, and the run reports "38 of 40 sheets failed" when
 * what actually happened is one dropped websocket.
 *
 * enigma.js is asked by error code rather than by message, because it has three wordings for
 * one dead socket and this loop reliably hits the one that used to be missed. `Socket closed`
 * and `Socket error` reject the requests that were *in flight* when the socket died; `Not
 * connected` is what every request issued afterwards gets. The engine sits idle here for the
 * 25-40 s each screenshot takes, so the socket almost always dies with nothing outstanding -
 * making `Not connected` the message that actually arrives, and the message list, which named
 * only `Socket closed`, silently inapplicable. All three carry `NOT_CONNECTED`, so the code
 * covers what no amount of guessing at wording did. See issue #975.
 *
 * `SESSION_SUSPENDED` is included so this stays correct if `suspendOnClose` is ever turned on:
 * the session then rejects with that instead, and it means the same thing here - the socket is
 * gone and nothing further will succeed on it.
 *
 * Net-level classification is delegated to `getErrorCategory`, which already knows about
 * refused connections, timeouts and resets. The message checks cover the Chrome DevTools
 * Protocol, whose session deaths carry no `code`, and act as a fallback for an enigma error
 * that lost its code crossing a boundary. They are deliberately whole phrases: matching a bare
 * `websocket` also caught per-sheet engine errors that merely mention the transport, aborting
 * the loop on a session that was still alive.
 *
 * @param {Error|unknown} err - Error thrown by a per-sheet worker.
 *
 * @returns {boolean} `true` when the failure is session- or connection-level, so continuing
 *     to the next sheet would only repeat it.
 */
export const isSessionLevelFailure = (err) => {
    // Only the socket-level rejections carry these codes - enigma raises a per-sheet failure
    // such as `Object not found` under its own code, and is left to the per-sheet path.
    if (
        err?.enigmaError === true &&
        (err.code === errorCodes.NOT_CONNECTED || err.code === errorCodes.SESSION_SUSPENDED)
    ) {
        return true;
    }

    if (
        ['timeout', 'connection_refused', 'host_not_found', 'connection_reset'].includes(
            getErrorCategory(err)
        )
    ) {
        return true;
    }

    const message = typeof err?.message === 'string' ? err.message.toLowerCase() : '';

    return (
        message.includes('socket closed') ||
        message.includes('not connected') ||
        message.includes('session closed') ||
        message.includes('connection closed') ||
        message.includes('target closed') ||
        message.includes('websocket connection') ||
        message.includes('websocket is not open')
    );
};

/** Puppeteer's errors for a browser that does not answer any more, or is gone. */
const BROWSER_CONTACT_ERRORS = ['ProtocolError', 'TargetCloseError', 'ConnectionClosedError'];

/**
 * Names what a session-level failure lost contact with.
 *
 * The same loop talks to the engine and to the browser, and a browser that crashed or hangs ends the
 * app just as a dropped engine session does. Which of the two it was is in the error.
 *
 * @param {Error|unknown} err - A failure {@link isSessionLevelFailure} says yes to.
 *
 * @returns {string} How the log line starts.
 */
const whatWasLost = (err) =>
    isPuppeteerError(err, ...BROWSER_CONTACT_ERRORS)
        ? 'Lost contact with the browser'
        : 'Lost the engine session';

/** Stands for a page that took too long to load, where Qlik Sense's own words stand for a refusal. */
const PAGE_LOAD_TIMEOUT = Symbol('page load timeout');

/**
 * What a sheet failed of, when the next sheet failing of the same means that it is not the sheet.
 *
 * Two things are like that: Qlik Sense's error dialog, by its words, and a page that took too long to
 * load. The second is recognised by the mark `explainPageLoadTimeout` puts on the error, not by its
 * class: a sheet part that did not appear is a `TimeoutError` too, and that is one sheet's failure
 * however often it happens.
 *
 * @param {Error|unknown} err - Error thrown by a per-sheet worker.
 *
 * @returns {string|symbol|undefined} Something to compare, or undefined for any other failure.
 */
const repeatableReason = (err) =>
    err?.senseErrorDialog ?? (err?.pageLoadTimeout === true ? PAGE_LOAD_TIMEOUT : undefined);

/**
 * Renders the WebSocket close event enigma.js attaches to a socket-level rejection.
 *
 * `Not connected` on its own says the session was gone, not why it went. enigma carries the
 * close event through as `original`, and its `code` is the one field that separates a network
 * drop (1006, no clean close frame) from a deliberate close by the far end (1000-1001, or a
 * Qlik-specific 4xxx with a reason). Without it a dropped session cannot be told from one the
 * tenant closed on purpose, which is what left issue #975 undiagnosable from its own logs.
 *
 * @param {Error|unknown} err - Error thrown by a per-sheet worker.
 *
 * @returns {string} A sentence to append to the log line, or an empty string when the error
 *     carries no close event - the errors that reach here through other paths have none.
 */
const describeCloseEvent = (err) => {
    const code = err?.original?.code;

    if (code === undefined || code === null) {
        return '';
    }

    const reason = err.original.reason;

    return ` (websocket closed with code ${code}${reason ? `, reason "${reason}"` : ''})`;
};

/**
 * Runs a per-sheet worker over an app's sheets, isolating each sheet from the others and
 * keeping count of the ones that failed.
 *
 * The counting is the point. Per-sheet isolation exists so one bad sheet does not abandon
 * the ones after it, but on its own it also swallows the outcome: an app in which every
 * sheet failed used to resolve normally and be counted a success.
 *
 * Counts are over sheets **attempted**, not sheets present. A worker that returns
 * `SHEET_SKIPPED` - the thumbnail-update paths do this for sheets no screenshot was taken
 * for - is not counted in either figure. Reporting "1 of 5" for an app where four sheets
 * were deliberately left alone and the fifth failed reads as mostly-fine when in fact
 * nothing succeeded.
 *
 * A session-level failure stops the loop rather than being isolated, and is re-thrown by
 * `assertAllProcessed()` unchanged - so the operator sees the dropped connection once,
 * rather than the same message repeated per remaining sheet under a count that blames the
 * sheets. The loop stops but does not throw immediately, so the caller still closes its
 * engine session first.
 *
 * The verdict is deliberately *not* thrown from here. Every caller has an engine session to
 * close first, so they call `assertAllProcessed()` on the result after closing. Returning a
 * bare count instead would put the same assertion at every call site - which is exactly the
 * duplication this helper exists to remove.
 *
 * @param {Array<object>} sheets - Sheets from `qAppObjectList.qItems`, already sorted.
 * @param {object} ctx - Logging and error context.
 * @param {string} ctx.logPrefix - Prefix for per-sheet failure lines, e.g. `'CLOUD UPDATE SHEETS'`.
 * @param {string} ctx.appId - App the sheets belong to.
 * @param {string} ctx.action - Verb for messages, e.g. `'update'` or `'remove icons for'`.
 * @param {new (message: string) => Error} ctx.ErrorClass - Platform error type to throw.
 * @param {boolean} [ctx.requireAttempt] - When true, finishing without attempting a single
 *     sheet is itself a failure. Callers set this when they know work was expected - the
 *     update paths pass it when thumbnails were created, since every sheet skipping means
 *     no icon was applied at all.
 * @param {(sheet: object, iSheetNum: number) => Promise<unknown>} processSheet - Worker
 *     invoked once per sheet, with the 1-based sheet number. Returns `SHEET_SKIPPED` to
 *     record that it did nothing for that sheet.
 *
 * @returns {Promise<{attempted: number, failed: number, skipped: number, changed: number, interrupted: boolean, assertAllProcessed: () => void}>}
 *     The counts - `changed` being only the sheets the worker completed, so neither a failed
 *     sheet nor the one that killed the session is included - plus `interrupted`, set when the
 *     loop stopped because the run was signalled rather than because a sheet went wrong, and a
 *     check to call once the engine session has been released.
 */
export const runOverSheets = async (sheets, ctx, processSheet) => {
    const { logPrefix, appId, action, ErrorClass, requireAttempt = false } = ctx;
    let attempted = 0;
    let changed = 0;
    let failed = 0;
    let skipped = 0;
    let iSheetNum = 1;
    let sessionFailure;
    let previousReason;
    let interrupted = false;

    for (const sheet of sheets) {
        // The sheet boundary is where an interrupted run stops within an app
        // (issue #1107). It matters most for `remove-sheet-icons`, which is
        // the one path that writes per sheet rather than per app: stopping
        // here is what keeps the report's cleared count true instead of
        // clearing more icons on the way out.
        if (isInterrupted()) {
            interrupted = true;
            logger.info(
                `${logPrefix}: Interrupted while processing app ${appId}, stopping at sheet ${iSheetNum} of ${sheets.length}`
            );
            break;
        }

        try {
            const outcome = await processSheet(sheet, iSheetNum);

            if (outcome === SHEET_SKIPPED) {
                skipped += 1;
            } else {
                attempted += 1;
                changed += 1;
                previousReason = undefined;
            }
        } catch (err) {
            // A sheet that threw was attempted, whatever it was about to return.
            attempted += 1;

            // Shutdown closes the browser under the run, so the sheet that
            // was in flight rejects with `Target closed` - which
            // `isSessionLevelFailure` matches, and would otherwise be reported
            // as a lost engine session. The engine was fine; the operator
            // stopped the run. Checked first so the wrong explanation is never
            // the one logged (issue #1107).
            if (isInterrupted()) {
                interrupted = true;
                logger.info(
                    `${logPrefix}: Sheet ${iSheetNum} in app ${appId} was abandoned when the run was interrupted`
                );
                break;
            }

            // Qlik Sense showed its error dialog instead of the sheet, or the page took too long to
            // load. Once can be about that sheet; the same for two sheets running is about the app
            // or the server, and every sheet after them would cost another page load to hear it
            // again (issues #1165 and #1034). The dialog is compared rather than interpreted, so it
            // holds in any language. Asked before `isSessionLevelFailure`, which reads messages: one
            // of these quotes a page, and the other says "timeout".
            const reason = repeatableReason(err);
            if (reason !== undefined && reason === previousReason) {
                failed += 1;
                sessionFailure = err;
                logger.error(
                    `${logPrefix}: Failed to ${action} sheet ${iSheetNum} ('${sheet?.qMeta?.title}', ID ${sheet?.qInfo?.qId}) in app ${appId} for the same reason as the sheet before it, abandoning the remaining sheets: ${err.message}`
                );
                break;
            }
            previousReason = reason;

            if (reason === undefined && isSessionLevelFailure(err)) {
                // Not this sheet's fault, and every sheet after it would fail identically.
                sessionFailure = err;
                logger.error(
                    `${logPrefix}: ${whatWasLost(err)} while processing app ${appId} at sheet ${iSheetNum}, abandoning the remaining sheets: ${err?.message ?? err}${describeCloseEvent(err)}`
                );
                break;
            }

            failed += 1;
            logger.error(
                `${logPrefix}: Failed to ${action} sheet ${iSheetNum} ('${sheet?.qMeta?.title}', ID ${sheet?.qInfo?.qId}) in app ${appId}: ${err?.message ?? err}`
            );
        }

        iSheetNum += 1;
    }

    return {
        attempted,
        failed,
        skipped,
        changed,
        interrupted,
        assertAllProcessed: () => {
            // Surface the real cause, not a sheet count that would blame the sheets.
            if (sessionFailure) {
                throw sessionFailure;
            }

            // Marked, so the report can tell an app whose other sheets were done from one in
            // which nothing was (issue #1096). Still thrown: see markSheetFailure.
            if (failed > 0) {
                throw markSheetFailure(
                    new ErrorClass(
                        `Failed to ${action} ${failed} of ${attempted} sheet(s) in app ${appId}`
                    ),
                    failed
                );
            }

            // Last of the three, deliberately (issue #1107). An interrupted app
            // still has to throw, so the caller stops and the app loop counts
            // it - but a real failure outranks the interrupt, because the two
            // ask the operator for different things and only one of them is
            // still true after a re-run. Checked first, an interrupt at sheet 5
            // erased four genuine failures at sheets 1-4: the app was reported
            // as merely abandoned, `failedApps` was 0, and the operator re-ran
            // without ever learning those sheets were broken.
            //
            // The run's own abort goes with it as the cause, and that is what
            // tells this apart from a failure: both app loops and the
            // processors' logging ask `isAbortArtifact`, which finds it down the
            // chain. Thrown bare, an app the operator stopped was counted as
            // failed and logged as an error (issue #1210). It is the abort and
            // not the error of the sheet that was in flight, because the loop
            // also stops at a sheet boundary with no error in hand - and where
            // there was one, it was already filed as abandoned on the interrupt
            // alone, so its wording must not get a second say.
            if (interrupted) {
                throw new ErrorClass(
                    `App ${appId} was abandoned when the run was interrupted, after ${changed} sheet(s) had been processed`,
                    { cause: interruptAbortSignal().reason }
                );
            }

            if (requireAttempt && attempted === 0) {
                throw new ErrorClass(
                    `No sheet in app ${appId} could be matched to a generated thumbnail, so no icon was ${action}d. All ${skipped} sheet(s) were skipped.`
                );
            }
        },
    };
};

/**
 * Logs the run card's per-app closing line for a thumbnail-update pass and
 * returns the count of sheets changed.
 *
 * One helper for both platform twins - the wording and the derivation must
 * not drift between them. Call it BEFORE `assertAllProcessed()`: the line
 * states writes that have already been persisted, and when one bad sheet is
 * about to make the app partly done (issue #1096), the operator must still
 * learn that the other sheets were changed - those writes are irreversible
 * whatever the app is counted as.
 *
 * @param {{changed: number, attempted: number, skipped: number}|undefined} sheetRun -
 *     The result from {@link runOverSheets}, or undefined when the app had no sheets.
 *
 * @returns {number} How many sheets were changed.
 */
export const logUpdatedSheetSummary = (sheetRun) => {
    const changed = sheetRun?.changed ?? 0;
    const total = (sheetRun?.attempted ?? 0) + (sheetRun?.skipped ?? 0);

    logger.info(`  updated ${changed} of ${total} sheet(s) with new thumbnails`);

    return changed;
};

/**
 * Persists an app, but only when a sheet was actually changed.
 *
 * `app.doSave()` used to be called once per sheet, from inside the loop. That wrote the app
 * N times for N sheets, and wrote it even when every sheet had been skipped - a run that
 * changed nothing still produced a new app version.
 *
 * The count is passed in rather than tracked here, so there is no way to end up with an
 * unbound placeholder in the message. An earlier attempt at this shipped a literal `{n}` to
 * operators in two of its four copies.
 *
 * Trade-off worth knowing: saving once at the end means a session lost mid-loop persists
 * nothing, where per-sheet saving left the sheets processed so far already written. That is
 * deliberate - it matches how a failed app is reported everywhere else here, all-or-nothing
 * with the old icons intact, rather than a mix of old and new nobody asked for.
 *
 * @param {object} app - Open engine app handle.
 * @param {object} ctx - Logging context.
 * @param {string} ctx.logPrefix - Prefix for the log line, e.g. `'CLOUD UPDATE SHEETS'`.
 * @param {string} ctx.appId - App being saved.
 * @param {number} changedCount - How many sheets had their properties written. Anything that
 *     is not a positive number suppresses the save, so an accidental `undefined` cannot
 *     write an app nothing touched.
 *
 * @returns {Promise<boolean>} `true` if the app was saved, `false` if there was nothing to save.
 */
export const saveIfChanged = async (app, { logPrefix, appId }, changedCount) => {
    if (!(changedCount > 0)) {
        logger.verbose(
            `${logPrefix}: No sheet in app ${appId} was changed, so the app was not saved`
        );
        return false;
    }

    await app.doSave();
    logger.verbose(`${logPrefix}: Saved app ${appId} after changing ${changedCount} sheet(s)`);

    return true;
};
