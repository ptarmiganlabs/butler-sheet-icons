import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { createPalette } from '../../util/colour.js';
import { UNICODE_SYMBOLS } from '../../interactive/symbols.js';

// What the live view is left showing when the app list cannot be read (issue #1287). The live view
// and the JSON run report are real; only its terminal, the tenant and the app loop are faked.
// Cloud twin of qseow_create_thumbnails_live_rows.test.js.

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

jest.unstable_mockModule('../cloud-test-connection.js', () => ({
    qscloudTestConnection: jest.fn().mockResolvedValue(true),
}));

const Get = jest.fn();
jest.unstable_mockModule('../cloud-repo.js', () => ({
    default: jest.fn(function QlikSaasMock() {
        this.Get = Get;
    }),
}));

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
const { qscloudCreateThumbnails } = await import('../cloud-create-thumbnails.js');
const { beginJsonRun, emitJsonRunReportOnce, resetJsonRun } =
    await import('../../util/run-report-json.js');

const OPTIONS = {
    tenanturl: 'tenant.eu.qlikcloud.com',
    apikey: 'api-key',
    logonuserid: 'test-user',
    logonpwd: 'test-password',
    appid: ['test-app-id'],
    collectionid: 'collection-1',
    includesheetpart: '1',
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
    test('is resolved as failed when the collection does not exist', async () => {
        Get.mockResolvedValue([{ id: 'some-other-collection' }]);

        await expect(qscloudCreateThumbnails({ ...OPTIONS })).resolves.toBe(false);

        expect(screen).toContain(`${UNICODE_SYMBOLS.done} tenant`);
        expect(screen).toContain(`${UNICODE_SYMBOLS.failed} app list`);
        expect(runOverApps).not.toHaveBeenCalled();
    });

    test('leaves the error and the JSON report as they were', async () => {
        Get.mockResolvedValue([{ id: 'some-other-collection' }]);
        const lines = [];
        beginJsonRun({
            command: 'qscloud create-sheet-thumbnails',
            write: (text) => lines.push(text),
        });

        await qscloudCreateThumbnails({ ...OPTIONS });
        emitJsonRunReportOnce({ exitCode: 1 });

        const message = "Collection 'collection-1' does not exist";
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining(message));
        expect(JSON.parse(lines.join(''))).toMatchObject({
            outcome: 'not-started',
            exitCode: 1,
            error: { message: expect.stringContaining(message) },
        });
    });

    test('is still resolved as done when the list could be read', async () => {
        Get.mockImplementation(async (path) =>
            path === 'collections'
                ? [{ id: 'collection-1' }]
                : [{ resourceType: 'app', resourceAttributes: { id: 'app-a', name: 'Alpha' } }]
        );

        await qscloudCreateThumbnails({ ...OPTIONS });

        expect(screen).toContain(`${UNICODE_SYMBOLS.done} app list`);
        expect(screen).not.toContain(`${UNICODE_SYMBOLS.failed} app list`);
    });
});
