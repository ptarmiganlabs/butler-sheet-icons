import { CLEAR_REASON } from './sheet-decision-reasons.js';
import { parseHeadlessOption } from './headless-option.js';
import { noteVersionShown } from './early-stop.js';
import { CAPTURE_VIEWPORT, thumbnailHeightForWidth } from './thumbnail-aspect.js';
import { unmatchedInEveryApp } from './unmatched-sheet-selectors.js';

/**
 * Rung A of the run-output ladder (issue #1073): the plain renderer.
 *
 * Pure functions from a run report to arrays of strings - no API calls, no
 * config reading, no I/O, no imports from globals. That is what makes every
 * block snapshot-testable, and it is also what keeps this module importable
 * from anywhere (leaf commands included) without dragging the logger's module
 * graph into sixty test mock factories.
 *
 * Everything this module itself emits - headings, rules, labels - is pure
 * ASCII, deliberately: this is the rung that has to survive a legacy Windows
 * console and a non-UTF-8 code page without `symbols.js` being consulted at
 * all. App and sheet *names* are user data and are passed through untouched;
 * ASCII-purifying them would corrupt the one thing the operator needs to
 * recognise (see the scope note on #1073).
 */

/**
 * The horizontal rule framing the header and closing the verdict.
 */
export const RUN_FRAME = '='.repeat(60);

/**
 * Width of the label column in the plan and verdict blocks. Two leading
 * spaces plus this padding puts every value in the same column.
 */
const LABEL_WIDTH = 14;

/**
 * One aligned `label value` line for the plan and verdict blocks.
 *
 * @param {string} label - Left-hand label, e.g. `apps`.
 * @param {string} value - The value text.
 *
 * @returns {string} The padded line.
 */
const row = (label, value) => `  ${label.padEnd(LABEL_WIDTH)}${value}`;

/**
 * The run header: what is running and on which platform.
 *
 * This subsumes the former `App version: x.y.z` line, which was logged from
 * eleven separate call sites - the version lives here now, next to what the
 * command is about to do, rather than as a bare number.
 *
 * @param {string} version - The Butler Sheet Icons version.
 * @param {string} jobLabel - Short job description, e.g. `QSEoW sheet thumbnails`.
 *
 * @returns {string[]} The header lines.
 */
export const renderRunHeaderLines = (version, jobLabel) => [
    RUN_FRAME,
    ` BUTLER SHEET ICONS ${version} -- ${jobLabel}`,
    RUN_FRAME,
];

/**
 * Emit the run header through a logger.
 *
 * The logger is a parameter, not an import: every call site already has one,
 * and taking it keeps this module free of the globals dependency.
 *
 * @param {object} log - Logger exposing `info`.
 * @param {string} version - The Butler Sheet Icons version.
 * @param {string} jobLabel - Short job description.
 *
 * @returns {void}
 */
export const logRunHeader = (log, version, jobLabel) => {
    for (const line of renderRunHeaderLines(version, jobLabel)) {
        log.info(line);
    }

    // The version is out, so a failure from here on is not stamped with it again (issue #1207).
    // Here rather than at the callers: every header goes through this function, the board rung's
    // included, so no command can show a header and leave this unset.
    noteVersionShown();
};

/**
 * `true`/'true' handling for boolean-ish CLI options: Commander delivers a
 * boolean from a default and a string from the command line or an env var.
 *
 * Used for `secure`, whose connection-side consumer applies exactly this test
 * (`qseow-enigma.js`). NOT used for `headless`: the launch path interprets
 * unknown values as headless-on via `parseHeadlessOption`, and the plan must
 * describe what the launch will do, not apply its own rule.
 *
 * @param {boolean|string} value - The option value.
 *
 * @returns {boolean} Whether the option is on.
 */
export const isOptionEnabled = (value) => value === true || value === 'true';

/**
 * Whether the report describes an icon-removal command.
 *
 * Decided from `report.command`, never sniffed from recorded rows or from the
 * optional plan sections: a remove run over zero sheets - or one whose caller
 * supplied no plan at all - must still summarise in remove vocabulary.
 *
 * @param {object} report - The report.
 *
 * @returns {boolean} True for remove-sheet-icons reports.
 */
export const isRemovalReport = (report) => (report.command ?? '').includes('remove-sheet-icons');

/**
 * The option an app selection was made by and its values, e.g. `--qliksensetag "Sales"`.
 *
 * Several values are each followed by how many apps they selected, zero included, for the reason
 * given at {@link describeRule}: the number is what shows a wrong one. A single value has its
 * number in front of the text already.
 *
 * @param {object} selector - From `buildAppSelector`.
 *
 * @returns {string} The text.
 */
const describeAppSelector = (selector) => {
    const { option, value, values } = selector;
    const list =
        values?.length > 1
            ? values.map((entry) => `"${entry.value}" (${entry.apps})`).join(', ')
            : `"${value}"`;

    return `--${option} ${list}`;
};

/**
 * The provenance parts of the app-selection line, shared wording with the
 * pre-#1073 dry-run report: named count, selector count, overlap.
 *
 * Exported for the contact-sheet renderer (issue #1074), which states the
 * same provenance on its `apps` row - one wording, two layouts.
 *
 * @param {object} selection - `report.selection` from `recordSelection`.
 *
 * @returns {string[]} The parts, ready to join with `, `.
 */
export const selectionParts = (selection) => {
    const parts = [`${selection.named} named by --appid`];

    if (selection.selector) {
        parts.push(
            `${selection.fromSelector} matched by ${describeAppSelector(selection.selector)}`
        );
    }

    const overlap = selection.named + selection.fromSelector - selection.total;
    if (overlap > 0) {
        parts.push(`${overlap} selected twice`);
    }

    return parts;
};

