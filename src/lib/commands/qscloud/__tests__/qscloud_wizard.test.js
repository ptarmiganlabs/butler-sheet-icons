import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const qscloudTestConnection = jest.fn();
const listCollections = jest.fn();
const listApps = jest.fn();
const listAppsByCollections = jest.fn();
const qscloudCreateThumbnails = jest.fn().mockResolvedValue(true);

jest.unstable_mockModule('../../../cloud/cloud-repo.js', () => ({
    default: jest.fn().mockImplementation((config) => ({ config })),
}));
jest.unstable_mockModule('../../../cloud/cloud-test-connection.js', () => ({
    qscloudTestConnection,
}));
jest.unstable_mockModule('../../../cloud/cloud-apps.js', () => ({
    listCollections,
    listApps,
    listAppsByCollections,
}));
jest.unstable_mockModule('../../../cloud/cloud-create-thumbnails.js', () => ({
    qscloudCreateThumbnails,
}));

const { runInteractive } = await import('../../../interactive/index.js');
const { default: QlikSaas } = await import('../../../cloud/cloud-repo.js');
const { scriptedRuntime } = await import('../../../interactive/test-helpers/scripted-runtime.js');
const { runCommand } = await import('../../run-command.js');
const { buildCloudCreateSheetThumbnailsCommand } = await import('../create-sheet-thumbnails.js');
const { presetOptionsFrom, presetSourcesFrom } = await import('../../../interactive/launch.js');
const { createRunOutcome } = await import('../../../util/run-outcome.js');
const { labelForApp, labelForCollection } =
    await import('../create-sheet-thumbnails.interactive.js');

const PATH = 'qscloud create-sheet-thumbnails';

/**
 * The answers a run needs when both gates are declined.
 *
 * Carries answers for the gated questions too, so a test that opens a gate only
 * has to flip the gate rather than restate the whole conversation.
 *
 * @param {object} [overrides] - Answers to replace or add.
 *
 * @returns {object} Answers for the scripted runtime.
 */
const baseAnswers = (overrides = {}) => ({
    tenanturl: 'acme.eu.qlikcloud.com',
    apikey: 'a-real-key',
    skipLogin: false,
    logonuserid: 'user@acme.com',
    logonpwd: 'secret',
    _appSource: 'all',
    appid: ['app-a'],
    includesheetpart: '1',
    excludeSheetStatus: [],
    excludeSheetTag: '',
    excludeSheetNumber: '',
    excludeSheetTitle: '',
    blurSheetStatus: [],
    blurSheetTag: '',
    blurSheetNumber: '',
    blurSheetTitle: '',
    blurFactor: '5',
    _filtering: false,
    _advanced: false,
    _review: 'cancel',
    ...overrides,
});

/** The apps in each collection. `app-c` is in two of them. */
const APPS_IN = {
    'coll-1': [{ id: 'app-c', name: 'HR' }],
    'coll-2': [
        { id: 'app-c', name: 'HR' },
        { id: 'app-d', name: 'Payroll' },
    ],
    'coll-3': [],
};

beforeEach(() => {
    jest.clearAllMocks();
    qscloudTestConnection.mockResolvedValue({ user: 'someone' });
    listApps.mockResolvedValue([
        { id: 'app-a', name: 'Finance' },
        { id: 'app-b', name: 'Sales' },
    ]);
    listAppsByCollections.mockImplementation(async (_saas, ids) =>
        ids.map((id) => ({ id, apps: APPS_IN[id] }))
    );
    listCollections.mockResolvedValue([
        { id: 'coll-1', name: 'Finance', itemCount: 4 },
        { id: 'coll-2', name: 'Sales', itemCount: 2 },
        { id: 'coll-3', name: 'Archive', itemCount: 0 },
    ]);
});

describe('the connection probe', () => {
    test('runs as soon as the API key is given, not after every other question', async () => {
        // The single biggest difference from the plain CLI, where a bad key is
        // discovered only once the run starts - after 25 flags have been typed.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const askedBeforeProbe = runtime.asked
            .slice(0, runtime.asked.findIndex((a) => a.key === 'apikey') + 1)
            .map((a) => a.key);

        expect(qscloudTestConnection).toHaveBeenCalledTimes(1);
        expect(askedBeforeProbe).toEqual(['tenanturl', 'apikey']);
    });

    test('re-asks the API key when the tenant rejects it', async () => {
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        const runtime = scriptedRuntime(baseAnswers({ apikey: ['wrong-key', 'a-real-key'] }));

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.filter((a) => a.key === 'apikey')).toHaveLength(2);
        expect(runtime.output()).toContain('401 Unauthorized');
    });

    test('reports the failure where the credential was typed', async () => {
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        const runtime = scriptedRuntime(baseAnswers({ apikey: ['wrong-key', 'a-real-key'] }));

        await runInteractive({ path: PATH, runtime });

        // Nothing beyond the credentials was asked before the complaint.
        const asked = runtime.asked.map((a) => a.key);
        expect(asked.indexOf('_appSource')).toBeGreaterThan(asked.lastIndexOf('apikey'));
    });
});

