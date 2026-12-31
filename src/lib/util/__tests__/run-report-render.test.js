import { describe, test, expect } from '@jest/globals';
import {
    RUN_FRAME,
    renderRunHeaderLines,
    logRunHeader,
    renderRunPlanLines,
    renderRunVerdictLines,
    appProgressLine,
    sheetProgressLine,
    formatElapsed,
    formatBytes,
    isOptionEnabled,
    verdictFacts,
    appCountSummary,
    dryRunOwnerLine,
    describeObjects,
    selectionParts,
    appUnmatchedLine,
    renderUnmatchedRows,
    sectionAccessLines,
} from '../run-report-render.js';
import {
    createRunReport,
    recordSelection,
    addAppToReport,
    buildAppSelector,
    buildSheetRules,
} from '../run-report.js';
import { EXCLUDE_REASON, BLUR_REASON, CLEAR_REASON } from '../sheet-decision-reasons.js';

/**
 * The frame-only ASCII property from issue #1073, scoped per the comment on
 * that issue: everything the renderer itself emits must be plain ASCII, while
 * app and sheet names are user data and pass through untouched.
 */
const PURE_ASCII = /^[\x20-\x7e\n]*$/;

/**
 * A representative QSEoW create report, mirroring the shape the worker
 * assembles: tag rules with match counts (one of them zero - the anti-#840
 * number), a published-app count, and the content library destination.
 *
 * @param {object} [overrides] - Report fields to override.
 *
 * @returns {object} The report.
 */
const qseowReport = (overrides = {}) => {
    const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
    recordSelection(report, {
        namedAppIds: ['app-1', 'app-7'],
        selectorAppIds: ['app-1', 'app-2', 'app-3', 'app-4', 'app-5', 'app-6'],
        selector: {
            option: 'qliksensetag',
            value: 'sheet-thumbnails',
            values: [{ value: 'sheet-thumbnails', apps: 6 }],
        },
    });
    report.plan = {
        target: {
            platform: 'qseow',
            host: 'qs-prod-1.company.com',
            port: null,
            secure: true,
            prefix: '',
            enginePort: '4747',
            qrsPort: '4242',
            schemaVersion: '12.612.0',
        },
        auth: {
            apiUser: { directory: 'INTERNAL', userId: 'sa_api' },
            certFile: './cert/client.pem',
            logonUser: { directory: 'COMPANY', userId: 'bsi_svc' },
        },
        sheetPart: { value: '2', max: '4', label: 'objects + sheet title' },
        rules: {
            exclude: [
                { option: 'exclude-sheet-tag', values: ['no-thumbnail'], matchedSheetCount: 0 },
                { option: 'exclude-sheet-number', values: ['1'], matchedSheetCount: null },
            ],
            blur: [{ option: 'blur-sheet-tag', values: ['confidential'], matchedSheetCount: 3 }],
        },
        browser: {
            name: 'chrome',
            version: 'recommended',
            headless: true,
            pageWaitSeconds: 5,
        },
        output: { imageDir: './img', platformDir: 'qseow' },
        writes: {
            kind: 'thumbnails',
            contentLibrary: 'Butler sheet thumbnails',
            publishedAppCount: 6,
        },
    };

    return Object.assign(report, overrides);
};

describe('renderRunHeaderLines / logRunHeader', () => {
    test('frames the version and job label', () => {
        expect(renderRunHeaderLines('9.9.9', 'QSEoW sheet thumbnails')).toEqual([
            RUN_FRAME,
            ' BUTLER SHEET ICONS 9.9.9 -- QSEoW sheet thumbnails',
            RUN_FRAME,
        ]);
    });

    test('logRunHeader writes each line through the given logger at info', () => {
        const lines = [];
        logRunHeader({ info: (line) => lines.push(line) }, '9.9.9', 'browser install');

        expect(lines).toHaveLength(3);
        expect(lines[1]).toBe(' BUTLER SHEET ICONS 9.9.9 -- browser install');
    });
});

describe('renderRunPlanLines - QSEoW create', () => {
    test('renders every section of a representative plan', () => {
        expect(renderRunPlanLines(qseowReport())).toEqual([
            '',
            'PLAN',
            '  server        qs-prod-1.company.com   https, no virtual proxy',
            '                engine 4747, qrs 4242, schema 12.612.0',
            '  api user      INTERNAL\\sa_api via ./cert/client.pem',
            '  logon user    COMPANY\\bsi_svc',
            '  apps          7   2 named by --appid, 6 matched by --qliksensetag "sheet-thumbnails", 1 selected twice',
            '  sheet part    2 of 4 -- objects + sheet title',
            '  exclude       tag "no-thumbnail" (0 sheets), number 1',
            '  blur          tag "confidential" (3 sheets)',
            '  browser       chrome (version: recommended), headless, 5s per sheet',
            '  images        ./img/qseow/<app-id>   3:2, 1230x820 for a full-width sheet part',
            '  uploads to    content library "Butler sheet thumbnails"',
            '  WILL OVERWRITE existing sheet thumbnails in 7 app(s), 6 of them published',
        ]);
    });

    test('names the Qlik Sense release under the server, for a run that has one (issue #1088)', () => {
        const report = qseowReport();
        report.plan.target.release = {
            label: '2026-May',
            origin: 'detected from repository build 31.62.3.0',
        };

        expect(renderRunPlanLines(report).slice(2, 5)).toEqual([
            '  server        qs-prod-1.company.com   https, no virtual proxy',
            '                engine 4747, qrs 4242, schema 12.612.0',
            '  release       2026-May   detected from repository build 31.62.3.0',
        ]);
    });

    test('names the GPU on the browser row only when --browser-gpu is on (issue #1235)', () => {
        const report = qseowReport();
        report.plan.browser = { ...report.plan.browser, gpu: true };

        expect(renderRunPlanLines(report)).toContain(
            '  browser       chrome (version: recommended), headless, GPU on, 5s per sheet'
        );
    });

    test('a zero-match tag count is printed, not omitted', () => {
        // The one number that matters most: a renderer that silently dropped
        // "(0 sheets)" would reintroduce the silent no-op from #840.
        expect(renderRunPlanLines(qseowReport()).join('\n')).toContain(
            'tag "no-thumbnail" (0 sheets)'
        );
    });

    test('a dry run says WOULD, a real run says WILL', () => {
        expect(renderRunPlanLines(qseowReport()).join('\n')).toContain('WILL OVERWRITE');
        expect(renderRunPlanLines(qseowReport({ dryRun: true })).join('\n')).toContain(
            'WOULD OVERWRITE'
        );
    });

    test('absent rules are stated as none rather than omitted', () => {
        const report = qseowReport();
        report.plan.rules = { exclude: [], blur: [] };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('exclude       none');
        expect(text).toContain('blur          none');
    });

    test('a report without a plan renders nothing', () => {
        const report = createRunReport({ command: 'x', dryRun: false });

        expect(renderRunPlanLines(report)).toEqual([]);
    });

    test('port and virtual proxy render when set', () => {
        const report = qseowReport();
        report.plan.target.port = '8443';
        report.plan.target.prefix = 'form';

        expect(renderRunPlanLines(report).join('\n')).toContain(
            'qs-prod-1.company.com:8443   https, virtual proxy "form"'
        );
    });

    test('the headless label follows the launch semantics: unknown values mean headless', () => {
        // The launch path (parseHeadlessOption) treats everything except an
        // explicit false as headless. The plan must say what the launch will
        // do, not apply a stricter rule of its own.
        for (const value of ['1', 'yes', 'TRUE', '', undefined]) {
            const report = qseowReport();
            report.plan.browser.headless = value;
            expect(renderRunPlanLines(report).join('\n')).toContain('headless');
            expect(renderRunPlanLines(report).join('\n')).not.toContain('visible window');
        }

        const report = qseowReport();
        report.plan.browser.headless = 'false';
        expect(renderRunPlanLines(report).join('\n')).toContain('visible window');
    });

    test('an empty selection suppresses the overwrite warning', () => {
        // "WILL OVERWRITE ... 0 app(s)" in capitals right before the no-apps
        // error would describe a write that was never possible.
        const report = qseowReport();
        recordSelection(report, { namedAppIds: [], selectorAppIds: [], selector: null });

        const text = renderRunPlanLines(report).join('\n');
        expect(text).not.toContain('OVERWRITE');
        expect(text).not.toContain('uploads to');
    });
});

