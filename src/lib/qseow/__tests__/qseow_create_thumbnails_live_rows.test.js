import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { createPalette } from '../../util/colour.js';
import { UNICODE_SYMBOLS } from '../../interactive/symbols.js';

// What the live view is left showing when the app list cannot be read (issue #1287). The live view
// and the JSON run report are real; only its terminal, the repository service and the app loop are
// faked. QSEoW twin of cloud_create_thumbnails_live_rows.test.js.

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
        transports: [],
    },
    setLoggingLevel: jest.fn(),
    appVersion: '9.9.9-test',
    getLoggingLevel: jest.fn(() => 'info'),
    bsiExecutablePath: '/test/path',
    isSea: false,
    sleep: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule('../qseow-certificates.js', () => ({
    qseowVerifyCertificatesExist: jest.fn().mockResolvedValue(true),
}));

jest.unstable_mockModule('../qseow-contentlibrary.js', () => ({
    qseowVerifyContentLibraryExists: jest.fn().mockResolvedValue(true),
}));

jest.unstable_mockModule('../qseow-qrs.js', () => ({
    setupQseowQrsConnection: jest.fn().mockReturnValue({ hostname: 'sense.example.com' }),
}));

// Every tag exists, and nothing else the repository service counts is there.
const Get = jest.fn(async (path) => ({
    statusCode: 200,
    body: { value: path.startsWith('tag/count?') ? 1 : 0 },
}));
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: jest.fn().mockImplementation(() => ({ Get })),
}));

const listAppsByTag = jest.fn();
jest.unstable_mockModule('../qseow-app-lookup.js', () => ({ listAppsByTag }));

const runOverApps = jest.fn();
jest.unstable_mockModule('../../util/run-over-apps.js', () => ({ runOverApps }));

const { createRunLiveView, activateLiveView, restoreLiveTerminal } =
    await import('../../util/run-live.js');
const { boardContext } = await import('../../util/run-board.js');

/** Everything written to the live view's terminal. */
let screen = '';
const startLiveRunView = jest.fn(() => {
    const view = createRunLiveView({
        stream: { isTTY: true, columns: 120, rows: 40, write: (text) => (screen += text) },
        ctx: boardContext({ palette: createPalette(false), symbols: UNICODE_SYMBOLS }),
        timer: { start: () => {}, stop: () => {} },
    });
    activateLiveView(view);
    return view;
});
const runReport = await import('../../util/run-report.js');
jest.unstable_mockModule('../../util/run-report.js', () => ({ ...runReport, startLiveRunView }));

const { logger } = await import('../../../globals.js');
const { qseowCreateThumbnails } = await import('../qseow-create-thumbnails.js');
const { beginJsonRun, emitJsonRunReportOnce, resetJsonRun } =
    await import('../../util/run-report-json.js');

const OPTIONS = {
    host: 'sense.example.com',
    logonuserdir: 'ACME',
    logonuserid: 'test-user',
    logonpwd: 'test-password',
    certfile: 'client.pem',
    certkeyfile: 'client_key.pem',
    contentlibrary: 'test-library',
    appid: ['test-app-id'],
    qliksensetag: ['Monthly'],
    includesheetpart: '1',
    // Named, so that the server is not asked for it.
    senseVersion: '2026-May',
    loglevel: 'info',
};

beforeEach(() => {
    jest.clearAllMocks();
    screen = '';
    runOverApps.mockResolvedValue(true);
});

afterEach(() => {
    restoreLiveTerminal();
    resetJsonRun();
});

describe("the live view's app list row (issue #1287)", () => {
    test('is resolved as failed when the apps with the tag cannot be read', async () => {
        listAppsByTag.mockRejectedValue(new Error('QRS said no'));

        await expect(qseowCreateThumbnails({ ...OPTIONS })).resolves.toBe(false);

        expect(screen).toContain(`${UNICODE_SYMBOLS.done} app tag`);
        expect(screen).toContain(`${UNICODE_SYMBOLS.failed} app list`);
        expect(runOverApps).not.toHaveBeenCalled();
    });

    test('leaves the error and the JSON report as they were', async () => {
        listAppsByTag.mockRejectedValue(new Error('QRS said no'));
        const lines = [];
        beginJsonRun({
            command: 'qseow create-sheet-thumbnails',
            write: (text) => lines.push(text),
        });

        await qseowCreateThumbnails({ ...OPTIONS });
        emitJsonRunReportOnce({ exitCode: 1 });

        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('QRS said no'));
        expect(JSON.parse(lines.join(''))).toMatchObject({
            outcome: 'not-started',
            exitCode: 1,
            error: { message: 'QRS said no' },
        });
    });

    test('is still resolved as done when the list could be read', async () => {
        listAppsByTag.mockResolvedValue([{ id: 'tagged-app', name: 'Tagged' }]);

        await qseowCreateThumbnails({ ...OPTIONS });

        expect(screen).toContain(`${UNICODE_SYMBOLS.done} app list`);
        expect(screen).not.toContain(`${UNICODE_SYMBOLS.failed} app list`);
    });
});