/**
 * Renders one sheet rule for the plan block, e.g. `tag "confidential" (3 sheets)`.
 *
 * The match count is the anti-#840 payload: a tag rule always prints how many
 * sheets it matched across the selected apps, zero included - a zero next to a
 * tag the operator typed is the cheapest possible "check your spelling".
 *
 * @param {object} rule - A rule from the plan's `rules` section.
 * @param {string} rule.option - The long option name without dashes.
 * @param {string[]} rule.values - The rule's values.
 * @param {number|null} [rule.matchedSheetCount] - Sheets matched across the
 *     selected apps, when a cheap server-side count exists (QSEoW tags only).
 *
 * @returns {string} The rendered rule.
 */
const describeRule = ({ option, values, matchedSheetCount = null }) => {
    // The option name ends in the rule kind: exclude-sheet-tag -> tag.
    const kind = option.split('-').pop();
    const quoted = kind === 'tag' || kind === 'title';
    const list = quoted ? values.map((v) => `"${v}"`).join(', ') : values.join(', ');
    const count = matchedSheetCount === null ? '' : ` (${matchedSheetCount} sheets)`;

    return `${kind} ${list}${count}`;
};

/**
 * A rules line for the plan block: every rule, or an explicit `none`.
 *
 * `none` is printed rather than the line being omitted, because the absence
 * of a rule is exactly what an operator checking "did my exclude flag
 * register?" needs stated. Exported for the contact-sheet renderer, which
 * shows the same rules with the same match counts.
 *
 * @param {Array<object>} rules - Rules of one kind (exclude or blur).
 *
 * @returns {string} The joined rule descriptions.
 */
export const describeRules = (rules) =>
    rules.length === 0 ? 'none' : rules.map(describeRule).join(', ');

/**
 * The target lines: which server or tenant the run talks to.
 *
 * @param {object} target - The plan's `target` section.
 *
 * @returns {string[]} One line for Cloud, two or three for QSEoW.
 */
const renderTarget = (target) => {
    if (target.platform !== 'qseow') {
        return [row('tenant', target.tenantUrl)];
    }

    const scheme = isOptionEnabled(target.secure) ? 'https' : 'http';
    const hostPort = target.port ? `${target.host}:${target.port}` : target.host;
    const proxy = target.prefix ? `virtual proxy "${target.prefix}"` : 'no virtual proxy';

    return [
        row('server', `${hostPort}   ${scheme}, ${proxy}`),
        row(
            '',
            `engine ${target.enginePort}, qrs ${target.qrsPort}, schema ${target.schemaVersion}`
        ),
        // Only for a run that needs to know it: icon removal opens no browser (issue #1088).
        ...(target.release
            ? [row('release', `${target.release.label}   ${target.release.origin}`)]
            : []),
    ];
};

/**
 * The auth lines: which identities the run uses. Never a password or key value.
 *
 * @param {object} auth - The plan's `auth` section.
 *
 * @returns {string[]} The auth lines.
 */
const renderAuth = (auth) => {
    if (auth.apiUser) {
        const lines = [
            row(
                'api user',
                `${auth.apiUser.directory}\\${auth.apiUser.userId} via ${auth.certFile}`
            ),
        ];
        // Only when the run actually logs into the web UI: qseow
        // remove-sheet-icons works over the engine session alone, so it has
        // no logon identity to report and must not render one. With
        // --skip-login the proxy signs the browser in, so there is none to name.
        // `--login-method skip` sets the same `skipLogin`, so both flags are named.
        if (auth.skipLogin) {
            lines.push(row('logon', 'skipped (--skip-login or --login-method skip)'));
        } else if (auth.logonUser) {
            // `session` signs in with no password (issue #1259); say so beside the user.
            const method = auth.loginMethod === 'session' ? ' (session)' : '';
            lines.push(
                row('logon user', `${auth.logonUser.directory}\\${auth.logonUser.userId}${method}`)
            );
        }

        return lines;
    }

    const lines = [row('auth', 'API key')];
    if (auth.skipLogin) {
        lines.push(row('logon', 'skipped (--skip-login)'));
    } else if (auth.logonUserId) {
        lines.push(row('logon user', auth.logonUserId));
    }

    return lines;
};

/**
 * The facts behind the writes warning, shared by the plain plan block and the
 * contact-sheet board (issue #1074): what kind of write, how many apps, the
 * dry-run tense, and the published-count suffix.
 *
 * One decision tree rather than two - the writes warning is the one line
 * both renderers exist to get right, and a new `writes.kind` or a changed
 * published-count rule must reach both from a single place. Each renderer
 * supplies only its own casing and voice.
 *
 * @param {object} report - The report.
 *
 * @returns {{kind: string, appCount: number, would: boolean, published: string}|null}
 *     The facts, or null when there is nothing to warn about - no writes
 *     section, or an empty selection whose write was never possible.
 */
export const describeWrites = (report) => {
    const writes = report.plan?.writes;
    const appCount = report.selection?.total ?? report.apps.length;

    if (!writes || appCount === 0) {
        return null;
    }

    const published =
        writes.publishedAppCount === null || writes.publishedAppCount === undefined
            ? ''
            : `, ${writes.publishedAppCount} of them published`;

    return {
        kind: writes.kind,
        appCount,
        would: Boolean(report.dryRun),
        published,
        // Whether the removal also deletes thumbnail files from app media
        // libraries. Cloud does; QSEoW clears the engine property only and
        // leaves the content library alone. The default is the narrower
        // claim, so a caller that forgets the flag understates rather than
        // promises a deletion that never happens.
        mediaFiles: Boolean(writes.mediaFiles),
    };
};