describe('renderRunPlanLines - rows a build contributes (issue #1232)', () => {
    const contributed = [
        { label: 'watermark', lines: ['"DRAFT", bottom right'] },
        { label: 'frame', lines: ['2px, dark blue', 'on the blurred copy too'] },
    ];

    const withRows = (extensionRows, overrides) => {
        const report = qseowReport(overrides);
        report.plan.extensionRows = extensionRows;

        return report;
    };

    // The community build's every-run case: the runner always records the
    // section, and an empty one must leave the block byte for byte as it was.
    test('no rows leave the representative plan exactly as it was', () => {
        expect(renderRunPlanLines(withRows([]))).toEqual(renderRunPlanLines(qseowReport()));
    });

    test('rows land after core rows and before the warning, extra lines as continuations', () => {
        expect(renderRunPlanLines(withRows(contributed)).slice(-6)).toEqual([
            '  images        ./img/qseow/<app-id>   3:2, 1230x820 for a full-width sheet part',
            '  uploads to    content library "Butler sheet thumbnails"',
            '  watermark     "DRAFT", bottom right',
            '  frame         2px, dark blue',
            '                on the blurred copy too',
            '  WILL OVERWRITE existing sheet thumbnails in 7 app(s), 6 of them published',
        ]);
    });

    // They describe the run rather than its writes, so the guard that hides
    // the warning for an empty selection does not hide them.
    test('an empty selection hides the warning but keeps the rows', () => {
        const report = withRows(contributed);
        recordSelection(report, { namedAppIds: [], selectorAppIds: [], selector: null });

        const lines = renderRunPlanLines(report);
        expect(lines.slice(-3)).toEqual([
            '  watermark     "DRAFT", bottom right',
            '  frame         2px, dark blue',
            '                on the blurred copy too',
        ]);
        expect(lines.join('\n')).not.toContain('OVERWRITE');
    });

    test('a removal plan shows them ahead of its warning too', () => {
        const report = createRunReport({ command: 'qscloud remove-sheet-icons', dryRun: true });
        recordSelection(report, { namedAppIds: ['a'], selectorAppIds: [], selector: null });
        report.plan = {
            target: { platform: 'cloud', tenantUrl: 'tenant.eu.qlikcloud.com' },
            auth: { apiKey: true },
            writes: { kind: 'clear-icons', mediaFiles: true },
            extensionRows: [{ label: 'audit', lines: ['recorded to ./audit.log'] }],
        };

        expect(renderRunPlanLines(report).slice(-2)).toEqual([
            '  audit         recorded to ./audit.log',
            '  WOULD REMOVE sheet icons and thumbnail media files from 1 app(s)',
        ]);
    });

    test('a report built without the runner, and so without the section, renders as before', () => {
        const report = qseowReport();
        delete report.plan.extensionRows;

        expect(renderRunPlanLines(report)).toEqual(renderRunPlanLines(withRows([])));
    });

    test('the block stays pure ASCII when the rows are', () => {
        expect(PURE_ASCII.test(renderRunPlanLines(withRows(contributed)).join('\n'))).toBe(true);
    });
});