describe('an API key supplied before the wizard starts', () => {
    // Issue #897, the Cloud half. A key is a property of the environment, so it
    // stays answered once supplied - but skipping the question was skipping the
    // connection test with it, and a key revoked since the .env file was written
    // failed only once the run started.

    /**
     * What a run needs when the API key is supplied rather than asked for.
     *
     * @param {object} [overrides] - Answers to replace or add.
     *
     * @returns {object} Answers for the scripted runtime, with no API key queued.
     */
    const withoutKey = (overrides = {}) => {
        const answers = baseAnswers(overrides);
        delete answers.apikey;

        return answers;
    };

    test('is tested rather than trusted, without being asked about', async () => {
        const runtime = scriptedRuntime(withoutKey());

        await runInteractive({ path: PATH, presetOptions: { apikey: 'from-dot-env' }, runtime });

        expect(qscloudTestConnection).toHaveBeenCalledTimes(1);
        expect(runtime.asked.map((a) => a.key)).not.toContain('apikey');
    });

    test('still leaves the pickers a connected tenant to list from', async () => {
        // The probe is what stashes the client. This is what makes the lazy
        // `tenantClient` helper the app-selection work needed unnecessary: with
        // the key checked, the pickers have a client the ordinary way.
        const runtime = scriptedRuntime(withoutKey());

        await runInteractive({ path: PATH, presetOptions: { apikey: 'from-dot-env' }, runtime });

        const picker = runtime.asked.find((a) => a.key === 'appid');

        expect(listApps).toHaveBeenCalledTimes(1);
        expect(picker.choices.map((choice) => choice.value)).toEqual(['app-a', 'app-b']);
    });

    test('becomes a question when the tenant rejects it', async () => {
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        // The promoted question needs an answer queued: it is asked after all.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { apikey: 'revoked-key' },
            presetSources: { apikey: 'env' },
            runtime,
        });

        const asked = runtime.asked.filter((a) => a.key === 'apikey');

        expect(asked).toHaveLength(1);
        expect(runtime.output()).toContain('--apikey (from BSI_QSCLOUD_CST_APIKEY)');
        expect(runtime.output()).toContain('401 Unauthorized');
    });

    test('is not pre-filled, because a secret prompt cannot offer one', async () => {
        // This used to assert `default` was the supplied key, which was true of
        // the config the driver built and false of anything the operator would
        // see: `@inquirer/password` accepts message, mask, validate and theme,
        // and never reads `default`. Asserting our own output rather than the
        // library's contract is exactly what let the --qrsport bug live (#1050),
        // so this pins the contract instead.
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { apikey: 'revoked-key' },
            runtime,
        });

        const asked = runtime.asked.find((a) => a.key === 'apikey');

        expect(asked.type).toBe('password');
        expect(asked.default).toBeUndefined();
    });

    test('says so when the check passes, so a pause on the network is explained', async () => {
        const runtime = scriptedRuntime(withoutKey());

        await runInteractive({
            path: PATH,
            presetOptions: { apikey: 'from-dot-env' },
            presetSources: { apikey: 'env' },
            runtime,
        });

        expect(runtime.output()).toContain('--apikey (from BSI_QSCLOUD_CST_APIKEY) checked');
    });

    test('is tested before the first question when the tenant url was supplied too', async () => {
        // The QSEoW twin of checking a supplied content library up front: with
        // both halves of the connection in .env, a revoked key is reported before
        // the operator answers anything.
        let askedWhenProbed;
        qscloudTestConnection.mockImplementation(async () => {
            askedWhenProbed = runtime.asked.map((entry) => entry.key);

            return { user: 'someone' };
        });

        const answers = baseAnswers();
        delete answers.tenanturl;
        delete answers.apikey;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { tenanturl: 'acme.eu.qlikcloud.com', apikey: 'from-dot-env' },
            runtime,
        });

        expect(askedWhenProbed).toEqual([]);
        expect(runtime.output()).toContain('Checking what you supplied');
    });

    test('is tested in place when the tenant url still has to be asked', async () => {
        let askedWhenProbed;
        qscloudTestConnection.mockImplementation(async () => {
            askedWhenProbed = runtime.asked.map((entry) => entry.key);

            return { user: 'someone' };
        });

        const runtime = scriptedRuntime(withoutKey());

        await runInteractive({ path: PATH, presetOptions: { apikey: 'from-dot-env' }, runtime });

        expect(askedWhenProbed).toContain('tenanturl');
        expect(runtime.output()).not.toContain('Checking what you supplied');
    });

    test('reports the tenant url as well as the key, on a line each', async () => {
        // The QSEoW twin of the certificate pair: the connection test proves the
        // url as surely as the key, so a passing check says both.
        const answers = baseAnswers();
        delete answers.tenanturl;
        delete answers.apikey;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { tenanturl: 'acme.eu.qlikcloud.com', apikey: 'from-dot-env' },
            presetSources: { tenanturl: 'env', apikey: 'env' },
            runtime,
        });

        const lines = runtime
            .output()
            .split('\n')
            .filter((text) => text.includes(' checked'));

        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('--tenanturl (from BSI_QSCLOUD_CST_TENANTURL) checked');
        expect(lines[1]).toContain('--apikey (from BSI_QSCLOUD_CST_APIKEY) checked');
    });

    test('names the other values the check reads, because one may be the real cause', async () => {
        // The QSEoW twin of this: a wrong tenant URL fails the key check just as
        // a revoked key does, and re-typing the key can never fix it.
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        const answers = baseAnswers();
        delete answers.tenanturl;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { apikey: 'revoked-key', tenanturl: 'wrong.eu.qlikcloud.com' },
            runtime,
        });

        expect(runtime.output()).toContain('This check also uses these values you supplied');
        expect(runtime.output()).toContain('--tenanturl');
    });

    test('the corrected answer is what the run uses', async () => {
        qscloudTestConnection
            .mockRejectedValueOnce(new Error('401 Unauthorized'))
            .mockResolvedValue({ user: 'someone' });

        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({
            path: PATH,
            presetOptions: { apikey: 'revoked-key' },
            runtime,
        });

        expect(qscloudCreateThumbnails.mock.calls[0][0].apikey).toBe('a-real-key');
    });
});

