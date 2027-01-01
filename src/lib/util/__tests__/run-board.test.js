import { describe, test, expect } from '@jest/globals';
import { getBorderCharacters } from 'table';
import { createPalette } from '../colour.js';
import { UNICODE_SYMBOLS, ASCII_SYMBOLS } from '../../interactive/symbols.js';
import {
    renderBoardHeader,
    renderBoardPlan,
    renderBoardAppRow,
    renderBoardVerdict,
    stripForApp,
} from '../run-board.js';
import { PLAN_ROW_LABEL_MAX } from '../../extensions/apply.js';

/**
 * Tests for the contact-sheet renderer (issue #1074).
 *
 * Everything is injected - palette, symbols, borders, report - so the same
 * assertions run identically on every CI runner regardless of what its
 * console claims to support.
 */

const uniCtx = (colour = false) => ({
    palette: createPalette(colour),
    symbols: UNICODE_SYMBOLS,
    border: getBorderCharacters('norc'),
});

const asciiCtx = (colour = false) => ({
    palette: createPalette(colour),
    symbols: ASCII_SYMBOLS,
    border: getBorderCharacters('ramac'),
});

// Built from a char code rather than written as a literal, so the escape
// character does not appear in the source (no-control-regex) - same pattern
// as theme.test.js.
const ESC = String.fromCharCode(27);
const stripAnsi = (text) => text.replaceAll(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '');

const ANSI = new RegExp(`${ESC}\\[`);

/**
 * A realistic thumbnail-run report: three apps, one with a blur match, one
 * with none, one failed halfway.
 *
 * @returns {object} The report.
 */
const makeReport = () => ({
    command: 'qseow create-sheet-thumbnails',
    dryRun: false,
    selection: {
        named: 1,
        fromSelector: 3,
        selector: {
            option: 'qliksensetag',
            value: 'updateSheetThumbnails',
            values: [{ value: 'updateSheetThumbnails', apps: 3 }],
        },
        total: 3,
    },
    plan: {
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
            apiUser: { directory: 'INTERNAL', userId: 'sa_api' },
            certFile: './cert/client.pem',
            logonUser: { directory: 'COMPANY', userId: 'svc_bsi' },
        },
        sheetPart: { value: '2', max: '4', label: 'objects + sheet title' },
        rules: {
            exclude: [
                { option: 'exclude-sheet-tag', values: ['no-thumbnail'], matchedSheetCount: 1 },
            ],
            blur: [{ option: 'blur-sheet-tag', values: ['confidential'], matchedSheetCount: 2 }],
        },
        browser: { name: 'chrome', version: 'recommended', headless: true, pageWaitSeconds: 5 },
        output: { imageDir: './img', platformDir: 'qseow' },
        writes: {
            kind: 'thumbnails',
            contentLibrary: 'Butler sheet thumbnails',
            publishedAppCount: 2,
        },
    },
    apps: [
        {
            id: 'app-1',
            name: 'Sales Discovery',
            sheetCount: 4,
            sheets: [
                { n: 1, title: 'Overview', action: 'update', reason: null },
                { n: 2, title: 'Secrets', action: 'blur', reason: 'blur-sheet-tag' },
                { n: 3, title: 'Old', action: 'skip', reason: 'exclude-sheet-tag' },
                { n: 4, title: 'Trends', action: 'update', reason: null },
            ],
            mediaFilesToDelete: null,
            failed: false,
            sheetsUpdated: 3,
            imagesKeptFiles: 3,
            imagesKeptBytes: 200000,
            durationMs: 52000,
        },
        {
            id: 'app-2',
            name: 'Operations Monitor',
            sheetCount: 2,
            sheets: [
                { n: 1, title: 'Board', action: 'update', reason: null },
                { n: 2, title: 'Detail', action: 'update', reason: null },
            ],
            mediaFilesToDelete: null,
            failed: false,
            sheetsUpdated: 2,
            imagesKeptFiles: 2,
            imagesKeptBytes: 150000,
            durationMs: 41000,
        },
        {
            id: 'app-3',
            name: 'Broken App',
            sheetCount: 3,
            sheets: [{ n: 1, title: 'Only', action: 'update', reason: null }],
            mediaFilesToDelete: null,
            failed: true,
            durationMs: 12000,
        },
    ],
    startedAt: 0,
    finishedAt: 372000,
    succeeded: false,
});

const renderWholeBoard = (report, ctx) =>
    renderBoardHeader({ version: '9.9.9-test', jobLabel: 'QSEoW sheet thumbnails' }, ctx) +
    renderBoardPlan(report, ctx) +
    report.apps
        .map((app, i) =>
            renderBoardAppRow(app, { n: i + 1, total: report.apps.length, removal: false }, ctx)
        )
        .join('') +
    renderBoardVerdict(report, ctx);