/**
 * The writes warning: the one line in the plan block written in capitals,
 * because it is the part with no undo.
 *
 * @param {object} report - The report; `dryRun` decides WILL vs WOULD.
 *
 * @returns {string} The warning line.
 */
const renderWrites = (report) => {
    const writes = describeWrites(report);

    // Null-safe by contract, not by the caller's guard: renderRunPlanLines
    // happens to pre-filter with the same predicate, but this function must
    // not crash the plan block if the two ever drift or a new caller skips
    // the guard - the board's warningLine already honours the null the same
    // way.
    if (!writes) {
        return '';
    }

    if (writes.kind === 'clear-icons') {
        const verb = writes.would ? 'WOULD REMOVE' : 'WILL REMOVE';
        const media = writes.mediaFiles ? ' and thumbnail media files' : '';

        // The published suffix belongs here as much as on the thumbnail
        // branch, and on QSEoW more so: a published app is the one whose save
        // the removal will be refused by.
        return `  ${verb} sheet icons${media} from ${writes.appCount} app(s)${writes.published}`;
    }

    const verb = writes.would ? 'WOULD OVERWRITE' : 'WILL OVERWRITE';

    return `  ${verb} existing sheet thumbnails in ${writes.appCount} app(s)${writes.published}`;
};

/**
 * The rows a build's extensions contribute to the plan, as plan lines.
 *
 * Each row's first line sits beside its label and every further line is a
 * continuation under it - the `server` row's pattern. The rows arrive
 * normalised by `runPlanRows`, so every one has a label and at least one line;
 * this only lays them out.
 *
 * @param {Array<{label: string, lines: string[]}>|undefined} rows - The plan's
 *     `extensionRows`, absent in a report built without the runner.
 *
 * @returns {string[]} The lines, none when there are no rows.
 */
const renderExtensionRows = (rows = []) =>
    rows.flatMap(({ label, lines }) => [
        row(label, lines[0]),
        ...lines.slice(1).map((line) => row('', line)),
    ]);

/**
 * The plan block: everything the run resolved, rendered before the first write.
 *
 * Sheet selection fails silently where connection problems fail loudly (issue
 * #993), so the app count with its provenance and the rule match counts -
 * zeroes included - are the safety content here; the rest is orientation.
 *
 * @param {object} report - A report whose `plan` section has been recorded.
 *
 * @returns {string[]} The block's lines, empty when the report carries no plan.
 */
export const renderRunPlanLines = (report) => {
    const { plan, selection } = report;

    if (!plan) {
        return [];
    }

    const lines = ['', 'PLAN'];

    if (plan.target) {
        lines.push(...renderTarget(plan.target));
    }
    if (plan.auth) {
        lines.push(...renderAuth(plan.auth));
    }

    const appOwner = describeAppOwnerPlan(report);
    if (appOwner) {
        const who = appOwner.target ?? 'the browser login user (known once a real run signs in)';
        lines.push(
            row(
                'app owner',
                `${appOwner.would ? 'would be ' : ''}temporarily ${who} for each app, restored after (${appOwner.waitSeconds}s wait)`
            )
        );

        if (appOwner.givesObjectsBack) {
            lines.push(
                row(
                    '',
                    `${appOwner.target ?? 'that user'}'s own objects in an app ${appOwner.would ? 'would be' : 'are'} given back after`
                )
            );
        }
    }

    if (selection) {
        lines.push(row('apps', `${selection.total}   ${selectionParts(selection).join(', ')}`));
    }
    if (plan.sheetPart) {
        lines.push(
            row(
                'sheet part',
                `${plan.sheetPart.value} of ${plan.sheetPart.max} -- ${plan.sheetPart.label}`
            )
        );
    }
    if (plan.rules) {
        lines.push(row('exclude', describeRules(plan.rules.exclude)));
        lines.push(row('blur', describeRules(plan.rules.blur)));
    }
    if (plan.browser) {
        // parseHeadlessOption, not isOptionEnabled: the label must match what
        // the launch will actually do, and the launch treats every value
        // except an explicit false as headless.
        const window = parseHeadlessOption(plan.browser.headless) ? 'headless' : 'visible window';
        // Named only when on (issue #1235), so the default row reads exactly as it always has.
        const gpu = plan.browser.gpu === true ? ', GPU on' : '';
        lines.push(
            row(
                'browser',
                `${plan.browser.name} (version: ${plan.browser.version}), ${window}${gpu}, ${plan.browser.pageWaitSeconds}s per sheet`
            )
        );
    }
    if (plan.output) {
        // The shape is a promise the capture keeps (#1246): it resizes the
        // browser until the captured sheet part is 3:2, and warns when it
        // cannot. The size is stated for a part as wide as the window, which
        // every part measured on QSEoW and Qlik Cloud was; the hub shows the
        // files scaled down, at 150x100 in the app overview.
        const { width } = CAPTURE_VIEWPORT;
        lines.push(
            row(
                'images',
                `${plan.output.imageDir}/${plan.output.platformDir}/<app-id>   3:2, ${width}x${thumbnailHeightForWidth(width)} for a full-width sheet part`
            )
        );
    }
    // The writes warning is suppressed for an empty selection: "WILL
    // OVERWRITE ... 0 app(s)" in capitals right before the no-apps error
    // would describe a write that was never possible.
    const showsWrites = Boolean(plan.writes) && (report.selection?.total ?? report.apps.length) > 0;

    if (showsWrites) {
        if (plan.writes.contentLibrary) {
            lines.push(row('uploads to', `content library "${plan.writes.contentLibrary}"`));
        } else if (plan.writes.kind === 'thumbnails') {
            lines.push(row('uploads to', `each app's media library, "thumbnails" folder`));
        }
    }

    // What the build's own contributions will do (issue #1232): after core's
    // rows, so they never displace one, and before the warning, so the line
    // with no undo stays the block's last. Not behind the writes guard -
    // they describe the run, not its writes.
    lines.push(...renderExtensionRows(plan.extensionRows));

    if (showsWrites) {
        lines.push(renderWrites(report));
    }

    // No trailing blank: the app loop prints its own separator before each
    // `app i/n` line, and two blanks in a row read as an accident.
    return lines;
};