describe('choosing which apps to update', () => {
    test('offers the apps the tenant actually has', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(listApps).toHaveBeenCalledTimes(1);
        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question.choices.map((c) => c.value)).toEqual(['app-a', 'app-b']);
    });

    test('labels every app with its id, marked as an id', async () => {
        // App names are not unique - duplicates exist on real servers - so the
        // name alone is ambiguous to whoever is choosing.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question.choices[0].name).toBe('Finance  (id: app-a)');
    });

    test('reports what a collection holds instead of a list that cannot narrow', async () => {
        // The collection reaches the worker as well, and the two are additive,
        // so unticking an app in a list of its apps never removed it from the
        // run. Saying how many it holds is the honest version of that.
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', collectionid: ['coll-1'] })
        );

        await runInteractive({ path: PATH, runtime });

        expect(listAppsByCollections).toHaveBeenCalledWith(expect.anything(), ['coll-1']);
        expect(listApps).not.toHaveBeenCalled();
        expect(runtime.asked.map((a) => a.key)).not.toContain('appid');
        expect(runtime.output()).toContain(
            "1 app(s) are in collection 'coll-1' and will be updated."
        );
    });

    test('shows how many items a collection holds, so an empty one is visible', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', collectionid: ['coll-1'] })
        );

        await runInteractive({ path: PATH, runtime });

        const question = runtime.asked.find((a) => a.key === 'collectionid');
        expect(question.choices[0].name).toBe('Finance  (4 items)');
    });

    test('re-asks a collection that holds no apps, rather than running over nothing', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', collectionid: ['coll-3'] })
        );

        // A checkbox takes one scripted answer, so asking again is what ends the script.
        await expect(runInteractive({ path: PATH, runtime })).rejects.toThrow(
            '"collectionid" was asked again'
        );

        expect(runtime.output()).toContain("Collection 'coll-3' holds no apps.");
    });

    test('several collections: says what each holds, and how many apps that is in all', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({
                _appSource: 'grouped',
                collectionid: ['coll-1', 'coll-2', 'coll-3'],
                _review: 'run',
            })
        );

        await runInteractive({ path: PATH, runtime });

        const output = runtime.output();
        expect(output).toContain("1 app(s) are in collection 'coll-1' and will be updated.");
        expect(output).toContain("2 app(s) are in collection 'coll-2' and will be updated.");
        expect(output).toContain("Collection 'coll-3' holds no apps.");
        expect(output).toContain('2 app(s) in all, each updated once.');
        expect(qscloudCreateThumbnails.mock.calls[0][0].collectionid).toEqual([
            'coll-1',
            'coll-2',
            'coll-3',
        ]);
    });

    test('ids are typed with commas between them when the list cannot be fetched', async () => {
        listCollections.mockRejectedValue(new Error('403 Forbidden'));
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', collectionid: 'coll-1, coll-2', _review: 'run' })
        );

        await runInteractive({ path: PATH, runtime });

        expect(qscloudCreateThumbnails.mock.calls[0][0].collectionid).toEqual(['coll-1', 'coll-2']);
    });

    test('still lets an app id be typed, without fetching any list', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _appSource: 'typed', appid: 'app-z' }));

        await runInteractive({ path: PATH, runtime });

        expect(listApps).not.toHaveBeenCalled();
        expect(listAppsByCollections).not.toHaveBeenCalled();
    });

    test('does not ask which collection when apps are chosen another way', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((a) => a.key)).not.toContain('collectionid');
    });
});