describe('renderRunPlanLines - Cloud', () => {
    test('renders tenant, API key auth and the media-library destination', () => {
        const report = createRunReport({
            command: 'qscloud create-sheet-thumbnails',
            dryRun: false,
        });
        recordSelection(report, {
            namedAppIds: ['app-a'],
            selectorAppIds: [],
            selector: null,
        });
        report.plan = {
            target: { platform: 'cloud', tenantUrl: 'tenant.eu.qlikcloud.com' },
            auth: { apiKey: true, logonUserId: 'bsi@company.com', skipLogin: false },
            sheetPart: { value: '1', max: '4', label: 'sheet objects only' },
            rules: buildSheetRules({ excludeSheetStatus: ['private'] }),
            browser: {
                name: 'chrome',
                version: 'recommended',
                headless: 'true',
                pageWaitSeconds: 5,
            },
            output: { imageDir: './img', platformDir: 'cloud' },
            writes: { kind: 'thumbnails', contentLibrary: null, publishedAppCount: null },
        };

        expect(renderRunPlanLines(report)).toEqual([
            '',
            'PLAN',
            '  tenant        tenant.eu.qlikcloud.com',
            '  auth          API key',
            '  logon user    bsi@company.com',
            '  apps          1   1 named by --appid',
            '  sheet part    1 of 4 -- sheet objects only',
            '  exclude       status private',
            '  blur          none',
            '  browser       chrome (version: recommended), headless, 5s per sheet',
            '  images        ./img/cloud/<app-id>   3:2, 1230x820 for a full-width sheet part',
            '  uploads to    each app\'s media library, "thumbnails" folder',
            '  WILL OVERWRITE existing sheet thumbnails in 1 app(s)',
        ]);
    });

    test('remove-sheet-icons plans the removal warning and skips the thumbnail sections', () => {
        const report = createRunReport({ command: 'qscloud remove-sheet-icons', dryRun: true });
        recordSelection(report, { namedAppIds: ['a', 'b'], selectorAppIds: [], selector: null });
        report.plan = {
            target: { platform: 'cloud', tenantUrl: 'tenant.eu.qlikcloud.com' },
            auth: { apiKey: true },
            writes: { kind: 'clear-icons', mediaFiles: true },
        };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('WOULD REMOVE sheet icons and thumbnail media files from 2 app(s)');
        expect(text).not.toContain('sheet part');
        expect(text).not.toContain('browser');
        expect(text).not.toContain('uploads to');
    });

    test('a removal that leaves media files alone does not claim to delete them', () => {
        // The QSEoW twin clears the engine property only; the warning line
        // renders from the mediaFiles flag, not the kind, so the narrower
        // claim is also the default.
        const report = createRunReport({ command: 'qseow remove-sheet-icons', dryRun: true });
        recordSelection(report, { namedAppIds: ['a'], selectorAppIds: [], selector: null });
        report.plan = {
            target: {
                platform: 'qseow',
                host: 'sense.example.com',
                port: null,
                secure: true,
                prefix: '',
                enginePort: '4747',
                qrsPort: '4242',
                schemaVersion: '12.612.0',
            },
            auth: {
                apiUser: { directory: 'Internal', userId: 'sa_api' },
                certFile: './cert/client.pem',
            },
            writes: { kind: 'clear-icons' },
        };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('WOULD REMOVE sheet icons from 1 app(s)');
        expect(text).not.toContain('thumbnail media files');
    });

    test('a removal names how many selected apps are published', () => {
        // On QSEoW the save is what a published app refuses, so a removal
        // over published apps fails after doing the work in memory. The plan
        // is the only place that can say so first.
        const report = createRunReport({ command: 'qseow remove-sheet-icons', dryRun: false });
        recordSelection(report, {
            namedAppIds: ['a', 'b', 'c'],
            selectorAppIds: [],
            selector: null,
        });
        report.plan = { writes: { kind: 'clear-icons', publishedAppCount: 2 } };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('WILL REMOVE sheet icons from 3 app(s), 2 of them published');
    });

    test('an api user without a logon user renders one auth line, not a crash', () => {
        // qseow remove-sheet-icons works over the engine session alone: it
        // has an API identity but never logs into the web UI.
        const report = createRunReport({ command: 'qseow remove-sheet-icons', dryRun: true });
        recordSelection(report, { namedAppIds: ['a'], selectorAppIds: [], selector: null });
        report.plan = {
            auth: {
                apiUser: { directory: 'Internal', userId: 'sa_api' },
                certFile: './cert/client.pem',
            },
        };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('Internal\\sa_api via ./cert/client.pem');
        expect(text).not.toContain('logon user');
    });

    test('a QSEoW run with --skip-login says so instead of naming a logon user', () => {
        // The virtual proxy signs the browser in, so no option names the identity - and
        // rendering the absent one gave "undefined\\undefined".
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: true });
        recordSelection(report, { namedAppIds: ['a'], selectorAppIds: [], selector: null });
        report.plan = {
            auth: {
                apiUser: { directory: 'Internal', userId: 'sa_api' },
                certFile: './cert/client.pem',
                logonUser: null,
                skipLogin: true,
            },
        };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toContain('skipped (--skip-login or --login-method skip)');
        expect(text).not.toContain('logon user');
        expect(text).not.toContain('undefined');
    });

    test('a QSEoW run with --login-method session names the logon user and the method', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: true });
        recordSelection(report, { namedAppIds: ['a'], selectorAppIds: [], selector: null });
        report.plan = {
            auth: {
                apiUser: { directory: 'Internal', userId: 'sa_api' },
                certFile: './cert/client.pem',
                logonUser: { directory: 'ACME', userId: 'svc_thumbs' },
                skipLogin: false,
                loginMethod: 'session',
            },
        };

        const text = renderRunPlanLines(report).join('\n');
        expect(text).toMatch(/logon user\s+ACME\\svc_thumbs \(session\)/);
    });
});