/**
 * What to say about one app and section access (issue #1105).
 *
 * @param {boolean|null|undefined} sectionAccess - The engine's answer from `section-access.js`:
 *     null when it did not say, and undefined when it was not asked, as when removing icons.
 *
 * @returns {string|null} The words, or null when there is nothing to say.
 */
export const sectionAccessNote = (sectionAccess) => {
    if (sectionAccess === true) {
        return 'uses section access';
    }

    return sectionAccess === null ? 'section access not known' : null;
};

/**
 * The per-app progress line logged once an app's name and sheet count are
 * known, under the `app i/n` line the app loop already printed.
 *
 * @param {object} app - App facts.
 * @param {string} app.name - App name.
 * @param {number} app.sheetCount - Number of sheets.
 * @param {boolean} [app.published] - Whether the app is published, when known.
 * @param {boolean|null} [app.sectionAccess] - Whether the app uses section access; null when the
 *     engine did not say.
 *
 * @returns {string} The line.
 */
export const appProgressLine = ({ name, sheetCount, published, sectionAccess }) => {
    const publishedNote =
        published === undefined || published === null
            ? ''
            : `, ${published ? 'published' : 'not published'}`;
    const accessNote = sectionAccessNote(sectionAccess);

    // A missing name must not print the literal "undefined" - callers fall
    // back to the app id where they have one; this is the last resort.
    return `  "${name ?? ''}" -- ${sheetCount} sheet(s)${publishedNote}${accessNote ? `, ${accessNote}` : ''}`;
};

/**
 * Sheet numbers and titles with the option they were given to, one text per option:
 * `--blur-sheet-title "Salse", "Margins"`. Quoted and separated as in the plan block's rules.
 *
 * @param {Array<{option: string, value: string}>} selectors - From `unmatched-sheet-selectors.js`.
 *
 * @returns {string[]} One text per option, in the order the options first appear.
 */
const describeSheetSelectors = (selectors) =>
    [...new Set(selectors.map(({ option }) => option))].map((option) => {
        const values = selectors
            .filter((selector) => selector.option === option)
            .map(({ value }) => (option.endsWith('-title') ? `"${value}"` : value));

        return `--${option} ${values.join(', ')}`;
    });

/**
 * The progress line for sheet numbers and titles that match no sheet in one app (issue #1280),
 * printed under the app's own line.
 *
 * @param {Array<{option: string, value: string}>} selectors - The app's unmatched values, at least one.
 *
 * @returns {string} The line.
 */
export const appUnmatchedLine = (selectors) =>
    `  no sheet matches ${describeSheetSelectors(selectors).join(' or ')}`;

/**
 * What to say about tags or collections that selected no app, in a run that has apps from
 * elsewhere (issue #1093). A run with no apps at all stops with an error that says so.
 *
 * @param {object} report - The report.
 *
 * @returns {string[]} One sentence, without a full stop, or none.
 */
const unmatchedAppSelectorLines = (report) => {
    const { selection } = report;
    const empty = (selection?.selector?.values ?? []).filter(({ apps }) => apps === 0);

    if (empty.length === 0 || selection.total === 0) {
        return [];
    }

    const values = empty.map(({ value }) => `"${value}"`).join(', ');

    return [`--${selection.selector.option} ${values} matched no app`];
};

/**
 * What to say about the values that matched nothing in the whole run: tags and collections that
 * selected no app, then sheet numbers and titles that matched no sheet (issue #1280). One sentence
 * per option.
 *
 * One wording for the plain verdict, the board verdict and the dry-run report. For sheets it names
 * how many apps were checked, because the statement goes no further than that: an app that could
 * not be opened may have the sheet.
 *
 * @param {object} report - The report.
 *
 * @returns {string[]} The sentences, without a full stop. Empty when everything matched.
 */
export const unmatchedLines = (report) => {
    const { appsChecked, selectors } = unmatchedInEveryApp(report.apps);
    const where =
        appsChecked === 1 ? 'the 1 app checked' : `any of the ${appsChecked} apps checked`;

    return [
        ...unmatchedAppSelectorLines(report),
        ...describeSheetSelectors(selectors ?? []).map(
            (text) => `${text} matched no sheet in ${where}`
        ),
    ];
};

/**
 * The plain verdict's rows for {@link unmatchedLines}.
 *
 * Exported so that the emitter can tell them from the rest of the block: they are logged as
 * warnings, everything else at `info`.
 *
 * @param {object} report - The report.
 *
 * @returns {string[]} The rows, possibly none.
 */
export const renderUnmatchedRows = (report) =>
    unmatchedLines(report).map((line) => row('NO MATCH', line));

/**
 * Whose data access the thumbnails are made with: the user in the browser.
 *
 * @param {object|undefined} auth - The plan's `auth` section.
 *
 * @returns {string} The user, or a description when only the browser's sign-in decides who it is.
 */