describe('the static/dynamic classification', () => {
    // QSEoW twin of the same block: PER_RUN_KEYS in spec-ops.js is the one
    // statement of the rule, so both platforms get the same treatment.
    const connection = { tenanturl: 'acme.eu.qlikcloud.com', apikey: 'a-real-key' };

    test('a supplied --includesheetpart is asked again, opening on that value', async () => {
        const runtime = scriptedRuntime(baseAnswers({ includesheetpart: '4' }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, includesheetpart: '2' },
            runtime,
        });

        const question = runtime.asked.find((a) => a.key === 'includesheetpart');
        expect(question).toBeDefined();
        expect(question.default).toBe('2');
    });

    test('a supplied sheet filter is shown even when the filtering gate is declined', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _filtering: false, excludeSheetNumber: '2' })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, excludeSheetNumber: ['7'] },
            runtime,
        });

        const question = runtime.asked.find((a) => a.key === 'excludeSheetNumber');
        expect(question).toBeDefined();
        expect(question.default).toBe('7');
    });

    test('an option describing the environment stays answered', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, imagedir: './img' },
            runtime,
        });

        expect(runtime.asked.map((a) => a.key)).not.toContain('imagedir');
    });
});

describe('the sheet filters', () => {
    test('a status can actually be ticked and submitted', async () => {
        // QSEoW twin of the same block. The fix lives in the shared driver, so
        // both platforms were affected and both are covered: --exclude-sheet-
        // status and --blur-sheet-status are checkboxes over closed value sets,
        // and the prompt validates the selected *choices* rather than their
        // values, so every entry stringified to "[object Object]" and the
        // prompt could not be answered at all.
        const runtime = scriptedRuntime(
            baseAnswers({
                _filtering: true,
                excludeSheetStatus: ['private'],
                blurSheetStatus: ['published'],
                _review: 'run',
            })
        );

        await runInteractive({ path: PATH, runtime });

        expect(qscloudCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({
                excludeSheetStatus: ['private'],
                blurSheetStatus: ['published'],
            })
        );
        // Accepted first time. A rejected answer is re-asked, so a second entry
        // here is what the defect looked like from the operator's seat - the
        // validator message itself never reaches the transcript, so asserting on
        // its text would prove nothing.
        expect(runtime.asked.filter((a) => a.key === 'excludeSheetStatus')).toHaveLength(1);
        expect(runtime.asked.filter((a) => a.key === 'blurSheetStatus')).toHaveLength(1);
    });
});

describe('a selection that would process nothing', () => {
    test('is refused where it was made, not after the run is confirmed', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _appSource: 'typed', appid: ['', 'app-z'] }));

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.filter((a) => a.key === 'appid')).toHaveLength(2);
        expect(runtime.output()).toContain('No apps selected');
        expect(qscloudCreateThumbnails).not.toHaveBeenCalled();
    });

    test('is allowed when a collection is carrying the selection instead', async () => {
        // The run is the union of the two, so naming no apps is fine as long as
        // the collection holds some.
        const runtime = scriptedRuntime(
            baseAnswers({ collectionid: ['coll-1'], appid: [], _review: 'run' })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { collectionid: ['coll-1'] },
            runtime,
        });

        expect(runtime.asked.filter((a) => a.key === 'appid')).toHaveLength(1);
        expect(qscloudCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ collectionid: ['coll-1'] })
        );
    });
});