describe('the sheet strip', () => {
    test('every strip glyph is exactly one column in both symbol sets', () => {
        for (const symbols of [UNICODE_SYMBOLS, ASCII_SYMBOLS]) {
            for (const name of ['stripCaptured', 'stripBlurred', 'stripExcluded', 'stripFailed']) {
                expect(`${name}: ${[...symbols[name]].length}`).toBe(`${name}: 1`);
            }
        }
    });

    test('the strip has the same display width in both symbol sets, per app', () => {
        // The property that breaks columns when it regresses (issue #1074).
        for (const app of makeReport().apps) {
            const uni = stripForApp(app, UNICODE_SYMBOLS);
            const ascii = stripForApp(app, ASCII_SYMBOLS);

            expect([...uni.map((cell) => cell.glyph).join('')]).toHaveLength(
                [...ascii.map((cell) => cell.glyph).join('')].length
            );
        }
    });

    test('a zero-match blur tag produces a strip with no blur glyph - per app, not only in totals', () => {
        const report = makeReport();

        for (const [i, app] of report.apps.entries()) {
            const hasBlurDecision = app.sheets.some((sheet) => sheet.action === 'blur');
            for (const ctx of [uniCtx(), asciiCtx()]) {
                const row = renderBoardAppRow(
                    app,
                    { n: i + 1, total: report.apps.length, removal: false },
                    ctx
                );

                expect(`app ${app.id}: ${row.includes(ctx.symbols.stripBlurred)}`).toBe(
                    `app ${app.id}: ${hasBlurDecision}`
                );
            }
        }
    });

    test('a failed app pads the unrecorded tail of its strip with the failed glyph', () => {
        const failed = makeReport().apps[2];
        const cells = stripForApp(failed, UNICODE_SYMBOLS);

        expect(cells).toHaveLength(3);
        expect(cells.map((cell) => cell.kind)).toEqual(['captured', 'failed', 'failed']);
    });

    test('glyphs sit at the recorded sheet position, not the array position', () => {
        // The sheet loop survives a mid-app failure and keeps recording the
        // later sheets - sheet 2 failing must not shift sheets 3..n left and
        // mark the wrong sheet as failed.
        const app = {
            id: 'app-x',
            name: 'Mid Failure',
            sheetCount: 5,
            sheets: [
                { n: 1, title: 'One', action: 'update', reason: null },
                { n: 3, title: 'Three', action: 'blur', reason: null },
                { n: 4, title: 'Four', action: 'update', reason: null },
                { n: 5, title: 'Five', action: 'update', reason: null },
            ],
            failed: true,
        };

        expect(stripForApp(app, UNICODE_SYMBOLS).map((cell) => cell.kind)).toEqual([
            'captured',
            'failed',
            'blurred',
            'captured',
            'captured',
        ]);
    });

    test('a decomposed (NFD) Korean name measures like its NFC form', () => {
        // Hangul Jamo medial vowels and trailing consonants are zero-width:
        // they combine with the wide leading consonant. If they counted as
        // one column each, an NFD name would under-pad and shift its row's
        // strip band relative to the visually identical NFC name.
        const base = {
            id: 'k',
            sheetCount: 1,
            sheets: [{ n: 1, title: 'x', action: 'update', reason: null }],
            failed: false,
        };
        const nfc = { ...base, name: '한글'.normalize('NFC') };
        const nfd = { ...base, name: '한글'.normalize('NFD') };

        const ctx = uniCtx();
        const padRun = (app) =>
            renderBoardAppRow(app, { n: 1, total: 1, removal: false }, ctx).match(/ +(?=█)/)[0]
                .length;

        expect(padRun(nfd)).toBe(padRun(nfc));
    });

    test('a row with a non-positive or missing sheet number cannot corrupt the strip', () => {
        // n: 0 must not write off the left edge (and then read as a
        // fabricated failed cell); a missing n falls back to array position.
        expect(
            stripForApp(
                { id: 'z', sheetCount: 1, sheets: [{ n: 0, action: 'update' }], failed: false },
                UNICODE_SYMBOLS
            ).map((cell) => cell.kind)
        ).toEqual(['captured']);

        expect(
            stripForApp(
                { id: 'z2', sheetCount: 2, sheets: [{ action: 'update' }, { action: 'blur' }] },
                UNICODE_SYMBOLS
            ).map((cell) => cell.kind)
        ).toEqual(['captured', 'blurred']);
    });

    test('a clear with no icon renders as excluded, matching the legend vocabulary', () => {
        const app = {
            id: 'app-r',
            name: 'Removal',
            sheetCount: 3,
            sheets: [
                { n: 1, title: 'One', action: 'clear', reason: null },
                { n: 2, title: 'Two', action: 'clear', reason: 'no icon currently set' },
                { n: 3, title: 'Three', action: 'clear', reason: null },
            ],
            failed: false,
        };

        expect(stripForApp(app, UNICODE_SYMBOLS).map((cell) => cell.kind)).toEqual([
            'captured',
            'excluded',
            'captured',
        ]);
    });

    test('a wide-character app name does not shift the strip column', () => {
        // width() must count terminal columns, not code points: a CJK name is
        // two columns per character, and an undercounted name pushes that
        // row's whole strip band sideways.
        const total = 2;
        const ascii = {
            id: 'a',
            name: 'Sales Discovery',
            sheetCount: 2,
            sheets: [
                { n: 1, title: 'x', action: 'update', reason: null },
                { n: 2, title: 'y', action: 'update', reason: null },
            ],
            failed: false,
        };
        const cjk = { ...ascii, id: 'b', name: '売上ダッシュボード' };

        const ctx = uniCtx();
        // Terminal columns, not string index: the CJK prefix has fewer
        // characters but the same rendered width when padding is correct.
        const columnsOf = (text) =>
            [...text].reduce(
                (n, ch) => n + (ch.codePointAt(0) >= 0x1100 && ch.codePointAt(0) <= 0x9fff ? 2 : 1),
                0
            );
        const stripColumn = (app, n) => {
            const row = renderBoardAppRow(app, { n, total, removal: false }, ctx);

            return columnsOf(row.slice(0, row.indexOf(ctx.symbols.stripCaptured)));
        };

        expect(stripColumn(cjk, 2)).toBe(stripColumn(ascii, 1));
    });
});