describe('renderRunVerdictLines', () => {
    /**
     * A finished two-app create run: one app fully processed, one failed
     * before its section opened.
     *
     * @returns {object} The report.
     */
    const finishedCreateReport = () => {
        const report = qseowReport();
        report.startedAt = 1_000_000;
        report.finishedAt = 1_000_000 + 6 * 60_000 + 12_000;
        report.succeeded = false;

        const app = addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 4 });
        app.sheets.push(
            { n: 1, title: 'Overview', action: 'update', reason: null },
            { n: 2, title: 'Board pack', action: 'blur', reason: BLUR_REASON.TAG },
            { n: 3, title: 'Scratch', action: 'skip', reason: EXCLUDE_REASON.NUMBER },
            { n: 4, title: 'Revenue', action: 'update', reason: null }
        );
        app.sheetsUpdated = 3;
        app.imagesKeptFiles = 6;
        app.imagesKeptBytes = 4_300_000;

        addAppToReport(report, { id: 'app-2' }).failed = true;

        return report;
    };

    test('renders the create verdict with counts, destination, images and elapsed time', () => {
        expect(renderRunVerdictLines(finishedCreateReport())).toEqual([
            '',
            'RESULT  FAILED',
            '  apps          1 ok, 1 failed',
            '  sheets        4 seen, 3 captured (1 blurred), 1 excluded',
            '  thumbnails    3 sheet(s) given new thumbnails in content library "Butler sheet thumbnails"',
            '  images kept   ./img/qseow   6 file(s), 4.1 MB',
            '  elapsed       6m 12s',
            RUN_FRAME,
        ]);
    });

    test('a run graded partial says PARTIAL, not FAILED (issue #1268)', () => {
        // The run that exits 2: one app processed, one failed.
        const report = finishedCreateReport();
        report.partial = true;

        const lines = renderRunVerdictLines(report);
        expect(lines[1]).toBe('RESULT  PARTIAL');
        expect(lines).toContain('  apps          1 ok, 1 failed');
    });

    test('a clean run says ok', () => {
        const report = finishedCreateReport();
        report.succeeded = true;
        report.apps.pop();

        const lines = renderRunVerdictLines(report);
        expect(lines[1]).toBe('RESULT  ok');
        expect(lines).toContain('  apps          1 ok, 0 failed');
    });

    test('an empty selection is a failure that says nothing was done', () => {
        const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: false });
        recordSelection(report, { namedAppIds: [], selectorAppIds: [], selector: null });
        report.succeeded = false;

        expect(renderRunVerdictLines(report)).toEqual([
            '',
            'RESULT  FAILED',
            '  apps          0 selected - nothing was done',
            RUN_FRAME,
        ]);
    });

    test('a removal run reports cleared icons, no-icon sheets and deleted media files', () => {
        const report = createRunReport({ command: 'qscloud remove-sheet-icons', dryRun: false });
        recordSelection(report, { namedAppIds: ['app-1'], selectorAppIds: [], selector: null });
        report.plan = { writes: { kind: 'clear-icons' } };
        report.succeeded = true;

        const app = addAppToReport(report, { id: 'app-1', sheetCount: 3 });
        app.sheets.push(
            { n: 1, title: 'Main', action: 'clear', reason: null },
            { n: 2, title: 'Notes', action: 'clear', reason: CLEAR_REASON.NO_ICON },
            { n: 3, title: 'KPI', action: 'clear', reason: null }
        );
        app.mediaFilesDeleted = 4;

        const text = renderRunVerdictLines(report).join('\n');
        expect(text).toContain('RESULT  ok');
        expect(text).toContain('3 seen, 2 icon(s) cleared, 1 had no icon');
        expect(text).toContain('4 thumbnail file(s) deleted from app media libraries');
    });

    test('a removal run keeps its vocabulary even with no plan on the report', () => {
        // The mode comes from report.command, never from the optional plan
        // sections - the next removal caller may legally supply no plan.
        const report = createRunReport({ command: 'qscloud remove-sheet-icons', dryRun: false });
        recordSelection(report, { namedAppIds: ['app-1'], selectorAppIds: [], selector: null });
        report.succeeded = true;

        const app = addAppToReport(report, { id: 'app-1', sheetCount: 1 });
        app.sheets.push({ n: 1, title: 'Main', action: 'clear', reason: null });

        const text = renderRunVerdictLines(report).join('\n');
        expect(text).toContain('1 icon(s) cleared');
        expect(text).not.toContain('captured');
    });

    test('sums recorded per-app fields and omits lines nothing recorded', () => {
        const report = qseowReport();
        report.succeeded = true;
        // Two apps that never reached the update step: no thumbnails line,
        // no images line, rather than a fabricated zero.
        addAppToReport(report, { id: 'a' });
        addAppToReport(report, { id: 'b' });

        const text = renderRunVerdictLines(report).join('\n');
        expect(text).not.toContain('thumbnails');
        expect(text).not.toContain('images kept');
    });
});

describe('several tags or collections (issue #1093)', () => {
    /**
     * A finished run over the apps that these values selected.
     *
     * @param {object} args - Arguments.
     * @param {Array<[string, string[]]>} args.matches - Each value and the apps it selected.
     * @param {string[]} [args.named] - The apps named by `--appid`.
     * @param {string} [args.command] - The command.
     *
     * @returns {object} The report.
     */
    const reportFor = ({ matches, named = [], command }) => {
        const report = qseowReport({ succeeded: true, ...(command ? { command } : {}) });
        recordSelection(report, {
            namedAppIds: named,
            selectorAppIds: matches.flatMap(([, appIds]) => appIds),
            selector: buildAppSelector(
                'qliksensetag',
                matches.map(([value, appIds]) => ({ value, appIds }))
            ),
        });

        return report;
    };

    test('one value reads as it always has', () => {
        expect(selectionParts(reportFor({ matches: [['Sales', ['a', 'b']]] }).selection)).toEqual([
            '0 named by --appid',
            '2 matched by --qliksensetag "Sales"',
        ]);
    });

    test('several values are counted together and one by one', () => {
        const { selection } = reportFor({
            matches: [
                ['Sales', ['a', 'b']],
                ['Finance', ['b', 'c']],
                ['Old', []],
            ],
        });

        expect(selectionParts(selection)).toEqual([
            '0 named by --appid',
            '3 matched by --qliksensetag "Sales" (2), "Finance" (2), "Old" (0)',
        ]);
    });

    test.each([
        ['making thumbnails', 'qseow create-sheet-thumbnails'],
        ['removing icons', 'qseow remove-sheet-icons'],
    ])('values that matched no app get one row when %s', (_what, command) => {
        const report = reportFor({
            matches: [
                ['Old', []],
                ['Sales', ['a']],
                ['Older', []],
            ],
            command,
        });
        const row = '  NO MATCH      --qliksensetag "Old", "Older" matched no app';

        expect(renderUnmatchedRows(report)).toEqual([row]);
        expect(renderRunVerdictLines(report)).toContain(row);
    });

    test('a single value that matched nothing gets the row next to --appid', () => {
        expect(renderUnmatchedRows(reportFor({ matches: [['Old', []]], named: ['a'] }))).toEqual([
            '  NO MATCH      --qliksensetag "Old" matched no app',
        ]);
    });

    test('a run without any app gives no row, it has an error of its own', () => {
        expect(renderUnmatchedRows(reportFor({ matches: [['Old', []]] }))).toEqual([]);
    });
});