describe('an app id supplied before the wizard starts', () => {
    // QSEoW twin of the same block: an id in a .env file used to remove the app
    // question but leave the question that leads to it, so the wizard asked how
    // apps should be chosen and then never showed a list.
    const supplied = {
        tenanturl: 'acme.eu.qlikcloud.com',
        apikey: 'a-real-key',
        appid: ['app-b'],
    };

    test('still gets the picker, with the supplied app ticked and listed first', async () => {
        // First, not merely ticked: a ticked row below the fold of a long list
        // is the same as no choice at all.
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'] }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question).toBeDefined();
        expect(question.choices).toEqual([
            expect.objectContaining({ value: 'app-b', checked: true }),
            expect.objectContaining({ value: 'app-a', checked: false }),
        ]);
    });

    test('says a supplied app the tenant no longer has is not in the list', async () => {
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'] }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...supplied, appid: ['app-gone'] },
            runtime,
        });

        expect(runtime.output()).toContain('app-gone - supplied, but no longer on the server');
    });

    test('is announced as asked again rather than as skipped', async () => {
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'] }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(runtime.output()).toContain('so you can change it for this run: --appid');
        expect(runtime.output()).not.toMatch(/not asked about again:[^\n]*--appid/);
    });

    test('opens the typed question on the supplied id', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _appSource: 'typed', appid: 'app-z' }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(runtime.asked.find((a) => a.key === 'appid').default).toBe('app-b');
    });

    test('the picked apps win over the supplied ones', async () => {
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'], _review: 'run' }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(qscloudCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ appid: ['app-a'] })
        );
    });
});

describe('a collection supplied before the wizard starts', () => {
    // QSEoW twin of the same block. A collection is a second way of naming
    // apps, not an alternative to naming them, so a supplied one applies
    // whichever route is taken - and asking about it only on the collection
    // route let it add apps the operator was never shown.
    const supplied = {
        tenanturl: 'acme.eu.qlikcloud.com',
        apikey: 'a-real-key',
        collectionid: ['coll-1'],
    };

    test('is asked about on the all-apps route too, opening on the supplied one', async () => {
        const runtime = scriptedRuntime(baseAnswers({ collectionid: ['coll-1'] }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        const question = runtime.asked.find((a) => a.key === 'collectionid');
        expect(question).toBeDefined();
        expect(question.choices.map(({ value, checked }) => [value, checked])).toEqual([
            ['coll-1', true],
            ['coll-2', false],
            ['coll-3', false],
        ]);
    });

    test('the supplied ones come first, and one that is gone is said, not dropped', async () => {
        const runtime = scriptedRuntime(baseAnswers({ collectionid: ['coll-3', 'coll-2'] }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...supplied, collectionid: ['coll-3', 'gone', 'coll-2'] },
            runtime,
        });

        const { choices } = runtime.asked.find((a) => a.key === 'collectionid');
        expect(choices.map(({ value, checked }) => [value, checked])).toEqual([
            ['coll-3', true],
            ['coll-2', true],
            ['coll-1', false],
        ]);
        expect(runtime.output()).toContain(
            'gone - supplied, but no longer on the tenant, so not listed below.'
        );
    });

    test('choosing none stops the collection apps being added to the run', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ collectionid: [], appid: ['app-a'], _review: 'run' })
        );

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        // No collection is nothing to put on the command line, so the bag
        // carries exactly what the plain CLI produces when none is given: the
        // run covers the picked app and nothing else.
        const bag = qscloudCreateThumbnails.mock.calls[0][0];
        expect(bag.appid).toEqual(['app-a']);
        expect(bag.collectionid).toBe('');
    });

    test('keeping it still adds the collection apps, as the CLI does', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ collectionid: ['coll-1'], appid: ['app-a'], _review: 'run' })
        );

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(qscloudCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ appid: ['app-a'], collectionid: ['coll-1'] })
        );
    });

    test('a collection that was never supplied is still only asked on its own route', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((a) => a.key)).not.toContain('collectionid');
    });
});