const thumbnailUser = (auth) => {
    if (auth?.logonUser) {
        return `${auth.logonUser.directory}\\${auth.logonUser.userId}`;
    }

    return auth?.logonUserId && !auth.skipLogin
        ? auth.logonUserId
        : 'the account that the browser is signed in as';
};

/**
 * What to say about section access in the whole run (issue #1105): one sentence about the apps
 * that use it, and one about the apps where that is not known.
 *
 * One wording for the plain verdict, the board verdict and the dry-run report. It is only about
 * apps that got thumbnails from this run, or would get them: an app that failed, or whose sheets
 * were all excluded, shows nobody anything new.
 *
 * @param {object} report - The report.
 *
 * @returns {string[]} The sentences, without a full stop. Empty when there is nothing to say.
 */
export const sectionAccessLines = (report) => {
    const apps = report.apps.filter((app) =>
        report.dryRun
            ? app.sheets.some(({ action }) => action === 'update' || action === 'blur')
            : app.sheetsUpdated > 0
    );
    const describe = (answer, text) => {
        const found = apps.filter((app) => app.sectionAccess === answer);
        const named = found.slice(0, 5).map((app) => `"${app.name ?? app.id}"`);
        const more = found.length > named.length ? ` and ${found.length - named.length} more` : '';

        return found.length > 0
            ? [`${found.length} app(s) ${text}: ${named.join(', ')}${more}`]
            : [];
    };

    return [
        ...describe(
            true,
            `with section access ${report.dryRun ? 'would get' : 'got'} thumbnails made with the data access of ${thumbnailUser(report.plan?.auth)}, seen by everybody who opens the app`
        ),
        ...describe(null, 'may use section access, but Qlik Sense did not say'),
    ];
};

/**
 * The per-sheet progress line: countable, and short enough for a terminal.
 *
 * Replaces a ~230-column line; the sheet id, engine sheet id, description,
 * approved, published and hidden fields move to `verbose`, where they are
 * still available to anyone debugging.
 *
 * @param {object} sheet - Sheet facts.
 * @param {number} sheet.n - 1-based sheet number.
 * @param {number} sheet.total - Number of sheets in the app.
 * @param {string} sheet.label - What happened: `captured`, `blurred`, `excluded`, `cleared`, `no icon`.
 * @param {string} sheet.title - Sheet title, user data, passed through untouched.
 * @param {string|null} [sheet.reason] - The responsible option, when there is one.
 *
 * @returns {string} The line.
 */
export const sheetProgressLine = ({ n, total, label, title, reason = null }) =>
    // `title ?? ''`: a sheet with no qMeta prints empty quotes, never the
    // literal "undefined" - matching the dry-run renderer's guard.
    `  sheet ${String(n).padStart(2)}/${total}  ${label.padEnd(8)}  '${title ?? ''}'${reason ? `  (${reason})` : ''}`;

/**
 * Elapsed time as `1h 2m`, `6m 12s` or `45s`.
 *
 * @param {number} ms - Elapsed milliseconds.
 *
 * @returns {string} The human-readable duration.
 */