describe('colour discipline', () => {
    test('an inert palette produces no ANSI codes anywhere on the board', () => {
        for (const ctx of [uniCtx(false), asciiCtx(false)]) {
            expect(ANSI.test(renderWholeBoard(makeReport(), ctx))).toBe(false);
        }
    });

    test('colour changes nothing but the codes: stripping ANSI restores the plain render', () => {
        // This is the pad-the-plain-string-first property. A renderer that
        // padded after colouring would count escape codes as width, and the
        // difference shows up here as shifted columns.
        expect(stripAnsi(renderWholeBoard(makeReport(), uniCtx(true)))).toBe(
            renderWholeBoard(makeReport(), uniCtx(false))
        );
        expect(stripAnsi(renderWholeBoard(makeReport(), asciiCtx(true)))).toBe(
            renderWholeBoard(makeReport(), asciiCtx(false))
        );
    });

    test('the ASCII set with an inert palette is pure ASCII end to end', () => {
        // The frame, bullets, strip and separators must all degrade; app
        // names are user data, and this fixture keeps them ASCII on purpose
        // so one stray box-drawing character cannot hide behind them.
        expect(renderWholeBoard(makeReport(), asciiCtx(false))).toMatch(/^[\x20-\x7e\n]*$/);
    });
});

describe('the wordmark frame', () => {
    test('carries the version and the job label inside the frame', () => {
        const frame = renderBoardHeader(
            { version: '9.9.9-test', jobLabel: 'QSEoW sheet thumbnails' },
            uniCtx()
        );

        expect(frame).toContain('BUTLER SHEET ICONS');
        expect(frame).toContain('9.9.9-test');
        expect(frame).toContain('QSEoW sheet thumbnails');
    });

    // Issue #1147. It said 410 x 270, with nothing to explain it, and no picture has that size. The
    // plan says the real one.
    test.each([
        ['Unicode', uniCtx()],
        ['ASCII', asciiCtx()],
    ])('has a plain border, with no picture size in it: %s', (_name, ctx) => {
        const lines = renderBoardHeader(
            { version: 'test', jobLabel: 'QSEoW sheet thumbnails' },
            ctx
        )
            .split('\n')
            .filter((line) => line.trim() !== '');

        expect(lines.join('\n')).not.toMatch(/\d/);
        expect(lines[0].trim().slice(1, -1)).toBe(ctx.border.topBody.repeat(50));
    });

    test('a prerelease-length version is clipped instead of breaking the frame edge', () => {
        const lines = renderBoardHeader(
            { version: '5.0.0-beta.20260817+sha.deadbeef', jobLabel: 'QSEoW sheet thumbnails' },
            uniCtx()
        )
            .split('\n')
            .filter((line) => line.trim() !== '');

        expect(new Set(lines.map((line) => [...line].length)).size).toBe(1);
    });

    test('every frame line is the same width, both sets, colour on or off', () => {
        for (const ctx of [uniCtx(true), uniCtx(false), asciiCtx(true), asciiCtx(false)]) {
            const lines = stripAnsi(
                renderBoardHeader(
                    { version: '9.9.9-test', jobLabel: 'QSEoW sheet thumbnails' },
                    ctx
                )
            )
                .split('\n')
                .filter((line) => line.trim() !== '');

            const widths = new Set(lines.map((line) => [...line].length));
            expect([...widths]).toHaveLength(1);
        }
    });
});