describe('progressive disclosure', () => {
    test('declining advanced options keeps the conversation short', async () => {
        // The lever that matters. This command declares 25 options; a flat list
        // of 25 questions is the problem no amount of styling fixes.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.filter((a) => a.key !== '_review').map((a) => a.key);

        // Pinned exactly rather than as a count, so a new option quietly
        // joining the default path shows up here as a diff and has to be
        // classified - gated, or deliberately part of the short conversation.
        expect(asked).toEqual([
            // Connection
            'tenanturl',
            'apikey',
            'skipLogin',
            'logonuserid',
            'logonpwd',
            // Apps
            '_appSource',
            'appid',
            // Sheets
            'includesheetpart',
            // The two gates, both declined
            '_filtering',
            '_advanced',
        ]);
    });

    test('accepting advanced options asks for them', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({
                _advanced: true,
                loglevel: 'info',
                schemaversion: '12.612.0',
                pagewait: '5',
                imagedir: './img',
                captureOverviewAfter: true,
                browser: 'chrome',
                browserVersion: 'recommended',
                browserPageTimeout: '90',
                browserCacheDir: '',
                browserExecutablePath: '',
                browserGpu: false,
                headless: true,
            })
        );

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((a) => a.key)).toContain('schemaversion');
        expect(runtime.asked.map((a) => a.key)).toContain('browserPageTimeout');
        // Behind the advanced gate rather than in the main flow: most runs never name a
        // browser cache directory, and an unplaced key would be asked last and ungated.
        expect(runtime.asked.map((a) => a.key)).toContain('browserCacheDir');
        expect(runtime.asked.map((a) => a.key)).toContain('browserExecutablePath');
        // Likewise --browser-gpu (issue #1235): only sheets with WebGL charts need it.
        expect(runtime.asked.map((a) => a.key)).toContain('browserGpu');
        // As a question the operator can answer, not the option's help text.
        expect(runtime.asked.find((a) => a.key === 'browserGpu').message).toBe(
            'Do any sheets have charts drawn with WebGL, such as the Network.qs extension?'
        );
    });

    test('never asks for the log level up front', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked[0].key).toBe('tenanturl');
    });
});

describe('the run itself', () => {
    test('cancelling runs nothing', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(qscloudCreateThumbnails).not.toHaveBeenCalled();
    });

    test('confirming calls the worker with a Commander-shaped bag', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({ path: PATH, runtime });

        expect(qscloudCreateThumbnails).toHaveBeenCalledTimes(1);
        const options = qscloudCreateThumbnails.mock.calls[0][0];
        expect(options.tenanturl).toBe('acme.eu.qlikcloud.com');
        expect(options.appid).toEqual(['app-a']);
        // Synthetic questions must never reach the worker.
        expect(options._appSource).toBeUndefined();
        expect(options._advanced).toBeUndefined();
    });

    // The wizard is a third way into the same option, and it does not go through
    // Commander's own argv parsing - `answersToOptions` builds an argv from the
    // answers and hands it to `parseOptions()`, which is what makes the option's
    // `argParser` apply here too. Issue #1148 was reported from a run whose value
    // came from `.env` by way of this path.
    test('a pasted tenant url reaches the worker as a bare host', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ tenanturl: 'https://acme.eu.qlikcloud.com/', _review: 'run' })
        );

        await runInteractive({ path: PATH, runtime });

        expect(qscloudCreateThumbnails).toHaveBeenCalledTimes(1);
        expect(qscloudCreateThumbnails.mock.calls[0][0].tenanturl).toBe('acme.eu.qlikcloud.com');
    });

    // Not only the worker: the connection probe runs mid-conversation on the answer
    // as stored, and `QlikSaas` tests for a lower-case scheme before prepending one.
    // A probe handed the raw `HTTPS://…` built `https://HTTPS://…` and failed under
    // the API-key prompt - for a value the CLI accepts. The driver now stores the
    // parsed value, so everything that reads the answer sees what the run will see.
    test('the connection probe, the review and the echoed line all see the bare host', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ tenanturl: 'HTTPS://acme.eu.qlikcloud.com/', _review: 'run' })
        );

        await runInteractive({ path: PATH, runtime });

        expect(QlikSaas).toHaveBeenCalledWith(
            expect.objectContaining({ url: 'acme.eu.qlikcloud.com' })
        );
        expect(runtime.output()).toContain('--tenanturl acme.eu.qlikcloud.com');
        expect(runtime.output()).not.toContain('HTTPS://');
    });

    test('never prints the API key', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({ path: PATH, runtime });

        expect(runtime.output()).not.toContain('a-real-key');
    });
});