describe('sheet numbers and titles that match nothing (issue #1280)', () => {
    const SALSE = { option: 'blur-sheet-title', value: 'Salse' };
    const MARGINS = { option: 'blur-sheet-title', value: 'Margins' };
    const NINE = { option: 'exclude-sheet-number', value: '9' };
    const TEN = { option: 'exclude-sheet-number', value: '10' };

    /**
     * A finished run over one app per list of unmatched values.
     *
     * @param {Array<object[]|undefined>} lists - The unmatched values of each app, or undefined
     *     for an app that could not be opened.
     *
     * @returns {object} The report.
     */
    const reportWith = (...lists) => {
        const report = qseowReport({ succeeded: true });
        lists.forEach((unmatchedSheetSelectors, index) => {
            const app = addAppToReport(report, { id: `app-${index}`, sheetCount: 1 });
            app.sheets.push({ n: 1, title: 'Overview', action: 'update', reason: null });
            Object.assign(app, unmatchedSheetSelectors ? { unmatchedSheetSelectors } : {});
        });

        return report;
    };

    test('one row per option, right under the sheet counts', () => {
        const lines = renderRunVerdictLines(
            reportWith([MARGINS, SALSE, NINE, TEN], [MARGINS, SALSE, NINE, TEN])
        );
        const sheets = lines.indexOf('  sheets        2 seen, 2 captured, 0 excluded');

        expect(sheets).toBeGreaterThan(0);
        expect(lines.slice(sheets + 1, sheets + 3)).toEqual([
            '  NO MATCH      --blur-sheet-title "Margins", "Salse" matched no sheet in any of the 2 apps checked',
            '  NO MATCH      --exclude-sheet-number 9, 10 matched no sheet in any of the 2 apps checked',
        ]);
    });

    test('a value that one of the apps has gives no row', () => {
        expect(renderUnmatchedRows(reportWith([MARGINS], []))).toEqual([]);
    });

    test('counts only the apps whose sheets were listed', () => {
        expect(renderUnmatchedRows(reportWith([SALSE], undefined))).toEqual([
            '  NO MATCH      --blur-sheet-title "Salse" matched no sheet in the 1 app checked',
        ]);
    });

    test('a run where nothing was listed says nothing', () => {
        expect(renderRunVerdictLines(reportWith(undefined)).join('\n')).not.toContain('NO MATCH');
    });

    test('the line for one app names every option', () => {
        expect(appUnmatchedLine([MARGINS, SALSE, NINE])).toBe(
            '  no sheet matches --blur-sheet-title "Margins", "Salse" or --exclude-sheet-number 9'
        );
    });
});

describe('apps that use section access (issue #1105)', () => {
    /**
     * A finished run over these apps, each with one new thumbnail unless it says otherwise.
     *
     * @param {object[]} apps - `name`, `sectionAccess`, and `updated` or `action` to override.
     * @param {object} [overrides] - Report fields to override.
     *
     * @returns {object} The report.
     */
    const reportWith = (apps, overrides = {}) => {
        const report = qseowReport({ succeeded: true, ...overrides });
        apps.forEach(({ name, sectionAccess, updated = 1, action = 'update' }, index) => {
            const app = addAppToReport(report, {
                id: `app-${index}`,
                name,
                sheetCount: 1,
                sectionAccess,
            });
            app.sheets.push({ n: 1, title: 'Overview', action, reason: null });
            app.sheetsUpdated = report.dryRun ? null : updated;
        });

        return report;
    };

    const SALES = { name: 'Sales', sectionAccess: true };
    const HR = { name: 'HR', sectionAccess: true };
    const PLAIN = { name: 'Plain', sectionAccess: false };
    const UNKNOWN = { name: 'Old', sectionAccess: null };

    test('one sentence names the apps, whose data they show, and who sees it', () => {
        expect(sectionAccessLines(reportWith([SALES, PLAIN, HR]))).toEqual([
            '2 app(s) with section access got thumbnails made with the data access of COMPANY\\bsi_svc, seen by everybody who opens the app: "Sales", "HR"',
        ]);
    });

    test('not known gets a sentence of its own, and is never counted as a yes or a no', () => {
        const lines = sectionAccessLines(reportWith([UNKNOWN, SALES, PLAIN]));

        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(/^1 app\(s\) with section access .*: "Sales"$/);
        expect(lines[1]).toBe('1 app(s) may use section access, but Qlik Sense did not say: "Old"');
    });

    test('nothing when no app uses it, or when nobody asked', () => {
        expect(sectionAccessLines(reportWith([PLAIN, { name: 'Icons removed' }]))).toEqual([]);
        expect(sectionAccessLines(reportWith([]))).toEqual([]);
    });

    test.each([0, null])('an app without new thumbnails is left out (updated: %s)', (updated) => {
        const apps = [
            { ...SALES, updated },
            { ...UNKNOWN, updated },
        ];

        expect(sectionAccessLines(reportWith(apps))).toEqual([]);
    });

    test('a dry run goes by what it would do, sheets to blur included', () => {
        const apps = [
            { ...SALES, action: 'blur' },
            HR,
            { name: 'All excluded', sectionAccess: true, action: 'skip' },
        ];

        expect(sectionAccessLines(reportWith(apps, { dryRun: true }))).toEqual([
            '2 app(s) with section access would get thumbnails made with the data access of COMPANY\\bsi_svc, seen by everybody who opens the app: "Sales", "HR"',
        ]);
    });

    test('names five apps and counts the rest, an app without a name by its id', () => {
        const names = [undefined, 'B', 'C', 'D', 'E', 'F', 'G'];
        const apps = names.map((name) => ({ name, sectionAccess: true }));

        expect(sectionAccessLines(reportWith(apps))[0]).toMatch(
            /^7 app\(s\) .*: "app-0", "B", "C", "D", "E" and 2 more$/
        );
        expect(sectionAccessLines(reportWith(apps.slice(0, 5)))[0]).toMatch(/"D", "E"$/);
    });

    test.each([
        ['Qlik Cloud', { logonUserId: 'joe@acme.com' }, 'joe@acme.com'],
        [
            'Qlik Cloud with --skip-login',
            { logonUserId: 'joe@acme.com', skipLogin: true },
            'the account that the browser is signed in as',
        ],
        [
            'client-managed with --skip-login',
            { logonUser: null },
            'the account that the browser is signed in as',
        ],
        ['a plan that does not say', undefined, 'the account that the browser is signed in as'],
    ])('names the user in the browser: %s', (_where, auth, user) => {
        const report = reportWith([SALES]);
        report.plan.auth = auth;

        expect(sectionAccessLines(report)[0]).toContain(` the data access of ${user}, seen by `);
    });

    test('the verdict has it as a note, under the counts', () => {
        const lines = renderRunVerdictLines(reportWith([SALES, UNKNOWN]));
        const thumbnails = lines.findIndex((line) => line.startsWith('  thumbnails    '));

        expect(thumbnails).toBeGreaterThan(0);
        expect(lines.slice(thumbnails + 1).filter((line) => line.startsWith('  note'))).toEqual(
            sectionAccessLines(reportWith([SALES, UNKNOWN])).map(
                (line) => `  note          ${line}`
            )
        );
        expect(PURE_ASCII.test(lines.join('\n'))).toBe(true);
    });

    test("the app's own line says it when it is so, or when it is not known", () => {
        const line = (sectionAccess) =>
            appProgressLine({ name: 'Sales', sheetCount: 11, published: true, sectionAccess });

        expect(line(true)).toBe('  "Sales" -- 11 sheet(s), published, uses section access');
        expect(line(null)).toBe('  "Sales" -- 11 sheet(s), published, section access not known');
        expect(line(false)).toBe('  "Sales" -- 11 sheet(s), published');
        expect(line(undefined)).toBe('  "Sales" -- 11 sheet(s), published');
    });
});