describe('the plan block', () => {
    test('renders nothing without a plan, mirroring the plain renderer', () => {
        expect(renderBoardPlan({ plan: null, selection: null, apps: [] }, uniCtx())).toBe('');
    });

    test('states the rules with their match counts, zeroes included', () => {
        const report = makeReport();
        report.plan.rules.blur = [
            { option: 'blur-sheet-tag', values: ['confidential'], matchedSheetCount: 0 },
        ];

        const plan = renderBoardPlan(report, uniCtx());

        expect(plan).toContain('tag "no-thumbnail" (1 sheets)');
        expect(plan).toContain('tag "confidential" (0 sheets)');
    });

    test('warns about the writes, published count included, and marks a dry run', () => {
        const real = renderBoardPlan(makeReport(), uniCtx());
        expect(real).toContain(
            'sheet thumbnails will be overwritten in 3 app(s), 2 of them published'
        );

        const dry = { ...makeReport(), dryRun: true };
        const dryPlan = renderBoardPlan(dry, uniCtx());
        expect(dryPlan).toContain('(dry run)');
        expect(dryPlan).toContain('would be overwritten');
    });

    test('names the GPU on the browser row only when --browser-gpu is on (issue #1235)', () => {
        const off = renderBoardPlan(makeReport(), uniCtx());
        expect(off).not.toContain('GPU');

        const report = makeReport();
        report.plan.browser = { ...report.plan.browser, gpu: true };

        expect(renderBoardPlan(report, uniCtx())).toContain('GPU on');
    });

    describe('rows a build contributes (issue #1232)', () => {
        const withRows = (extensionRows) => {
            const report = makeReport();
            report.plan.extensionRows = extensionRows;

            return report;
        };

        test('no rows leave the block exactly as it was', () => {
            expect(renderBoardPlan(withRows([]), uniCtx())).toBe(
                renderBoardPlan(makeReport(), uniCtx())
            );
        });

        test('rows follow the uploads row and precede the warning, extra lines as detail', () => {
            const lines = stripAnsi(
                renderBoardPlan(
                    withRows([
                        { label: 'watermark', lines: ['"DRAFT"'] },
                        { label: 'frame', lines: ['2px', 'dark blue', 'blurred copy too'] },
                    ]),
                    uniCtx()
                )
            ).split('\n');

            const at = (text) => lines.findIndex((line) => line.includes(text));

            expect(at('uploads to')).toBeLessThan(at('watermark'));
            expect(at('watermark')).toBeLessThan(at('frame'));
            expect(at('frame')).toBeLessThan(at('will be overwritten'));
            expect(lines[at('watermark')]).toMatch(/watermark\s+"DRAFT"$/);
            expect(lines[at('frame')]).toMatch(/frame\s+2px\s+dark blue · blurred copy too$/);
        });

        // The label limit runPlanRows enforces is this column's width: a
        // label at the limit must still put its value where core's values are.
        test(`a label of ${PLAN_ROW_LABEL_MAX} characters keeps the value column`, () => {
            const label = 'x'.repeat(PLAN_ROW_LABEL_MAX);
            const lines = stripAnsi(
                renderBoardPlan(withRows([{ label, lines: ['aligned'] }]), uniCtx())
            ).split('\n');

            const uploads = lines.find((line) => line.includes('uploads to'));
            const contributed = lines.find((line) => line.includes(label));

            expect(contributed.indexOf('aligned')).toBe(uploads.indexOf('content library'));
        });

        test('renders on the ASCII symbol set too', () => {
            const plan = stripAnsi(
                renderBoardPlan(withRows([{ label: 'frame', lines: ['2px', 'blue'] }]), asciiCtx())
            );

            expect(plan).toMatch(/frame\s+2px\s+blue/);
        });
    });

    test('a QSEoW run with --skip-login shows the logon as skipped, not a logon user', () => {
        const report = makeReport();
        report.plan.auth = {
            apiUser: { directory: 'Internal', userId: 'sa_api' },
            certFile: './cert/client.pem',
            logonUser: null,
            skipLogin: true,
        };

        const plan = stripAnsi(renderBoardPlan(report, uniCtx()));

        expect(plan).toContain('skipped (--skip-login or --login-method skip)');
        expect(plan).not.toContain('logon user');
        expect(plan).not.toContain('undefined');
    });

    test('a QSEoW run with --login-method session marks the logon user with it', () => {
        const report = makeReport();
        report.plan.auth = {
            apiUser: { directory: 'Internal', userId: 'sa_api' },
            certFile: './cert/client.pem',
            logonUser: { directory: 'ACME', userId: 'svc_thumbs' },
            skipLogin: false,
            loginMethod: 'session',
        };

        const plan = stripAnsi(renderBoardPlan(report, uniCtx()));

        expect(plan).toMatch(/logon user\s+ACME\\svc_thumbs \(session\)/);
    });

    test('names the Qlik Sense release under the server, for a run that has one (issue #1088)', () => {
        const report = makeReport();
        report.plan.target.release = {
            label: '2026-May',
            origin: 'detected from repository build 31.62.3.0',
        };
        const without = stripAnsi(renderBoardPlan(makeReport(), uniCtx()));

        expect(stripAnsi(renderBoardPlan(report, uniCtx()))).toMatch(
            /server .*\n.* release +2026-May +detected from repository build 31\.62\.3\.0\n/
        );
        expect(without).not.toContain('release');
    });

    test('a removal without media files renders an api user alone and the narrower warning', () => {
        // The qseow remove-sheet-icons shape: an API identity but no web UI
        // logon, and a removal that leaves the content library alone.
        const report = {
            command: 'qseow remove-sheet-icons',
            dryRun: false,
            selection: { named: 1, fromSelector: 0, selector: null, total: 1 },
            plan: {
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
            },
            apps: [],
        };

        const plan = stripAnsi(renderBoardPlan(report, uniCtx()));

        expect(plan).toContain('Internal\\sa_api');
        expect(plan).not.toContain('logon user');
        expect(plan).toContain('sheet icons will be removed from 1 app(s)');
        expect(plan).not.toContain('thumbnail media files');
    });

    test('a removal warning names how many selected apps are published', () => {
        const report = {
            command: 'qseow remove-sheet-icons',
            dryRun: true,
            selection: { named: 3, fromSelector: 0, selector: null, total: 3 },
            plan: { writes: { kind: 'clear-icons', publishedAppCount: 2 } },
            apps: [],
        };

        const plan = stripAnsi(renderBoardPlan(report, uniCtx()));

        expect(plan).toContain('sheet icons would be removed from 3 app(s), 2 of them published');
    });

    test('suppresses the writes warning for an empty selection', () => {
        const report = makeReport();
        report.selection = { named: 0, fromSelector: 0, selector: null, total: 0 };
        report.apps = [];

        expect(renderBoardPlan(report, uniCtx())).not.toContain('overwritten');
    });
});

