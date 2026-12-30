import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// QSEoW twin of cloud_create_thumbnails_app_loop.test.js. Covers the hand-off from
// qseowCreateThumbnails to runOverApps. The sibling validation suite mocks the certificate
// check to throw, so it never reaches this point - which left the app-loop call site with
// no unit coverage at all.

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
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

jest.unstable_mockModule('../qrs-client.js', () => ({ QrsClient: jest.fn() }));

jest.unstable_mockModule('../qseow-process-app.js', () => ({
    qseowProcessApp: jest.fn().mockResolvedValue(true),
}));

jest.unstable_mockModule('../qseow-plan-app.js', () => ({
    qseowPlanApp: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule('../../util/redact-secrets.js', () => ({
    redactOptions: jest.fn((o) => o),
    // The JSON run report redacts with these (issue #1090).
    redactValue: jest.fn((value) => value),
    redactSensitivePatterns: jest.fn((text) => text),
}));

const runOverApps = jest.fn();
jest.unstable_mockModule('../../util/run-over-apps.js', () => ({ runOverApps }));

// The platform half of --change-app-owner (issue #1209). The fake adapter keeps one owner per
// app in memory, so the tests can see the order of changes around the processor.
const ownerEvents = [];
const fakeOwners = {
    inspect: jest.fn(async (appId) => ({
        appName: `App ${appId}`,
        owner: { id: 'u-anna', label: 'ACME\\anna' },
        keepReason: null,
    })),
    currentOwnerId: jest.fn(async () => 'u-joe'),
    change: jest.fn(async (appId, owner) => ownerEvents.push(`CHANGE ${appId} ${owner.label}`)),
    manualFix: jest.fn(() => 'fix it by hand'),
};
const resolveQseowOwnerTarget = jest.fn();
jest.unstable_mockModule('../qseow-app-owner.js', () => ({
    qseowAppOwners: jest.fn(() => fakeOwners),
    resolveQseowOwnerTarget,
}));

// The run's one session (issue #1312). What it does is covered in qseow_run_session.test.js; here,
// that every app gets the same one and that it is ended however the run ends.
const runSession = { end: jest.fn(async () => {}) };
const createQseowRunSession = jest.fn(() => runSession);
jest.unstable_mockModule('../qseow-run-session.js', () => ({ createQseowRunSession }));

const { logger } = await import('../../../globals.js');
const { QrsClient } = await import('../qrs-client.js');
const { qseowCreateThumbnails } = await import('../qseow-create-thumbnails.js');
const { qseowProcessApp } = await import('../qseow-process-app.js');
const { qseowPlanApp } = await import('../qseow-plan-app.js');

const OPTIONS = {
    host: 'sense.example.com',
    // Required by the worker since --skip-login made them optional to Commander.
    logonuserdir: 'ACME',
    logonuserid: 'test-user',
    logonpwd: 'test-password',
    contentlibrary: 'test-library',
    appid: ['test-app-id'],
    includesheetpart: '1',
    // Named, so that only the tests about the release ask the server for it.
    senseVersion: '2026-May',
    loglevel: 'info',
};

/**
 * Joins everything logged at error level, for substring assertions.
 *
 * @returns {string} All error lines, newline separated.
 */
const errorLog = () => logger.error.mock.calls.map((call) => String(call[0])).join('\n');

/**
 * A `QrsClient` whose tag counts say every tag exists, and whose other calls go to
 * `Get`.
 *
 * The --qliksensetag pre-flight (issue #1286) counts the tag before the app list is read. These
 * tests are about the app lookup, so the count is answered apart and `Get` sees only the rest.
 *
 * @param {jest.Mock} Get - The mock `Get` for every call but the tag counts.
 *
 * @returns {{Get: Function}} The instance.
 */
const withEveryTag = (Get) => ({
    Get: async (path) =>
        String(path).startsWith('tag/count?') ? { statusCode: 200, body: { value: 1 } } : Get(path),
});

beforeEach(() => {
    jest.clearAllMocks();
});

describe('the Qlik Sense release of the server (issue #1088)', () => {
    /** The builds the server reports, one per time it is asked. */
    let builds;
    const Get = jest.fn(async (path) => {
        if (path !== 'about') {
            throw new Error(`unexpected QRS call: ${path}`);
        }
        return { statusCode: 200, body: { buildVersion: builds.shift() } };
    });

    beforeEach(() => {
        QrsClient.mockImplementation(() => withEveryTag(Get));
        // Runs the worker's own callback for every app, as the real loop does.
        runOverApps.mockImplementation(async (appIds, _settings, processApp) => {
            for (const appId of appIds) {
                await processApp(appId);
            }
            return true;
        });
    });

    afterEach(() => {
        QrsClient.mockReset();
        runOverApps.mockReset();
    });

    /**
     * The releases the apps were processed for.
     *
     * @returns {string[]} One per app, in order.
     */
    const releasesUsed = () =>
        qseowProcessApp.mock.calls.map(([, options]) => options.senseVersion);

    test('is asked for once per run, and every app gets it', async () => {
        builds = ['31.47.3.0'];

        await qseowCreateThumbnails({ ...OPTIONS, appid: ['a', 'b', 'c'], senseVersion: 'auto' });

        expect(Get.mock.calls.filter(([path]) => path === 'about')).toHaveLength(1);
        expect(releasesUsed()).toEqual(['2024-Nov', '2024-Nov', '2024-Nov']);
    });

    test('is asked for again by a second run with the same options', async () => {
        builds = ['31.47.3.0', '31.62.0.0'];
        const options = { ...OPTIONS, senseVersion: 'auto' };

        await qseowCreateThumbnails(options);
        await qseowCreateThumbnails(options);

        expect(releasesUsed()).toEqual(['2024-Nov', '2026-May']);
        expect(options.senseVersion).toBe('auto');
    });

    test('is not asked for when it was named', async () => {
        builds = [];

        await qseowCreateThumbnails({ ...OPTIONS, senseVersion: '2023-Feb' });

        expect(Get.mock.calls.filter(([path]) => path === 'about')).toHaveLength(0);
        expect(releasesUsed()).toEqual(['2023-Feb']);
    });

    test('is known before --change-app-owner can sign a browser in', async () => {
        builds = ['31.47.3.0'];
        resolveQseowOwnerTarget.mockResolvedValue({ id: 'u-joe', label: 'ACME\\joe' });

        await qseowCreateThumbnails({ ...OPTIONS, changeAppOwner: true, senseVersion: 'auto' });

        expect(resolveQseowOwnerTarget.mock.calls[0][0].senseVersion).toBe('2024-Nov');
    });

    test('does not stop the run when the server will not say', async () => {
        builds = [undefined];

        await expect(qseowCreateThumbnails({ ...OPTIONS, senseVersion: undefined })).resolves.toBe(
            true
        );

        expect(releasesUsed()).toEqual(['2026-Nov']);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Could not find out which Qlik Sense release the server runs')
        );
    });
});

describe('qseowCreateThumbnails app loop', () => {
    test('passes the verdict from runOverApps straight through', async () => {
        runOverApps.mockResolvedValue(true);

        await expect(qseowCreateThumbnails({ ...OPTIONS })).resolves.toBe(true);
    });

    test('reports failure when runOverApps says some apps failed', async () => {
        runOverApps.mockResolvedValue(false);

        await expect(qseowCreateThumbnails({ ...OPTIONS })).resolves.toBe(false);
    });

    test('hands the selected app ids to the loop', async () => {
        runOverApps.mockResolvedValue(true);

        await qseowCreateThumbnails({ ...OPTIONS });

        expect(runOverApps).toHaveBeenCalledTimes(1);
        expect(runOverApps.mock.calls[0][0]).toEqual(['test-app-id']);
    });

    test('hands every app id to the loop when several are named (issue #895)', async () => {
        runOverApps.mockResolvedValue(true);

        await qseowCreateThumbnails({ ...OPTIONS, appid: ['app-1', 'app-2', 'app-3'] });

        expect(runOverApps.mock.calls[0][0]).toEqual(['app-1', 'app-2', 'app-3']);
    });

    test('never explodes a bare string into one app per character', async () => {
        // A string is iterable, so a plain spread would push eleven
        // single-character app ids. Nothing the CLI produces is a string any
        // more, but a hand-built options bag can still be, and failing that way
        // is silent rather than loud.
        runOverApps.mockResolvedValue(true);

        await qseowCreateThumbnails({ ...OPTIONS, appid: 'test-app-id' });

        expect(runOverApps.mock.calls[0][0]).toEqual(['test-app-id']);
    });

    test('unions --appid with --qliksensetag rather than choosing between them', async () => {
        // The two are additive. Several comments used to claim the tag was only
        // consulted when no app id was given, which was never what the code did.
        const Get = jest.fn().mockResolvedValue({
            statusCode: 200,
            body: [{ id: 'tagged-app' }, { id: 'app-1' }],
        });
        QrsClient.mockImplementation(() => withEveryTag(Get));
        runOverApps.mockResolvedValue(true);

        await qseowCreateThumbnails({ ...OPTIONS, appid: ['app-1', 'app-2'], qliksensetag: 'BSI' });

        // runOverApps dedupes, so app-1 - named both ways - is still listed once
        // by the time it decides what to process.
        expect(runOverApps.mock.calls[0][0]).toEqual(['app-1', 'app-2', 'tagged-app', 'app-1']);
        expect([...new Set(runOverApps.mock.calls[0][0])]).toEqual([
            'app-1',
            'app-2',
            'tagged-app',
        ]);
    });

    test('names the QSEoW options in the empty-selection hint, not the Cloud ones', async () => {
        // The twin asserts the mirror image. Swapping these two hints is the exact
        // cross-platform copy-paste this repo keeps producing, and the text is promised
        // to operators in the published docs.
        runOverApps.mockResolvedValue(true);

        await qseowCreateThumbnails({ ...OPTIONS });

        expect(runOverApps.mock.calls[0][1].emptySelectionHint).toContain('--qliksensetag');
        expect(runOverApps.mock.calls[0][1].emptySelectionHint).not.toContain('--collectionid');
    });

    describe('QRS tag lookup', () => {
        /**
         * Wires the `QrsClient` mock and returns the mock `Get`.
         *
         * @returns {jest.Mock} The mock `Get` method.
         */
        const wireQrs = () => {
            const Get = jest.fn().mockResolvedValue({ body: [] });
            QrsClient.mockImplementation(() => withEveryTag(Get));
            return Get;
        };

        test.each([
            ['an error object', { error: 'proxy failure' }],
            ['null', null],
            ['an HTML error page', '<html>502 Bad Gateway</html>'],
        ])('reports %s as a QRS failure, not as an app list', async (_label, body) => {
            // The tag lookup used to reach straight into `.body` and call `.map` on it, so an
            // unreadable QRS reply surfaced as `TypeError: result.body.map is not a function`
            // - an internal error naming nothing the operator could act on. Reading through
            // qrsGetList makes the response itself the reported problem.
            const Get = wireQrs();
            Get.mockResolvedValue({ statusCode: 200, body });
            runOverApps.mockResolvedValue(true);

            await expect(
                qseowCreateThumbnails({ ...OPTIONS, appid: '', qliksensetag: 'BSI' })
            ).resolves.toBe(false);

            const errors = logger.error.mock.calls.map((call) => String(call[0])).join('\n');
            expect(errors).toMatch(/unusable response|is not a function/);
            expect(errors).toContain('unusable response');
        });

        test('encodes the tag so an ampersand cannot truncate the query string', async () => {
            // Raw, the `&` starts a new query parameter and QRS answers
            // 400::Missing parameter value(s) - verified against a live QSEoW.
            const Get = wireQrs();
            runOverApps.mockResolvedValue(true);

            await qseowCreateThumbnails({ ...OPTIONS, appid: '', qliksensetag: 'R&D' });

            const [path] = Get.mock.calls[0];
            expect(path).toContain('%26');
            expect(decodeURIComponent(path)).toBe("app/full?filter=(tags.name eq 'R&D')");
        });

        test('backslash-escapes a quote in the tag', async () => {
            const Get = wireQrs();
            runOverApps.mockResolvedValue(true);

            await qseowCreateThumbnails({ ...OPTIONS, appid: '', qliksensetag: "Q1'25" });

            expect(decodeURIComponent(Get.mock.calls[0][0])).toBe(
                "app/full?filter=(tags.name eq 'Q1\\'25')"
            );
        });
    });

    test('catches a rejection from the loop rather than letting it escape', async () => {
        // The call site must be `return await runOverApps(...)`. A bare `return` hands the
        // promise back before it settles, so a rejection skips the catch below it - this
        // function would reject instead of resolving false, and log nothing.
        runOverApps.mockRejectedValue(new Error('loop blew up'));

        await expect(qseowCreateThumbnails({ ...OPTIONS })).resolves.toBe(false);

        expect(errorLog()).toContain('QSEOW CREATE THUMBNAILS 2');
    });

    describe('--dry-run routing (#993)', () => {
        test('a dry run hands runOverApps the planner, never the processor', async () => {
            runOverApps.mockResolvedValue(true);

            await qseowCreateThumbnails({ ...OPTIONS, dryRun: true });

            expect(runOverApps).toHaveBeenCalledTimes(1);
            const processor = runOverApps.mock.calls[0][2];

            await processor('app-under-test');

            expect(qseowPlanApp).toHaveBeenCalledWith(
                'app-under-test',
                expect.objectContaining({ dryRun: true }),
                expect.objectContaining({ dryRun: true, apps: expect.any(Array) })
            );
            // The write path must be unreachable in a dry run - this is the
            // assertion that actually guards the feature.
            expect(qseowProcessApp).not.toHaveBeenCalled();
        });

        test('a dry run renders the report after the app loop', async () => {
            runOverApps.mockResolvedValue(true);

            await qseowCreateThumbnails({ ...OPTIONS, dryRun: true });

            const infoLog = logger.info.mock.calls.map((call) => String(call[0])).join('\n');
            expect(infoLog).toContain('DRY RUN of qseow create-sheet-thumbnails');
            // The mocked planner records nothing onto the report, so the
            // renderer honestly reports an incomplete plan and withholds the
            // apply invite; "Nothing was changed." is the constant closing.
            expect(infoLog).toContain('Nothing was changed.');
        });

        test('a real run hands runOverApps the processor, never the planner', async () => {
            runOverApps.mockResolvedValue(true);

            await qseowCreateThumbnails({ ...OPTIONS });

            const processor = runOverApps.mock.calls[0][2];
            await processor('app-under-test');

            expect(qseowProcessApp).toHaveBeenCalledWith(
                'app-under-test',
                expect.any(Object),
                expect.objectContaining({ dryRun: false }),
                runSession
            );
            expect(qseowPlanApp).not.toHaveBeenCalled();
        });
    });
});

describe('qseowCreateThumbnails with --change-app-owner (issue #1209)', () => {
    const JOE = { id: 'u-joe', label: 'ACME\\joe', reference: { id: 'u-joe' } };

    /**
     * Has the mocked app loop call the per-app worker it is given, as the real one does.
     *
     * @returns {void}
     */
    const loopRunsEachApp = () =>
        runOverApps.mockImplementation(async (appIds, ctx, worker) => {
            for (const [i, appId] of appIds.entries()) {
                await worker(appId, { n: i + 1, total: appIds.length });
            }
            return true;
        });

    beforeEach(() => {
        ownerEvents.length = 0;
        resolveQseowOwnerTarget.mockResolvedValue(JOE);
        qseowProcessApp.mockImplementation(async (appId) => ownerEvents.push(`PROCESS ${appId}`));
        loopRunsEachApp();
    });

    test('leaves owners alone without the option', async () => {
        await qseowCreateThumbnails({ ...OPTIONS });

        expect(resolveQseowOwnerTarget).not.toHaveBeenCalled();
        expect(fakeOwners.change).not.toHaveBeenCalled();
        expect(ownerEvents).toEqual(['PROCESS test-app-id']);
    });

    test('finds the owner once, then processes each app as its owner and gives it back', async () => {
        await expect(
            qseowCreateThumbnails({
                ...OPTIONS,
                appid: ['app-1', 'app-2'],
                changeAppOwner: true,
                changeAppOwnerWait: 0,
            })
        ).resolves.toBe(true);

        expect(resolveQseowOwnerTarget).toHaveBeenCalledTimes(1);
        expect(resolveQseowOwnerTarget.mock.calls[0][1]).toEqual({ dryRun: false, runSession });
        expect(ownerEvents).toEqual([
            'CHANGE app-1 ACME\\joe',
            'PROCESS app-1',
            'CHANGE app-1 ACME\\anna',
            'CHANGE app-2 ACME\\joe',
            'PROCESS app-2',
            'CHANGE app-2 ACME\\anna',
        ]);
    });

    test('a dry run reads owners and changes none', async () => {
        resolveQseowOwnerTarget.mockResolvedValue(null);

        await qseowCreateThumbnails({ ...OPTIONS, changeAppOwner: true, dryRun: true });

        expect(resolveQseowOwnerTarget.mock.calls[0][1]).toEqual({ dryRun: true, runSession });
        expect(fakeOwners.inspect).toHaveBeenCalledWith('test-app-id');
        expect(fakeOwners.change).not.toHaveBeenCalled();
        expect(qseowPlanApp).toHaveBeenCalledTimes(1);
    });

    test('a run that cannot tell who should own the apps stops before any app', async () => {
        resolveQseowOwnerTarget.mockRejectedValue(
            new Error('--change-app-owner: Qlik Sense has no user ACME\\test-user')
        );

        await expect(qseowCreateThumbnails({ ...OPTIONS, changeAppOwner: true })).resolves.toBe(
            false
        );

        expect(runOverApps).not.toHaveBeenCalled();
        expect(fakeOwners.change).not.toHaveBeenCalled();
        expect(errorLog()).toContain('Qlik Sense has no user ACME\\test-user');
    });
});

describe('qseowCreateThumbnails - one session for the run (issue #1312)', () => {
    const APPS = { ...OPTIONS, appid: ['app-1', 'app-2', 'app-3'] };
    const events = [];

    beforeEach(() => {
        events.length = 0;
        runSession.end.mockImplementation(async () => events.push('END'));
        qseowProcessApp.mockImplementation(async (appId) => events.push(appId));
        runOverApps.mockImplementation(async (appIds, ctx, worker) => {
            for (const [i, appId] of appIds.entries()) {
                await worker(appId, { n: i + 1, total: appIds.length });
            }
            return true;
        });
    });

    test('hands every app the same session, and ends it after the last one', async () => {
        await qseowCreateThumbnails({ ...APPS });

        expect(createQseowRunSession).toHaveBeenCalledTimes(1);
        // Made from the options the run uses, with the Sense release in them.
        expect(createQseowRunSession.mock.calls[0][0]).toBe(qseowProcessApp.mock.calls[0][1]);
        expect(qseowProcessApp.mock.calls.map((call) => call[3])).toEqual([
            runSession,
            runSession,
            runSession,
        ]);
        expect(events.slice(0, 4)).toEqual(['app-1', 'app-2', 'app-3', 'END']);
    });

    test('ends it when the app loop itself fails', async () => {
        runOverApps.mockRejectedValue(new Error('the loop broke'));

        await expect(qseowCreateThumbnails({ ...APPS })).resolves.toBe(false);

        expect(events[0]).toBe('END');
    });

    test('ends it when the run signs in for the app owner and then stops before the first app', async () => {
        resolveQseowOwnerTarget.mockRejectedValue(new Error('no such user'));

        await expect(qseowCreateThumbnails({ ...APPS, changeAppOwner: true })).resolves.toBe(false);

        expect(qseowProcessApp).not.toHaveBeenCalled();
        expect(events).toEqual(['END']);
    });
});