describe('the ASCII frame property (issue #1073)', () => {
    test('header, plan and verdict are pure ASCII when the content is', () => {
        const report = finishedAsciiReport();

        const everything = [
            ...renderRunHeaderLines('9.9.9', 'QSEoW sheet thumbnails'),
            ...renderRunPlanLines(report),
            ...renderRunVerdictLines(report),
        ].join('\n');

        expect(PURE_ASCII.test(everything)).toBe(true);
    });

    test('non-ASCII app and sheet names pass through untouched', () => {
        // User data is exempt from the ASCII rule and must never be
        // "purified" - the operator has to recognise their own app names.
        const line = sheetProgressLine({
            n: 3,
            total: 9,
            label: 'captured',
            title: 'Försäljning Södertälje',
        });
        expect(line).toContain('Försäljning Södertälje');

        const appLine = appProgressLine({
            name: 'Ekonomiöversikt',
            sheetCount: 9,
            published: true,
        });
        expect(appLine).toContain('Ekonomiöversikt');
    });

    /**
     * A finished report whose user data is all-ASCII, so any non-ASCII byte
     * in the output would have to come from the frame itself.
     *
     * @returns {object} The report.
     */
    function finishedAsciiReport() {
        const report = qseowReport();
        report.succeeded = true;
        report.finishedAt = report.startedAt + 45_000;
        const app = addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 1 });
        app.sheets.push({ n: 1, title: 'Overview', action: 'update', reason: null });
        app.sheetsUpdated = 1;
        app.imagesKeptFiles = 2;
        app.imagesKeptBytes = 1024;

        return report;
    }
});

describe('progress lines', () => {
    test('a missing title or name never prints the literal undefined', () => {
        expect(sheetProgressLine({ n: 2, total: 5, label: 'no icon', title: undefined })).toBe(
            "  sheet  2/5  no icon   ''"
        );
        expect(appProgressLine({ name: undefined, sheetCount: 3 })).toBe('  "" -- 3 sheet(s)');
    });

    test('sheet lines are countable and name the responsible option', () => {
        expect(
            sheetProgressLine({
                n: 2,
                total: 11,
                label: 'excluded',
                title: 'Scratch pad',
                reason: EXCLUDE_REASON.NUMBER,
            })
        ).toBe("  sheet  2/11  excluded  'Scratch pad'  (--exclude-sheet-number)");

        expect(sheetProgressLine({ n: 1, total: 11, label: 'captured', title: 'Overview' })).toBe(
            "  sheet  1/11  captured  'Overview'"
        );
    });

    test('app lines carry name, sheet count and publish state', () => {
        expect(appProgressLine({ name: 'Sales', sheetCount: 11, published: true })).toBe(
            '  "Sales" -- 11 sheet(s), published'
        );
        expect(appProgressLine({ name: 'Sales', sheetCount: 0 })).toBe('  "Sales" -- 0 sheet(s)');
    });
});

describe('formatters', () => {
    test('formatElapsed picks the right unit pair', () => {
        expect(formatElapsed(45_000)).toBe('45s');
        expect(formatElapsed(6 * 60_000 + 12_000)).toBe('6m 12s');
        expect(formatElapsed(3_600_000 + 2 * 60_000)).toBe('1h 2m');
    });

    test('formatBytes picks the right unit', () => {
        expect(formatBytes(512)).toBe('512 B');
        expect(formatBytes(2048)).toBe('2.0 KB');
        expect(formatBytes(4_300_000)).toBe('4.1 MB');
    });

    test('isOptionEnabled accepts boolean true and the string Commander delivers', () => {
        expect(isOptionEnabled(true)).toBe(true);
        expect(isOptionEnabled('true')).toBe(true);
        expect(isOptionEnabled(false)).toBe(false);
        expect(isOptionEnabled('false')).toBe(false);
    });
});