describe('the app-row width budget', () => {
    test('rows fit the 72-column gate even with the ASCII marker and removal vocabulary', () => {
        // The board gate admits 72-column terminals; a row wider than that
        // wraps on exactly the narrowest terminal the board accepts. The
        // worst admitted case is the ASCII set (4-column markers) with the
        // wider "cleared" summary and a minutes-long elapsed time.
        const app = {
            id: 'app-w',
            name: 'A name at twenty chars',
            sheetCount: 12,
            sheets: Array.from({ length: 12 }, (_, i) => ({
                n: i + 1,
                title: `S${i}`,
                action: 'clear',
                reason: null,
            })),
            failed: false,
            durationMs: 372000,
        };

        for (const ctx of [asciiCtx(), uniCtx()]) {
            const row = renderBoardAppRow(app, { n: 12, total: 12, removal: true }, ctx);
            expect([...row.replace('\n', '')].length).toBeLessThanOrEqual(72);
        }
    });
});

describe('the verdict block', () => {
    test("the removal row's cleared count agrees with the verdict beneath it", () => {
        // One app, three sheets, only one icon actually cleared: the row and
        // the verdict must state the same number - the drift verdictCounts
        // was extracted to prevent.
        const app = {
            id: 'app-r',
            name: 'Removal',
            sheetCount: 3,
            sheets: [
                { n: 1, title: 'One', action: 'clear', reason: null },
                { n: 2, title: 'Two', action: 'clear', reason: 'no icon currently set' },
                { n: 3, title: 'Three', action: 'clear', reason: 'no icon currently set' },
            ],
            failed: false,
        };
        const report = {
            command: 'qscloud remove-sheet-icons',
            dryRun: false,
            selection: { named: 1, fromSelector: 0, selector: null, total: 1 },
            plan: { writes: { kind: 'clear-icons' } },
            apps: [app],
            startedAt: 0,
            finishedAt: 9000,
            succeeded: true,
        };

        const row = stripAnsi(renderBoardAppRow(app, { n: 1, total: 1, removal: true }, uniCtx()));
        const verdict = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(row).toContain('1/3 cleared');
        expect(verdict).toContain('1 icon(s) cleared');
        expect(verdict).toContain('2 had no icon');
    });

    test('the failed legend entry counts the failed cells the strips show, not apps', () => {
        const verdict = stripAnsi(renderBoardVerdict(makeReport(), uniCtx()));

        // app-3 recorded 1 of 3 sheets before failing: two positions render
        // the failed glyph, and the legend must say two, not one.
        expect(verdict).toContain('2 not processed');
        expect(verdict).not.toContain('app(s) failed');
    });

    test('an app that failed before sheet enumeration still appears in the legend', () => {
        // A markAppFailed-shaped entry (no sheetCount, no sheets) contributes
        // zero cells; the legend must fall back to the app count rather than
        // showing no failed entry at all.
        const report = makeReport();
        report.apps = [
            report.apps[0],
            { id: 'app-dead', name: null, sheetCount: null, sheets: [], failed: true },
        ];

        const verdict = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(verdict).toContain('1 app(s) failed');
        expect(verdict).not.toContain('not processed');
    });

    test('counts from the recorded sheets and names the failure', () => {
        const verdict = stripAnsi(renderBoardVerdict(makeReport(), uniCtx()));

        expect(verdict).toContain('FAILED');
        expect(verdict).toContain('2 app(s) ok');
        expect(verdict).toContain('1 failed');
        expect(verdict).toContain('5 thumbnails uploaded');
        expect(verdict).toContain('6 captured');
        expect(verdict).toContain('1 blurred');
        expect(verdict).toContain('1 excluded');
        expect(verdict).toContain('images in ./img/qseow');
    });

    test('a run graded partial reads PARTIAL, not FAILED (issue #1268)', () => {
        const report = makeReport();
        report.partial = true;

        const verdict = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(verdict).toContain('PARTIAL after 6m 12s');
        expect(verdict).not.toContain('FAILED');
        expect(verdict).toContain('1 failed');
    });

    test('a clean run reads done with its elapsed time', () => {
        const report = makeReport();
        report.apps = report.apps.slice(0, 2);
        report.succeeded = true;

        const verdict = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(verdict).toContain('done in 6m 12s');
        expect(verdict).not.toContain('FAILED');
    });

    test('an empty selection is a red flag, not a summary', () => {
        const report = makeReport();
        report.selection = { named: 0, fromSelector: 0, selector: null, total: 0 };
        report.apps = [];

        expect(stripAnsi(renderBoardVerdict(report, uniCtx()))).toContain(
            '0 apps selected - nothing was done'
        );
    });

    test('a removal run speaks remove vocabulary', () => {
        const report = makeReport();
        report.command = 'qscloud remove-sheet-icons';
        report.apps = [
            {
                id: 'app-1',
                name: 'Cleaned App',
                sheetCount: 2,
                sheets: [
                    { n: 1, title: 'One', action: 'clear', reason: null },
                    { n: 2, title: 'Two', action: 'clear', reason: 'no icon currently set' },
                ],
                mediaFilesToDelete: null,
                failed: false,
                durationMs: 9000,
            },
        ];
        report.succeeded = true;

        const verdict = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(verdict).toContain('icon(s) cleared');
        expect(verdict).not.toContain('thumbnails uploaded');
    });
});