describe('the labels', () => {
    test('an app label carries the full id, never truncated', () => {
        const id = 'a1b2c3d4-1111-2222-3333-444455556666';

        expect(labelForApp({ id, name: 'Finance' })).toBe(`Finance  (id: ${id})`);
    });

    test('two apps sharing a name stay distinguishable', () => {
        const first = labelForApp({ id: 'app-a', name: 'Performance review' });
        const second = labelForApp({ id: 'app-b', name: 'Performance review' });

        expect(first).not.toBe(second);
    });

    test('a collection with no items says so', () => {
        expect(labelForCollection({ name: 'Empty', itemCount: 0 })).toBe('Empty  (0 items)');
    });
});

describe('--skip-login in the wizard', () => {
    /**
     * Answers for a run whose browser is signed in without a login page.
     *
     * @returns {object} Answers with no logon credentials queued.
     */
    const skipLoginAnswers = () => {
        const answers = baseAnswers({ skipLogin: true });
        delete answers.logonuserid;
        delete answers.logonpwd;
        return answers;
    };

    test('asks no logon questions once the operator says there is no login page', async () => {
        // The scripted runtime throws for a question with no queued answer, so a logon question
        // asked anyway fails this test rather than passing silently.
        const runtime = scriptedRuntime(skipLoginAnswers());

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.map((entry) => entry.key);
        expect(asked).toContain('skipLogin');
        expect(asked).not.toContain('logonuserid');
        expect(asked).not.toContain('logonpwd');
    });

    test('hands the run skipLogin and no credentials', async () => {
        const runtime = scriptedRuntime({ ...skipLoginAnswers(), _review: 'run' });

        await runInteractive({ path: PATH, runtime });

        const bag = qscloudCreateThumbnails.mock.calls[0][0];
        expect(bag.skipLogin).toBe(true);
        expect(bag).not.toHaveProperty('logonuserid');
        expect(bag).not.toHaveProperty('logonpwd');
    });

    test('refuses a yes at the question while logon values are already set', async () => {
        // Left in .env from earlier runs that signed in with a password, they are not questions,
        // so a yes would hide nothing and still pass them to the run - which refuses them only
        // after every other answer and the confirmation (issue #1198). Said where the decision is
        // made instead, in the QSEoW wizard's words.
        const supplied = { logonuserid: 'user@acme.com', logonpwd: 'pass word' };
        const runtime = scriptedRuntime(baseAnswers({ skipLogin: [true, false], _review: 'run' }));

        await runInteractive({
            path: PATH,
            presetOptions: supplied,
            presetSources: { logonuserid: 'env', logonpwd: 'env' },
            runtime,
        });

        expect(runtime.asked.filter((entry) => entry.key === 'skipLogin')).toHaveLength(2);
        expect(runtime.output()).toContain(
            '--logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are already set, and the run refuses logon credentials alongside --skip-login. Answer no, or remove them - from the command line, the environment and any .env file - and start again.'
        );
        expect(runtime.output()).not.toContain('pass word');
        expect(qscloudCreateThumbnails.mock.calls[0][0].skipLogin).toBe(false);
    });

    test('refuses it just the same for credentials typed on the command line', async () => {
        // `bsi qscloud create-sheet-thumbnails --logonuserid ... --logonpwd ... -i`: parsed by the
        // real command, and handed over the way launchInteractive hands it over. The action is
        // replaced so that parsing does not start the wizard itself, and the command's variables
        // are set aside so that a developer's own shell cannot add to what the parse supplies.
        const command = buildCloudCreateSheetThumbnailsCommand().action(() => {});
        const ownVariables = Object.keys(process.env).filter((name) =>
            name.startsWith('BSI_QSCLOUD_CST_')
        );
        const setAside = Object.fromEntries(ownVariables.map((name) => [name, process.env[name]]));
        ownVariables.forEach((name) => delete process.env[name]);
        try {
            command.parse(
                [
                    '--tenanturl',
                    'acme.eu.qlikcloud.com',
                    '--apikey',
                    'a-real-key',
                    '--logonuserid',
                    'user@acme.com',
                    '--logonpwd',
                    'pass word',
                ],
                { from: 'user' }
            );
        } finally {
            Object.assign(process.env, setAside);
        }
        const runtime = scriptedRuntime(baseAnswers({ skipLogin: [true, false], _review: 'run' }));

        await runInteractive({
            path: PATH,
            command,
            presetOptions: presetOptionsFrom(command),
            presetSources: presetSourcesFrom(command),
            runtime,
        });

        expect(presetSourcesFrom(command)).toMatchObject({ logonuserid: 'cli', logonpwd: 'cli' });
        expect(runtime.asked.filter((entry) => entry.key === 'skipLogin')).toHaveLength(2);
        expect(runtime.output()).toContain(
            '--logonuserid (BSI_QSCLOUD_CST_LOGON_USER_ID), --logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) are already set'
        );
        expect(runtime.output()).not.toContain('pass word');
        expect(qscloudCreateThumbnails.mock.calls[0][0].skipLogin).toBe(false);
    });

    test('checks a supplied --skip-login against supplied credentials before the first question', async () => {
        // A .env that sets BSI_QSCLOUD_CST_SKIP_LOGIN=true beside the logon variables: nothing
        // would ask the question, so the supplied value is checked up front, and the question is
        // asked after all when the check refuses it.
        const supplied = { skipLogin: true, logonuserid: 'user@acme.com', logonpwd: 'secret' };
        const runtime = scriptedRuntime(baseAnswers({ skipLogin: false, _review: 'run' }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(runtime.asked[0].key).toBe('skipLogin');
        expect(runtime.output()).toContain(
            'the run refuses logon credentials alongside --skip-login'
        );
        expect(qscloudCreateThumbnails.mock.calls[0][0].skipLogin).toBe(false);
    });

    test('names only the credential that is set, in the singular', async () => {
        const runtime = scriptedRuntime(baseAnswers({ skipLogin: [true, false] }));

        await runInteractive({ path: PATH, presetOptions: { logonpwd: 'secret' }, runtime });

        expect(runtime.output()).toContain(
            '--logonpwd (BSI_QSCLOUD_CST_LOGON_PWD) is already set, and the run'
        );
        expect(runtime.output()).toContain(
            'remove it - from the command line, the environment and any .env file - and start again.'
        );
    });

    test('a blank supplied value does not count as set', async () => {
        // A bare BSI_QSCLOUD_CST_LOGON_PWD= line means unset, for the run as well.
        const answers = baseAnswers({ skipLogin: true, _review: 'run' });
        delete answers.logonuserid;
        delete answers.logonpwd;
        const runtime = scriptedRuntime(answers);

        await runInteractive({ path: PATH, presetOptions: { logonpwd: '' }, runtime });

        expect(runtime.asked.filter((entry) => entry.key === 'skipLogin')).toHaveLength(1);
        expect(qscloudCreateThumbnails.mock.calls[0][0].skipLogin).toBe(true);
    });

    test('still requires a password when there is a login page', async () => {
        // Not mandatory to Commander any more, so the wizard has to say so itself: a blank
        // answer is refused and the question asked again, rather than reaching the run.
        const runtime = scriptedRuntime(baseAnswers({ logonpwd: ['', 'secret'] }));

        await runInteractive({ path: PATH, runtime });

        const attempts = runtime.asked.filter((entry) => entry.key === 'logonpwd');
        expect(attempts).toHaveLength(2);
    });
});

describe('the exit code of a wizard run (issue #1090)', () => {
    // Driven through runCommand, as `-i` and the `interactive` menu both are, so what is asserted
    // is the code the process exits with - not the wizard's return value.
    let originalExitCode;

    beforeEach(() => {
        originalExitCode = process.exitCode;
        process.exitCode = undefined;
    });

    afterEach(() => {
        process.exitCode = originalExitCode;
    });

    const runThroughCommand = async (outcome) => {
        qscloudCreateThumbnails.mockResolvedValueOnce(outcome);
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runCommand('CLOUD MAIN 3', () => runInteractive({ path: PATH, runtime }));

        return runtime;
    };

    test('some apps failed: exit 2, and the closing line does not say Done', async () => {
        const runtime = await runThroughCommand(
            createRunOutcome({ selected: 2, attempted: 2, failed: 1 })
        );

        expect(qscloudCreateThumbnails).toHaveBeenCalledTimes(1);
        expect(process.exitCode).toBe(2);
        expect(runtime.output()).toContain('The run reported a failure');
    });

    test('every app failed: exit 1', async () => {
        await runThroughCommand(createRunOutcome({ selected: 1, attempted: 1, failed: 1 }));

        expect(process.exitCode).toBe(1);
    });

    test('every app processed: exit 0, and Done', async () => {
        const runtime = await runThroughCommand(
            createRunOutcome({ selected: 2, attempted: 2, failed: 0 })
        );

        expect(process.exitCode).toBeUndefined();
        expect(runtime.output()).toContain('Done');
    });
});