describe('the verdict of an interrupted run (issue #1107)', () => {
    /**
     * A report stopped mid-run: one app done, one abandoned in flight, two
     * never started.
     *
     * @returns {object} The report.
     */
    const interruptedReport = () => {
        const report = qseowReport();

        report.apps = [];
        addAppToReport(report, { id: 'app-1', name: 'Done', sheetCount: 2 }).sheetsUpdated = 2;
        addAppToReport(report, { id: 'app-2', name: 'Abandoned', sheetCount: 3 }).interrupted =
            true;

        report.interrupted = { signal: 'SIGINT' };
        report.appsNotStarted = 2;
        report.succeeded = false;
        report.finishedAt = report.startedAt + 4000;

        return report;
    };

    test('an abandoned app counts as neither ok nor failed', () => {
        const facts = verdictFacts(interruptedReport());

        expect(facts).toMatchObject({
            okApps: 1,
            failedApps: 0,
            interruptedApps: 1,
            notStartedApps: 2,
            interrupted: true,
        });
    });

    test('says INTERRUPTED, not FAILED', () => {
        const lines = renderRunVerdictLines(interruptedReport()).join('\n');

        // The two call for different responses: a failed run is something to
        // investigate, an interrupted one is something to re-run.
        expect(lines).toContain('RESULT  INTERRUPTED');
        expect(lines).not.toContain('FAILED');
    });

    test('states what is left to re-run', () => {
        const lines = renderRunVerdictLines(interruptedReport()).join('\n');

        expect(lines).toContain('1 ok, 1 interrupted, 2 not started');
    });

    test('stays pure ASCII, like every other renderer output', () => {
        const lines = renderRunVerdictLines(interruptedReport()).join('\n');

        expect(lines).toMatch(PURE_ASCII);
    });

    test('an ordinary run keeps its 0 failed, which operators grep for', () => {
        expect(
            appCountSummary({ okApps: 3, failedApps: 0, interruptedApps: 0, notStartedApps: 0 })
        ).toBe('3 ok, 0 failed');
    });

    test('a partly-done app is counted on its own, and only when there is one (issue #1096)', () => {
        expect(
            appCountSummary({
                okApps: 3,
                partialApps: 1,
                failedApps: 0,
                interruptedApps: 0,
                notStartedApps: 0,
            })
        ).toBe('3 ok, 1 partial, 0 failed');
    });

    test('a run of one partly-done app reads PARTIAL with its count, never ok (issue #1096)', () => {
        const report = qseowReport();
        report.apps = [
            {
                id: 'app-1',
                name: 'Sales',
                sheetCount: 2,
                sheets: [],
                failed: false,
                partial: true,
                interrupted: false,
                sheetsUpdated: 1,
            },
        ];
        report.succeeded = false;
        report.partial = true;

        const facts = verdictFacts(report);
        const lines = renderRunVerdictLines(report).join('\n');

        expect(facts).toMatchObject({ okApps: 0, partialApps: 1, failedApps: 0 });
        expect(lines).toContain('RESULT  PARTIAL');
        expect(lines).toMatch(/apps +0 ok, 1 partial, 0 failed/);
    });

    test('a failed app is still reported alongside an interrupt', () => {
        expect(
            appCountSummary({
                okApps: 1,
                failedApps: 2,
                interruptedApps: 1,
                notStartedApps: 5,
                interrupted: true,
            })
        ).toBe('1 ok, 2 failed, 1 interrupted, 5 not started');
    });

    test('an uninterrupted report is unchanged', () => {
        const report = qseowReport();
        report.succeeded = true;

        const facts = verdictFacts(report);

        expect(facts.interrupted).toBe(false);
        expect(facts.interruptedApps).toBe(0);
        expect(facts.notStartedApps).toBe(0);
        expect(renderRunVerdictLines(report).join('\n')).toContain('RESULT  ok');
    });
});