describe('sheet numbers and titles that match nothing, on the board (issue #1280)', () => {
    const SALSE = { option: 'blur-sheet-title', value: 'Salse' };

    /**
     * The report above, with the same unmatched values recorded for its first two apps. The third
     * has none recorded, like an app that could not be opened.
     *
     * @param {object[]} unmatched - The values.
     *
     * @returns {object} The report.
     */
    const reportWith = (unmatched) => {
        const report = makeReport();
        report.apps[0].unmatchedSheetSelectors = unmatched;
        report.apps[1].unmatchedSheetSelectors = [SALSE];

        return report;
    };

    test('a line right under the counts, in yellow', () => {
        const lines = renderBoardVerdict(reportWith([SALSE]), uniCtx(true)).split('\n');
        const counts = lines.findIndex((line) => line.includes('excluded'));
        const text =
            'NO MATCH: --blur-sheet-title "Salse" matched no sheet in any of the 2 apps checked';

        expect(lines[counts + 1]).toBe(`    ${createPalette(true).yellow(text)}`);
    });

    test('nothing when one of the apps has the sheet', () => {
        expect(renderBoardVerdict(reportWith([]), uniCtx())).not.toContain('NO MATCH');
    });

    test('a tag that no app carries has the same line (issue #1093)', () => {
        const report = reportWith([]);
        report.selection.selector.values.push({ value: 'Finance', apps: 0 });
        const text = 'NO MATCH: --qliksensetag "Finance" matched no app';

        expect(renderBoardVerdict(report, uniCtx(true))).toContain(
            `    ${createPalette(true).yellow(text)}`
        );
    });
});

describe('apps that use section access, on the board (issue #1105)', () => {
    /**
     * The report above, with this answer for each of its apps. The third one failed.
     *
     * @param {Array<boolean|null|undefined>} answers - One per app.
     *
     * @returns {object} The report.
     */
    const reportWith = (...answers) => {
        const report = makeReport();
        answers.forEach((answer, index) => {
            report.apps[index].sectionAccess = answer;
        });

        return report;
    };

    test('a yellow note under the counts, without the app that failed', () => {
        const lines = renderBoardVerdict(reportWith(true, false, true), uniCtx(true)).split('\n');
        const counts = lines.findIndex((line) => line.includes('excluded'));
        const text =
            'note: 1 app(s) with section access got thumbnails made with the data access of COMPANY\\svc_bsi, seen by everybody who opens the app: "Sales Discovery"';

        expect(lines[counts + 1]).toBe(`    ${createPalette(true).yellow(text)}`);
    });

    test('a note of its own when it is not known', () => {
        expect(renderBoardVerdict(reportWith(false, null), uniCtx())).toContain(
            '    note: 1 app(s) may use section access, but Qlik Sense did not say: "Operations Monitor"'
        );
    });

    test('nothing when no app uses it', () => {
        expect(renderBoardVerdict(reportWith(false, false), uniCtx())).not.toContain('note:');
    });
});