export const formatElapsed = (ms) => {
    const totalSeconds = Math.round(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    if (minutes > 0) {
        return `${minutes}m ${seconds}s`;
    }

    return `${seconds}s`;
};

/**
 * A byte count as `n B`, `n.n KB` or `n.n MB`.
 *
 * @param {number} bytes - The byte count.
 *
 * @returns {string} The human-readable size.
 */
export const formatBytes = (bytes) => {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }

    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/**
 * Sums a nullable per-app numeric field, returning null when no app recorded it.
 *
 * @param {object} report - The report.
 * @param {string} field - The per-app field name.
 *
 * @returns {number|null} The sum, or null when the field was never recorded.
 */
const sumAppField = (report, field) => {
    let sum = null;

    for (const app of report.apps) {
        if (typeof app[field] === 'number') {
            sum = (sum ?? 0) + app[field];
        }
    }

    return sum;
};

/**
 * Totals over the per-sheet rows the processors recorded while each sheet
 * happened, in the vocabulary the verdict speaks.
 *
 * Extracted so the plain verdict and the contact-sheet verdict (issue #1074)
 * count from one place - two counting loops would be two chances for the
 * boards to disagree about the same run.
 *
 * The dry-run summary counts from here too (issue #1115). It used to keep its
 * own loop, bucketing on `sheet.action` alone, and that second loop did
 * disagree: a no-op clear was reported as an icon that would be cleared by the
 * plan and as a sheet that had no icon by the run. A plan and the run it
 * predicts are counted by one rule or they are two answers about one app.
 *
 * @param {object} report - The report.
 *
 * @returns {{seen: number, captured: number, blurred: number, excluded: number,
 *     cleared: number, noIcon: number}} The counts.
 */
export const verdictCounts = (report) => {
    const counts = { seen: 0, captured: 0, blurred: 0, excluded: 0, cleared: 0, noIcon: 0 };

    for (const app of report.apps) {
        for (const sheet of app.sheets) {
            counts.seen += 1;
            if (sheet.action === 'skip') {
                counts.excluded += 1;
            } else if (sheet.action === 'blur') {
                counts.captured += 1;
                counts.blurred += 1;
            } else if (sheet.action === 'update') {
                counts.captured += 1;
            } else if (sheet.action === 'clear') {
                if (sheet.reason === CLEAR_REASON.NO_ICON) {
                    counts.noIcon += 1;
                } else {
                    counts.cleared += 1;
                }
            }
        }
    }

    return counts;
};

/**
 * The verdict's app-level and outcome facts, shared by the plain verdict and
 * the contact-sheet verdict (issue #1074).
 *
 * Extracted for the same reason as {@link verdictCounts}: these were derived
 * inline by both renderers, and a change to what counts as a failed app or
 * which apps contribute kept-image bytes must reach both verdicts or they
 * describe different runs. The sums follow the recorded-or-null rule - a
 * number in either verdict is always a number that happened.
 *
 * @param {object} report - The report.
 *
 * @returns {{okApps: number, failedApps: number, partialApps: number, emptySelection: boolean,
 *     stopped: boolean, stopReason: string|null, appOwners: object|null,
 *     sheetsUpdated: number|null, imagesKeptFiles: number|null,
 *     imagesKeptBytes: number|null, mediaFilesDeleted: number|null}} The facts.
 *     `appOwners` comes from {@link appOwnerFacts}.
 */
export const verdictFacts = (report) => {
    const failedApps = report.apps.filter((app) => app.failed).length;

    // An app abandoned mid-run is neither ok nor failed (issue #1107). Counted
    // out of `okApps` as well as out of `failedApps`, or an interrupted run
    // would claim to have finished an app it stopped halfway through.
    const interruptedApps = report.apps.filter((app) => app.interrupted && !app.partial).length;

    // Partly done (issue #1096): some sheets' work landed, some sheets failed. Neither ok nor
    // failed, so counted out of both. It outranks interrupted, as in the JSON report: an app that
    // was partly done when the signal arrived still has failed sheets to look at.
    const partialApps = report.apps.filter((app) => app.partial && !app.failed).length;

    return {
        okApps: report.apps.length - failedApps - partialApps - interruptedApps,
        failedApps,
        partialApps,
        interruptedApps,
        interrupted: Boolean(report.interrupted),
        // A run stopped on purpose - a failed owner restore, issue #1209 - not by a signal.
        stopped: Boolean(report.stopped),
        stopReason: report.stopped
            ? (report.stopped.reason ??
              'an app owner could not be restored, so no further app was started')
            : null,
        notStartedApps: report.appsNotStarted ?? 0,
        appOwners: appOwnerFacts(report),
        emptySelection: (report.selection?.total ?? 0) === 0 && report.apps.length === 0,
        sheetsUpdated: sumAppField(report, 'sheetsUpdated'),
        imagesKeptFiles: sumAppField(report, 'imagesKeptFiles'),
        imagesKeptBytes: sumAppField(report, 'imagesKeptBytes'),
        mediaFilesDeleted: sumAppField(report, 'mediaFilesDeleted'),
    };
};

/**
 * The `apps` line's counts, as one string.
 *
 * A shared builder for the same reason `verdictFacts` and `describeWrites`
 * are: the plain verdict and the board verdict must never be able to disagree
 * about how many apps were done. The two interrupt counts appear only when
 * they are non-zero, so an ordinary run's line is unchanged.
 *
 * `not started` is the number that matters after a Ctrl-C - it is what is left
 * to re-run - and it is deliberately distinct from `interrupted`, which is the
 * single app that was in flight.
 *
 * @param {object} facts - From {@link verdictFacts}.
 *
 * @returns {string} e.g. `7 ok, 1 interrupted, 4 not started`.
 */
export const appCountSummary = (facts) => {
    const parts = [`${facts.okApps} ok`];

    // Only when there are any, like the interrupt counts, so an ordinary run's line is unchanged.
    if (facts.partialApps > 0) {
        parts.push(`${facts.partialApps} partial`);
    }

    if (facts.failedApps > 0) {
        parts.push(`${facts.failedApps} failed`);
    } else if (!facts.interrupted) {
        // Kept unconditionally on an ordinary run: `0 failed` is the shape
        // every existing run has printed, and operators grep for it.
        parts.push('0 failed');
    }

    if (facts.interruptedApps > 0) {
        parts.push(`${facts.interruptedApps} interrupted`);
    }

    if (facts.notStartedApps > 0) {
        parts.push(`${facts.notStartedApps} not started`);
    }

    return parts.join(', ');
};

/**
 * The plan's owner-change facts, shared by the plain plan block and the board (issue #1209).
 *
 * @param {object} report - The report.
 *
 * @returns {{target: string|null, would: boolean, waitSeconds: number,
 *     givesObjectsBack: boolean}|null} Who becomes each app's owner - null when only a real
 *     run's sign-in can tell - or null when `--change-app-owner` is off.
 */
export const describeAppOwnerPlan = (report) => {
    const appOwner = report.plan?.appOwner;

    if (!appOwner) {
        return null;
    }

    return {
        target: appOwner.target ?? null,
        would: Boolean(report.dryRun),
        waitSeconds: appOwner.waitSeconds,
        givesObjectsBack: Boolean(appOwner.givesObjectsBack),
    };
};

/** Owner states in which an app may still have the temporary owner. */
const OWNER_NOT_RESTORED = new Set(['changing', 'changed', 'restore-failed']);

/** Owner states in which the app is back with its owner. */
const OWNER_RESTORED = new Set(['restored', 'giving-back', 'give-back-failed']);

/** Owner states in which the temporary owner may still be missing some of its own objects. */
const OWNER_NOT_RETURNED = new Set(['giving-back', 'give-back-failed']);

/**
 * The temporary owner's own objects in one app that still have to be given back (issue #1277).
 *
 * While the app may still have the temporary owner, that is every object the temporary owner had
 * in it before the run: giving the app back moves all of them to the app's owner. Once the app is
 * back, it is the ones that had not been given back yet.
 *
 * @param {object} owner - An entry from `report.appOwners`.
 *
 * @returns {Array<{id: string, name: string, objectType: string}>} The objects. Empty when nothing
 *     is left to give back.
 */
export const objectsStillToGiveBack = (owner) => {
    if (OWNER_NOT_RESTORED.has(owner.state)) {
        return owner.ownObjects ?? [];
    }

    return OWNER_NOT_RETURNED.has(owner.state) ? (owner.notGivenBack ?? []) : [];
};

/**
 * App objects as the log, the dry run and the verdict name them (issue #1209).
 *
 * @param {Array<{id: string, name: string, objectType: string}>} objects - The objects.
 * @param {object} [how] - How to list them.
 * @param {boolean} [how.ids] - Add each object's id, which the QMC can search for.
 * @param {number} [how.max] - Name at most this many, and count the rest.
 *
 * @returns {string} e.g. `sheet "Joe's notes", bookmark "Q3" and 2 more`. Load script, data model
 *     and similar objects have no name, and are listed by type alone.
 */
export const describeObjects = (objects, { ids = false, max = Infinity } = {}) => {
    const named = objects
        .slice(0, max)
        .map(
            ({ id, name, objectType }) =>
                `${objectType}${name ? ` "${name}"` : ''}${ids ? ` (${id})` : ''}`
        );
    const more = objects.length - named.length;

    return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
};

/**
 * What `--change-app-owner` did, for both verdicts (issue #1209).
 *
 * `notRestored` and `notReturned` are the parts that matter: every app that may still have the
 * temporary owner, and every app where objects the temporary owner had before the run may still
 * be with the app's owner - because the restore or the give-back failed, or because the verdict
 * is being rendered by a second signal or the shutdown watchdog halfway through either.
 *
 * @param {object} report - The report.
 *
 * @returns {{restored: number, unchanged: number, kept: number, changeFailed: number,
 *     changedElsewhere: number, notRestored: object[], objectsGivenBack: number,
 *     objectOwner: string|null, notReturned: object[]}|null} The facts, or null when no owner
 *     was looked at.
 */
export const appOwnerFacts = (report) => {
    const owners = report.appOwners ?? [];

    if (owners.length === 0) {
        return null;
    }

    const count = (state) => owners.filter((owner) => owner.state === state).length;

    return {
        restored: owners.filter((owner) => OWNER_RESTORED.has(owner.state)).length,
        unchanged: count('unchanged'),
        kept: count('kept'),
        changeFailed: count('change-failed'),
        changedElsewhere: count('changed-elsewhere'),
        notRestored: owners.filter((owner) => OWNER_NOT_RESTORED.has(owner.state)),
        objectsGivenBack: owners.reduce((sum, owner) => sum + (owner.givenBack ?? 0), 0),
        objectOwner: owners.find((owner) => owner.to)?.to ?? null,
        notReturned: owners.filter(
            (owner) => OWNER_NOT_RETURNED.has(owner.state) && owner.notGivenBack?.length > 0
        ),
    };
};

/**
 * The verdict's owner summary, as one string.
 *
 * @param {object} facts - From {@link appOwnerFacts}.
 *
 * @returns {string} e.g. `3 changed and restored, 2 object(s) given back to ACME\joe, 1 kept`.
 */
export const appOwnerSummary = (facts) => {
    const parts = [`${facts.restored} changed and restored`];

    if (facts.objectsGivenBack > 0) {
        parts.push(`${facts.objectsGivenBack} object(s) given back to ${facts.objectOwner}`);
    }
    if (facts.unchanged > 0) {
        parts.push(`${facts.unchanged} already owned`);
    }
    if (facts.kept > 0) {
        parts.push(`${facts.kept} kept`);
    }
    if (facts.changeFailed > 0) {
        parts.push(`${facts.changeFailed} could not be changed`);
    }
    if (facts.changedElsewhere > 0) {
        parts.push(`${facts.changedElsewhere} changed by someone else meanwhile`);
    }
    if (facts.notRestored.length > 0) {
        parts.push(`${facts.notRestored.length} NOT RESTORED`);
    }
    if (facts.notReturned.length > 0) {
        const objects = facts.notReturned.reduce(
            (sum, owner) => sum + owner.notGivenBack.length,
            0
        );
        parts.push(`${objects} object(s) NOT RETURNED`);
    }

    return parts.join(', ');
};

/**
 * One app that may still have the temporary owner, as the verdict names it.
 *
 * Giving such an app back by hand moves the temporary owner's own objects in it to the original
 * owner as well, so the line says when there are any; the log lists them.
 *
 * @param {object} owner - An entry from `report.appOwners`.
 *
 * @returns {string} e.g. `app 2d3f… "Sales" may still be owned by ACME\joe - its owner was ACME\anna`.
 */
export const notRestoredOwnerLine = (owner) => {
    const line = `app ${owner.appId}${owner.appName ? ` "${owner.appName}"` : ''} may still be owned by ${owner.to} - its owner was ${owner.from}`;
    const own = owner.ownObjects?.length ?? 0;

    return own > 0
        ? `${line}. Giving it back also hands ${owner.to}'s own ${own} object(s) in it to ${owner.from}; give those back afterwards (listed in the log)`
        : line;
};

/**
 * One app where objects the temporary owner had before the run may still be with the app's
 * owner, as the verdict names it.
 *
 * @param {object} owner - An entry from `report.appOwners`, with `notGivenBack`.
 *
 * @returns {string} e.g. `app 2d3f… "Sales": 1 object(s) ACME\joe owned before the run may now be
 *     owned by the app's owner - sheet "Joe's notes"`.
 */
export const notReturnedLine = (owner) =>
    `app ${owner.appId}${owner.appName ? ` "${owner.appName}"` : ''}: ${owner.notGivenBack.length} object(s) ${owner.to} owned before the run may now be owned by the app's owner - ${describeObjects(owner.notGivenBack, { max: 5 })}`;

/**
 * What a real run would do with one app's owner, as the dry-run report says it.
 *
 * @param {object} owner - An entry from `report.appOwners`, recorded by the planner.
 *
 * @returns {string|null} The line, or null for a state a dry run does not record.
 */
export const dryRunOwnerLine = (owner) => {
    if (owner.state === 'unchanged') {
        return `Owner: already ${owner.to}, so it would be left as it is`;
    }

    if (owner.state === 'kept') {
        return `Owner: ${owner.from} would be kept - ${owner.reason}`;
    }

    if (owner.state === 'planned') {
        const line = `Owner: ${owner.from} would be changed to ${owner.to ?? 'the browser login user'} while the app is processed, then restored`;
        const own = owner.ownObjects ?? [];

        return own.length > 0
            ? `${line}. ${owner.to} already owns ${own.length} object(s) in the app, which the change back would move to ${owner.from}; they would be given back to ${owner.to} after: ${describeObjects(own, { max: 10 })}`
            : line;
    }

    return null;
};

/**
 * The verdict block: what actually changed, and whether the run worked.
 *
 * This is the part that does not exist at all today - a run in which 66
 * thumbnails were uploaded and a run in which a mistyped tag matched nothing
 * both used to end silently and identically. Rendered from the report alone,
 * so every number here is a number that was recorded while it happened.
 *
 * @param {object} report - The report, after the app loop has finished and
 *     `succeeded`/`finishedAt` have been set on it.
 *
 * @returns {string[]} The block's lines.
 */
export const renderRunVerdictLines = (report) => {
    const facts = verdictFacts(report);

    // INTERRUPTED rather than FAILED, because they call for different
    // responses: a failed run is something to investigate, an interrupted one
    // is something to re-run (issue #1107). The counts below say how much of
    // it is left to re-run. PARTIAL rather than FAILED for a run that exits 2
    // (issue #1268): some apps were processed, and the counts say which failed.
    let result = 'FAILED';
    if (facts.interrupted) {
        result = 'INTERRUPTED';
    } else if (report.succeeded) {
        result = 'ok';
    } else if (report.partial) {
        result = 'PARTIAL';
    }
    const lines = ['', `RESULT  ${result}`];

    if (facts.emptySelection) {
        lines.push(row('apps', '0 selected - nothing was done'));
        lines.push(RUN_FRAME);

        return lines;
    }

    lines.push(row('apps', appCountSummary(facts)));

    if (facts.stopped) {
        lines.push(row('stopped', facts.stopReason));
    }

    const { seen, captured, blurred, excluded, cleared, noIcon } = verdictCounts(report);

    // Decided from report.command via isRemovalReport, never from the
    // optional plan sections: a removal run whose caller supplied no plan
    // must still summarise in remove vocabulary.
    if (isRemovalReport(report)) {
        const noIconNote = noIcon > 0 ? `, ${noIcon} had no icon` : '';
        lines.push(
            row('sheets', `${seen} seen, ${cleared} icon(s) cleared${noIconNote}`),
            ...renderUnmatchedRows(report)
        );

        if (facts.mediaFilesDeleted !== null) {
            lines.push(
                row(
                    'media',
                    `${facts.mediaFilesDeleted} thumbnail file(s) deleted from app media libraries`
                )
            );
        }
    } else {
        const blurNote = blurred > 0 ? ` (${blurred} blurred)` : '';
        lines.push(
            row('sheets', `${seen} seen, ${captured} captured${blurNote}, ${excluded} excluded`),
            ...renderUnmatchedRows(report)
        );

        if (facts.sheetsUpdated !== null) {
            const destination = report.plan?.writes?.contentLibrary
                ? `content library "${report.plan.writes.contentLibrary}"`
                : 'app media libraries';
            lines.push(
                row(
                    'thumbnails',
                    `${facts.sheetsUpdated} sheet(s) given new thumbnails in ${destination}`
                )
            );
        }

        if (facts.imagesKeptFiles !== null && report.plan?.output) {
            lines.push(
                row(
                    'images kept',
                    `${report.plan.output.imageDir}/${report.plan.output.platformDir}   ${facts.imagesKeptFiles} file(s), ${formatBytes(facts.imagesKeptBytes ?? 0)}`
                )
            );
        }
    }

    for (const line of sectionAccessLines(report)) {
        lines.push(row('note', line));
    }

    // Every app that may still have the temporary owner, or whose temporary owner may still be
    // missing objects, gets a line of its own: the summary count alone would leave the operator
    // to find which apps in the log.
    if (facts.appOwners) {
        lines.push(row('app owner', appOwnerSummary(facts.appOwners)));

        for (const owner of facts.appOwners.notRestored) {
            lines.push(row('NOT RESTORED', notRestoredOwnerLine(owner)));
        }

        for (const owner of facts.appOwners.notReturned) {
            lines.push(row('NOT RETURNED', notReturnedLine(owner)));
        }
    }

    if (typeof report.startedAt === 'number' && typeof report.finishedAt === 'number') {
        lines.push(row('elapsed', formatElapsed(report.finishedAt - report.startedAt)));
    }

    lines.push(RUN_FRAME);

    return lines;
};