describe('--change-app-owner in the plan and the verdict (issue #1209)', () => {
    /**
     * A finished create run that changed app owners.
     *
     * @param {object[]} owners - The report's `appOwners` entries.
     *
     * @returns {object} The report.
     */
    const ownerReport = (owners) => {
        const report = qseowReport();
        report.plan.appOwner = { target: 'ACME\\joe', waitSeconds: 3 };
        report.startedAt = 1_000_000;
        report.finishedAt = 1_000_000 + 65_000;
        report.succeeded = true;
        addAppToReport(report, { id: 'app-1', name: 'Sales', sheetCount: 1 });
        report.appOwners = owners;

        return report;
    };

    const RESTORED = {
        appId: 'app-1',
        appName: 'Sales',
        from: 'ACME\\anna',
        to: 'ACME\\joe',
        state: 'restored',
    };

    test('the plan names the temporary owner and the wait', () => {
        expect(renderRunPlanLines(ownerReport([]))).toContain(
            '  app owner     temporarily ACME\\joe for each app, restored after (3s wait)'
        );
    });

    test('a dry run says would, and names the browser login user when it cannot be known yet', () => {
        const report = ownerReport([]);
        report.dryRun = true;
        report.plan.appOwner.target = null;

        expect(renderRunPlanLines(report)).toContain(
            '  app owner     would be temporarily the browser login user (known once a real run signs in) for each app, restored after (3s wait)'
        );
    });

    test('no owner line without the option', () => {
        expect(renderRunPlanLines(qseowReport()).some((line) => line.includes('app owner'))).toBe(
            false
        );
    });

    test('the verdict counts what was done with the owners', () => {
        const lines = renderRunVerdictLines(
            ownerReport([
                RESTORED,
                { ...RESTORED, appId: 'app-2', state: 'unchanged' },
                { ...RESTORED, appId: 'app-3', state: 'kept' },
            ])
        );

        expect(lines).toContain('  app owner     1 changed and restored, 1 already owned, 1 kept');
        expect(lines.some((line) => line.includes('NOT RESTORED'))).toBe(false);
    });

    test.each(['restore-failed', 'changed', 'changing'])(
        'names an app left in state %s as possibly still owned by the temporary owner',
        (state) => {
            // `changed` and `changing` are what a verdict rendered by a second signal or the
            // watchdog finds for the app that was in flight.
            const lines = renderRunVerdictLines(ownerReport([{ ...RESTORED, state }]));

            expect(lines).toContain('  app owner     0 changed and restored, 1 NOT RESTORED');
            expect(lines).toContain(
                '  NOT RESTORED  app app-1 "Sales" may still be owned by ACME\\joe - its owner was ACME\\anna'
            );
        }
    );

    test('a stopped run says why the remaining apps were not started', () => {
        const report = ownerReport([{ ...RESTORED, state: 'restore-failed' }]);
        report.succeeded = false;
        report.stopped = { appId: 'app-1' };
        report.appsNotStarted = 4;

        const lines = renderRunVerdictLines(report);

        expect(lines).toContain('RESULT  FAILED');
        expect(lines).toContain('  apps          1 ok, 0 failed, 4 not started');
        expect(lines).toContain(
            '  stopped       an app owner could not be restored, so no further app was started'
        );
        expect(verdictFacts(report).stopped).toBe(true);
    });

    test('stays pure ASCII', () => {
        const report = ownerReport([{ ...RESTORED, state: 'restore-failed' }]);
        report.stopped = { appId: 'app-1' };

        expect(
            [...renderRunPlanLines(report), ...renderRunVerdictLines(report)].join('\n')
        ).toMatch(PURE_ASCII);
    });

    const JOES_SHEET = { id: 'o-1', name: "Joe's notes", objectType: 'sheet' };
    const JOES_BOOKMARK = { id: 'o-2', name: 'Mine', objectType: 'bookmark' };

    test('on a platform whose owner change moves objects, the plan says they are given back', () => {
        const report = ownerReport([]);
        report.plan.appOwner.givesObjectsBack = true;

        const lines = renderRunPlanLines(report);
        const at = lines.indexOf(
            '  app owner     temporarily ACME\\joe for each app, restored after (3s wait)'
        );

        expect(lines[at + 1]).toBe(
            "                ACME\\joe's own objects in an app are given back after"
        );
    });

    test('the verdict counts the objects given back', () => {
        const lines = renderRunVerdictLines(
            ownerReport([
                { ...RESTORED, ownObjects: [JOES_SHEET, JOES_BOOKMARK], givenBack: 2 },
                { ...RESTORED, appId: 'app-2', state: 'kept' },
            ])
        );

        expect(lines).toContain(
            '  app owner     1 changed and restored, 2 object(s) given back to ACME\\joe, 1 kept'
        );
        expect(lines.some((line) => line.includes('NOT RETURNED'))).toBe(false);
    });

    test.each(['give-back-failed', 'giving-back'])(
        'names the objects of an app left in state %s as possibly not returned',
        (state) => {
            // `giving-back` is what a verdict rendered by a second signal finds mid-give-back.
            const report = ownerReport([
                {
                    ...RESTORED,
                    state,
                    ownObjects: [JOES_SHEET, JOES_BOOKMARK],
                    notGivenBack: [JOES_SHEET],
                },
            ]);

            const lines = renderRunVerdictLines(report);

            // The app itself is back with its owner.
            expect(lines).toContain(
                '  app owner     1 changed and restored, 1 object(s) NOT RETURNED'
            );
            expect(lines).toContain(
                `  NOT RETURNED  app app-1 "Sales": 1 object(s) ACME\\joe owned before the run may now be owned by the app's owner - sheet "Joe's notes"`
            );
        }
    );

    test('an app not restored says its temporary owner has objects in it to give back too', () => {
        const lines = renderRunVerdictLines(
            ownerReport([{ ...RESTORED, state: 'changed', ownObjects: [JOES_SHEET] }])
        );

        expect(lines).toContain(
            `  NOT RESTORED  app app-1 "Sales" may still be owned by ACME\\joe - its owner was ACME\\anna. Giving it back also hands ACME\\joe's own 1 object(s) in it to ACME\\anna; give those back afterwards (listed in the log)`
        );
    });

    test('a run stopped by a failed give-back says so', () => {
        const report = ownerReport([
            { ...RESTORED, state: 'give-back-failed', notGivenBack: [JOES_SHEET] },
        ]);
        report.succeeded = false;
        report.stopped = {
            appId: 'app-1',
            reason: 'objects in an app could not be given back to their owner, so no further app was started',
        };

        expect(renderRunVerdictLines(report)).toContain(
            '  stopped       objects in an app could not be given back to their owner, so no further app was started'
        );
    });
});

describe('describeObjects (issue #1209)', () => {
    const OBJECTS = [
        { id: 'o-1', name: "Joe's notes", objectType: 'sheet' },
        { id: 'o-2', name: '', objectType: 'app_appscript' },
        { id: 'o-3', name: 'Q3', objectType: 'bookmark' },
    ];

    test('names each object by type and name, and an unnamed one by type alone', () => {
        expect(describeObjects(OBJECTS)).toBe(`sheet "Joe's notes", app_appscript, bookmark "Q3"`);
    });

    test('adds the ids the QMC can search for', () => {
        expect(describeObjects(OBJECTS, { ids: true })).toBe(
            `sheet "Joe's notes" (o-1), app_appscript (o-2), bookmark "Q3" (o-3)`
        );
    });

    test('counts what it does not name', () => {
        expect(describeObjects(OBJECTS, { max: 1 })).toBe(`sheet "Joe's notes" and 2 more`);
    });
});

describe('dryRunOwnerLine (issue #1209)', () => {
    test.each([
        [
            { state: 'planned', from: 'ACME\\anna', to: 'ACME\\joe' },
            'Owner: ACME\\anna would be changed to ACME\\joe while the app is processed, then restored',
        ],
        [
            { state: 'planned', from: 'ACME\\anna', to: null },
            'Owner: ACME\\anna would be changed to the browser login user while the app is processed, then restored',
        ],
        [
            { state: 'unchanged', from: 'ACME\\joe', to: 'ACME\\joe' },
            'Owner: already ACME\\joe, so it would be left as it is',
        ],
        [
            { state: 'kept', from: 'Anna', to: null, reason: 'the app is in a personal space' },
            'Owner: Anna would be kept - the app is in a personal space',
        ],
    ])('%o reads %s', (owner, line) => {
        expect(dryRunOwnerLine(owner)).toBe(line);
    });

    test('says nothing for an app with no owner entry', () => {
        expect(dryRunOwnerLine({})).toBeNull();
    });

    test('names the objects the change back would move, and that they would be given back', () => {
        expect(
            dryRunOwnerLine({
                state: 'planned',
                from: 'ACME\\anna',
                to: 'ACME\\joe',
                ownObjects: [{ id: 'o-1', name: "Joe's notes", objectType: 'sheet' }],
            })
        ).toBe(
            `Owner: ACME\\anna would be changed to ACME\\joe while the app is processed, then restored. ACME\\joe already owns 1 object(s) in the app, which the change back would move to ACME\\anna; they would be given back to ACME\\joe after: sheet "Joe's notes"`
        );
    });
});