describe('the board on an interrupted run (issue #1107)', () => {
    /**
     * A report stopped mid-run: one app done, one abandoned in flight, two
     * never started.
     *
     * @returns {object} The report.
     */
    const interruptedReport = () => ({
        command: 'qseow create-sheet-thumbnails',
        startedAt: 1000,
        finishedAt: 5000,
        succeeded: false,
        interrupted: { signal: 'SIGINT' },
        appsNotStarted: 2,
        selection: { total: 4 },
        apps: [
            {
                id: 'app-1',
                name: 'Done',
                sheetCount: 2,
                failed: false,
                interrupted: false,
                sheetsUpdated: 2,
                sheets: [
                    { n: 1, title: 'One', action: 'update', reason: null },
                    { n: 2, title: 'Two', action: 'update', reason: null },
                ],
            },
            {
                id: 'app-2',
                name: 'Abandoned',
                sheetCount: 3,
                failed: false,
                interrupted: true,
                sheets: [{ n: 1, title: 'One', action: 'update', reason: null }],
            },
        ],
    });

    test('says INTERRUPTED rather than FAILED', () => {
        const out = stripAnsi(renderBoardVerdict(interruptedReport(), uniCtx()));

        expect(out).toContain('INTERRUPTED');
        expect(out).not.toContain('FAILED');
    });

    test('states what was abandoned and what was never started', () => {
        const out = stripAnsi(renderBoardVerdict(interruptedReport(), uniCtx()));

        expect(out).toContain('1 app(s) ok');
        expect(out).toContain('1 interrupted');
        expect(out).toContain('2 not started');
    });

    test('the interrupt is yellow, not red - stopped is not broken', () => {
        const out = renderBoardVerdict(interruptedReport(), uniCtx(true));

        expect(out).toMatch(ANSI);
        // 33 is yellow, 31 red. A red INTERRUPTED would send the operator
        // looking for a fault they caused deliberately.
        expect(out).toContain(`${ESC}[33mINTERRUPTED`);
    });

    test('the marker keeps its column width in the ASCII set', () => {
        const [done, abandoned] = interruptedReport().apps;

        const okRow = stripAnsi(
            renderBoardAppRow(done, { n: 1, total: 4, removal: false }, asciiCtx())
        );
        const warnRow = stripAnsi(
            renderBoardAppRow(abandoned, { n: 2, total: 4, removal: false }, asciiCtx())
        );

        // symbols.warning is '!' in BOTH sets while the ASCII markers are
        // '[ok]' and '[!!]'. Unpadded, the abandoned row shifted three columns
        // left of every other row on Windows conhost and any runner without
        // unicode - which is exactly where docker stop and SIGTERM are the
        // normal way a run ends.
        expect(warnRow.indexOf('2/4')).toBe(okRow.indexOf('1/4'));
    });

    test('an abandoned app row is marked with the warning symbol, not a tick or a cross', () => {
        const [, abandoned] = interruptedReport().apps;

        const uni = stripAnsi(
            renderBoardAppRow(abandoned, { n: 2, total: 4, removal: false }, uniCtx())
        );
        const ascii = stripAnsi(
            renderBoardAppRow(abandoned, { n: 2, total: 4, removal: false }, asciiCtx())
        );

        expect(uni).toContain(UNICODE_SYMBOLS.warning);
        expect(uni).not.toContain(UNICODE_SYMBOLS.done);
        expect(uni).not.toContain(UNICODE_SYMBOLS.failed);
        expect(ascii).toContain(ASCII_SYMBOLS.warning);
    });

    test('the abandoned app row says captured, as the verdict beneath it does (issue #1225)', () => {
        const report = interruptedReport();
        const [done, abandoned] = report.apps;

        const doneRow = renderBoardAppRow(done, { n: 1, total: 4, removal: false }, uniCtx());
        const row = renderBoardAppRow(abandoned, { n: 2, total: 4, removal: false }, uniCtx());

        // It was never written to, so none of its sheets is `up`.
        expect(row).toContain('1/3 captured');
        expect(row).not.toMatch(/\bup\b/);
        expect(doneRow).toContain('2/2 up');
        // Two sheets of the first app and one of this one.
        expect(renderBoardVerdict(report, uniCtx())).toContain('3 captured');
    });

    test.each([0, 1])(
        'an app interrupted while it was written to says how many are up: %i',
        (sheetsUpdated) => {
            const [, abandoned] = interruptedReport().apps;

            const row = renderBoardAppRow(
                { ...abandoned, sheetsUpdated },
                { n: 2, total: 4, removal: false },
                uniCtx()
            );

            expect(row).toContain(`${sheetsUpdated}/3 up`);
        }
    );

    test('an interrupted removal still says how many icons were cleared', () => {
        const [, abandoned] = interruptedReport().apps;

        const row = renderBoardAppRow(
            { ...abandoned, sheets: [{ n: 1, title: 'One', action: 'clear', reason: null }] },
            { n: 2, total: 4, removal: true },
            uniCtx()
        );

        expect(row).toContain('1/3 cleared');
    });

    test('a failed app still says failed, however many sheets were captured', () => {
        const [, abandoned] = interruptedReport().apps;

        const row = renderBoardAppRow(
            { ...abandoned, interrupted: false, failed: true },
            { n: 2, total: 4, removal: false },
            uniCtx()
        );

        expect(row).toContain('failed');
        expect(row).not.toContain('captured');
    });

    test('its row fits the 72-column gate with two-digit counts', () => {
        const app = {
            id: 'app-w',
            name: 'A name at twenty chars',
            sheetCount: 12,
            sheets: Array.from({ length: 12 }, (_, i) => ({
                n: i + 1,
                title: `S${i}`,
                action: 'update',
                reason: null,
            })),
            interrupted: true,
            durationMs: 372000,
        };

        for (const ctx of [asciiCtx(), uniCtx()]) {
            const row = renderBoardAppRow(app, { n: 12, total: 12, removal: false }, ctx);
            expect(row).toContain('12/12 captured  6m 12s');
            expect([...row.replace('\n', '')].length).toBeLessThanOrEqual(72);
        }
    });

    test('a completed app row still gets its tick', () => {
        const [done] = interruptedReport().apps;

        const out = stripAnsi(
            renderBoardAppRow(done, { n: 1, total: 4, removal: false }, uniCtx())
        );

        expect(out).toContain(UNICODE_SYMBOLS.done);
    });

    test('the abandoned app has no failed cells painted for sheets it never reached', () => {
        const [, abandoned] = interruptedReport().apps;

        // recordPlannedSheet only runs after a capture succeeds, so the
        // unreached tail is simply absent rather than shown as failed.
        const cells = stripForApp(abandoned, UNICODE_SYMBOLS);

        expect(cells.filter((cell) => cell.kind === 'failed')).toHaveLength(0);
    });
});

describe('--change-app-owner on the board (issue #1209)', () => {
    /**
     * A finished create run whose owners were changed.
     *
     * @param {object[]} owners - The report's `appOwners` entries.
     *
     * @returns {object} The report.
     */
    const ownerReport = (owners) => {
        const report = makeReport();
        report.plan.appOwner = { target: 'ACME\\joe', waitSeconds: 3 };
        report.apps = [{ id: 'app-1', name: 'Sales', sheetCount: 0, sheets: [], failed: false }];
        report.startedAt = 0;
        report.finishedAt = 9000;
        report.succeeded = true;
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

    test('the plan names the temporary owner, as the plain plan block does', () => {
        const plan = stripAnsi(renderBoardPlan(ownerReport([]), uniCtx()));

        expect(plan).toContain('app owner');
        expect(plan).toContain('ACME\\joe');
        expect(plan).toContain('temporary, restored after each app');
        expect(plan).toContain('3s wait');
    });

    test('a dry run says would', () => {
        const report = ownerReport([]);
        report.dryRun = true;

        expect(stripAnsi(renderBoardPlan(report, uniCtx()))).toContain('would be temporary');
    });

    test('the verdict counts what was done with the owners', () => {
        const verdict = stripAnsi(renderBoardVerdict(ownerReport([RESTORED]), uniCtx()));

        expect(verdict).toContain('app owner');
        expect(verdict).toContain('1 changed and restored');
        expect(verdict).not.toContain('NOT RESTORED');
    });

    test('an app that may still have the temporary owner gets a red line of its own', () => {
        const report = ownerReport([{ ...RESTORED, state: 'restore-failed' }]);
        report.stopped = { appId: 'app-1' };
        report.succeeded = false;

        const coloured = renderBoardVerdict(report, uniCtx(true));
        const verdict = stripAnsi(coloured);

        expect(verdict).toContain(
            'NOT RESTORED: app app-1 "Sales" may still be owned by ACME\\joe - its owner was ACME\\anna'
        );
        expect(verdict).toContain('stopped: an app owner could not be restored');
        expect(coloured).toMatch(ANSI);
    });

    test('renders in ASCII mode too', () => {
        const report = ownerReport([{ ...RESTORED, state: 'restore-failed' }]);

        expect(stripAnsi(renderBoardVerdict(report, asciiCtx()))).toContain('NOT RESTORED');
        expect(stripAnsi(renderBoardPlan(report, asciiCtx()))).toContain('app owner');
    });

    test('the plan says the own objects are given back, where an owner change moves them', () => {
        const report = ownerReport([]);
        report.plan.appOwner.givesObjectsBack = true;

        expect(stripAnsi(renderBoardPlan(report, uniCtx()))).toContain('own objects given back');
        expect(stripAnsi(renderBoardPlan(ownerReport([]), uniCtx()))).not.toContain('own objects');
    });

    test('objects that may not have been returned get a red line of their own', () => {
        const report = ownerReport([
            {
                ...RESTORED,
                state: 'give-back-failed',
                notGivenBack: [{ id: 'o-1', name: "Joe's notes", objectType: 'sheet' }],
            },
        ]);
        report.stopped = {
            appId: 'app-1',
            reason: 'objects in an app could not be given back to their owner, so no further app was started',
        };
        report.succeeded = false;

        const coloured = renderBoardVerdict(report, uniCtx(true));
        const verdict = stripAnsi(coloured);

        expect(verdict).toContain(
            `NOT RETURNED: app app-1 "Sales": 1 object(s) ACME\\joe owned before the run may now be owned by the app's owner - sheet "Joe's notes"`
        );
        expect(verdict).toContain('stopped: objects in an app could not be given back');
        expect(verdict).toContain('1 object(s) NOT RETURNED');
        expect(coloured).toMatch(ANSI);
    });
});

describe('a partly-done app on the board (issue #1096)', () => {
    /**
     * The fixture report with its second app partly done: one of its two sheets got a thumbnail.
     *
     * @returns {object} The report.
     */
    const partialReport = () => {
        const report = makeReport();
        Object.assign(report.apps[1], { partial: true, sheetsUpdated: 1 });
        report.partial = true;
        return report;
    };

    test('its row gets the warning marker, not a tick or a cross', () => {
        const partial = partialReport().apps[1];

        const uni = stripAnsi(
            renderBoardAppRow(partial, { n: 2, total: 3, removal: false }, uniCtx())
        );

        expect(uni).toContain(UNICODE_SYMBOLS.warning);
        expect(uni).not.toContain(UNICODE_SYMBOLS.done);
        expect(uni).not.toContain(UNICODE_SYMBOLS.failed);
        // How many sheets did get their thumbnail, which a plain `failed` used to hide.
        expect(uni).toContain('1/2 up');
    });

    test('its marker and summary are yellow, so it reads as neither ok nor failed', () => {
        const partial = partialReport().apps[1];

        const row = renderBoardAppRow(partial, { n: 2, total: 3, removal: false }, uniCtx(true));

        expect(row).toContain(`${ESC}[33m${UNICODE_SYMBOLS.warning}`);
        expect(row).toContain(`${ESC}[33m1/2 up`);
        expect(row).not.toContain(`${ESC}[31m`);
    });

    test('the verdict counts it apart, in yellow, and says PARTIAL', () => {
        const out = renderBoardVerdict(partialReport(), uniCtx(true));
        const plain = stripAnsi(out);

        expect(plain).toContain('PARTIAL');
        expect(plain).toContain('1 app(s) ok');
        expect(plain).toContain('1 partial');
        expect(plain).toContain('1 failed');
        expect(out).toContain(`${ESC}[33m1 partial`);
    });
});

describe('the board legend for a partly-done app (issue #1096)', () => {
    test('says sheets were not updated when the strips show no failed cell', () => {
        const report = makeReport();
        // Drop the failed app, and make app-2 partly done with every capture fine: only its
        // update step failed, so no strip shows a failed cell.
        report.apps = [report.apps[0], { ...report.apps[1], partial: true, sheetsUpdated: 1 }];
        report.partial = true;

        const plain = stripAnsi(renderBoardVerdict(report, uniCtx()));

        expect(plain).toContain('1 app(s) with sheets not updated');
    });
});
