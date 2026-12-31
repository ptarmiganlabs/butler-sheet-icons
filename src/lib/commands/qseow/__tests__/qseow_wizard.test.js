import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

// QSEoW twin of qscloud_wizard.test.js. Same shape of conversation, different
// things that can be wrong first: QSEoW authenticates with certificate files on
// disk, so a bad path is the first failure an operator can hit.

const qseowVerifyCertificatesExist = jest.fn();
const qseowVerifyContentLibraryExists = jest.fn();
const listAppsByTag = jest.fn();
const listAllApps = jest.fn();
const qseowCreateThumbnails = jest.fn().mockResolvedValue(true);

jest.unstable_mockModule('../../../qseow/qseow-certificates.js', () => ({
    qseowVerifyCertificatesExist,
}));
jest.unstable_mockModule('../../../qseow/qseow-contentlibrary.js', () => ({
    qseowVerifyContentLibraryExists,
}));
jest.unstable_mockModule('../../../qseow/qseow-app-lookup.js', () => ({
    listAppsByTag,
    listAllApps,
}));
jest.unstable_mockModule('../../../qseow/qseow-create-thumbnails.js', () => ({
    qseowCreateThumbnails,
}));

// The real check of which tags exist, against a repository that has these.
let existingTags;
jest.unstable_mockModule('../../../qseow/qseow-qrs.js', () => ({
    setupQseowQrsConnection: jest.fn(() => ({})),
}));
jest.unstable_mockModule('../../../qseow/qrs-client.js', () => ({
    QrsClient: jest.fn(() => ({
        Get: async (url) => {
            const [, name] = /\(name eq '(.*)'\)$/.exec(decodeURIComponent(url));

            return { statusCode: 200, body: { value: existingTags.includes(name) ? 1 : 0 } };
        },
    })),
}));

const { runInteractive } = await import('../../../interactive/index.js');
const { scriptedRuntime } = await import('../../../interactive/test-helpers/scripted-runtime.js');
const { labelForApp } = await import('../create-sheet-thumbnails.interactive.js');
const { runCommand } = await import('../../run-command.js');
const { createRunOutcome } = await import('../../../util/run-outcome.js');

const PATH = 'qseow create-sheet-thumbnails';

/**
 * The answers a run needs when both gates are declined.
 *
 * @param {object} [overrides] - Answers to replace or add.
 *
 * @returns {object} Answers for the scripted runtime.
 */
const baseAnswers = (overrides = {}) => ({
    host: 'sense.acme.com',
    certfile: './cert/client.pem',
    certkeyfile: './cert/client_key.pem',
    apiuserdir: 'INTERNAL',
    apiuserid: 'sa_api',
    skipLogin: false,
    loginMethod: 'form',
    logonuserdir: 'ACME',
    logonuserid: 'goran',
    logonpwd: 'a-password',
    _appSource: 'all',
    appid: ['app-a'],
    contentlibrary: 'Butler sheet thumbnails',
    includesheetpart: '1',
    _filtering: false,
    _advanced: false,
    _review: 'cancel',
    ...overrides,
});

beforeEach(() => {
    jest.clearAllMocks();
    qseowVerifyCertificatesExist.mockResolvedValue(true);
    qseowVerifyContentLibraryExists.mockResolvedValue(true);
    listAllApps.mockResolvedValue([
        { id: 'app-a', name: 'Finance', tags: ['Monthly'] },
        { id: 'app-b', name: 'Sales', tags: [] },
        { id: 'app-c', name: 'Tagged', tags: ['BSI', 'Monthly'] },
    ]);
    existingTags = ['BSI', 'Monthly', 'Unused'];
    listAppsByTag.mockImplementation(async ({ qliksensetag }) =>
        (await listAllApps())
            .filter((app) => app.tags.includes(qliksensetag))
            .map(({ id, name }) => ({ id, name }))
    );
});

describe('the certificate probe', () => {
    test('checks the files as soon as both paths are given', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.map((a) => a.key);
        expect(qseowVerifyCertificatesExist).toHaveBeenCalledTimes(1);
        // Nothing beyond the two paths was asked before the check.
        expect(asked.slice(0, 3)).toEqual(['host', 'certfile', 'certkeyfile']);
    });

    test('re-asks the key file when the certificates are not found', async () => {
        qseowVerifyCertificatesExist.mockResolvedValueOnce(false).mockResolvedValue(true);

        const runtime = scriptedRuntime(
            baseAnswers({ certkeyfile: ['./wrong.pem', './cert/client_key.pem'] })
        );

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.filter((a) => a.key === 'certkeyfile')).toHaveLength(2);
        expect(runtime.output()).toContain('Certificate file(s) not found');
    });

    test('reports it before the credentials are asked for', async () => {
        // The point of probing here: today this failure surfaces after every one
        // of the command's 36 options has been supplied.
        qseowVerifyCertificatesExist.mockResolvedValueOnce(false).mockResolvedValue(true);

        const runtime = scriptedRuntime(
            baseAnswers({ certkeyfile: ['./wrong.pem', './cert/client_key.pem'] })
        );

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.map((a) => a.key);
        expect(asked.indexOf('logonpwd')).toBeGreaterThan(asked.lastIndexOf('certkeyfile'));
    });
});

describe('the content library probe', () => {
    test('re-asks when the library does not exist on the server', async () => {
        // A missing content library aborts the run only after every screenshot
        // has already been taken.
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        const runtime = scriptedRuntime(
            baseAnswers({ contentlibrary: ['Nope', 'Butler sheet thumbnails'] })
        );

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.filter((a) => a.key === 'contentlibrary')).toHaveLength(2);
        expect(runtime.output()).toContain("Content library 'Nope' does not exist");
    });
});

describe('a value supplied before the wizard starts, carrying a probe', () => {
    // Issue #897. A content library or a certificate path is a property of the
    // environment, so it stays answered once supplied - but skipping the question
    // was skipping its check with it, and a `.env` naming a library that has since
    // been deleted failed only after every other question had been answered.

    /**
     * What a run needs when the content library is supplied rather than asked for.
     *
     * @param {object} [overrides] - Answers to replace or add.
     *
     * @returns {object} Answers for the scripted runtime, with no content library queued.
     */
    const withoutLibrary = (overrides = {}) => {
        const answers = baseAnswers(overrides);
        delete answers.contentlibrary;

        return answers;
    };

    test('is checked rather than trusted, without being asked about', async () => {
        const runtime = scriptedRuntime(withoutLibrary());

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'From dot env' },
            runtime,
        });

        expect(qseowVerifyContentLibraryExists).toHaveBeenCalledTimes(1);
        expect(runtime.asked.map((a) => a.key)).not.toContain('contentlibrary');
    });

    test('is checked before the first question when its inputs were supplied too', async () => {
        // The saved-.env case: everything the QRS connection needs is in the
        // file, so a library that no longer exists can be reported before the
        // operator answers anything - rather than after the app picker has
        // fetched and listed several hundred apps.
        let askedWhenProbed;
        qseowVerifyContentLibraryExists.mockImplementation(async () => {
            askedWhenProbed = runtime.asked.map((entry) => entry.key);

            return true;
        });

        const answers = baseAnswers();
        const preset = {};
        for (const key of [
            'host',
            'certfile',
            'certkeyfile',
            'apiuserdir',
            'apiuserid',
            'contentlibrary',
        ]) {
            preset[key] = answers[key];
            delete answers[key];
        }

        const runtime = scriptedRuntime(answers);

        await runInteractive({ path: PATH, presetOptions: preset, runtime });

        expect(askedWhenProbed).toEqual([]);
        expect(runtime.output()).toContain('Checking what you supplied');
    });

    test('is checked in place when one of its inputs still has to be asked', async () => {
        // The objection that ruled out an unconditional up-front pass: this probe
        // opens a QRS connection built from the host, so with the host still to
        // come it has to wait for its own position in the conversation.
        let askedWhenProbed;
        qseowVerifyContentLibraryExists.mockImplementation(async () => {
            askedWhenProbed = runtime.asked.map((entry) => entry.key);

            return true;
        });

        const runtime = scriptedRuntime(withoutLibrary());

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'From dot env' },
            runtime,
        });

        expect(askedWhenProbed).toContain('host');
        expect(runtime.output()).not.toContain('Checking what you supplied');
    });

    test('is checked only once everything the check reads has been answered', async () => {
        // The reason the check happens here rather than in a pass before the
        // first question: this probe opens a QRS connection built from the host,
        // the certificates and the credentials, none of which a .env supplying
        // only the library name has provided.
        const runtime = scriptedRuntime(withoutLibrary());

        // Snapshotted at call time, not read from `mock.calls` afterwards: the
        // driver hands the probe the live answers object and keeps filling it in,
        // so inspecting it after the run shows every later answer too - and the
        // assertion would hold even if these had been answered afterwards, which
        // is the one thing this test exists to rule out.
        let seenByProbe;
        qseowVerifyContentLibraryExists.mockImplementation(async (options) => {
            seenByProbe = { ...options };

            return true;
        });

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'From dot env' },
            runtime,
        });

        expect(seenByProbe.contentlibrary).toBe('From dot env');
        expect(seenByProbe.host).toBe('sense.acme.com');
        expect(seenByProbe.logonpwd).toBe('a-password');
    });

    test('says so when the check passes, so a pause on the network is explained', async () => {
        const runtime = scriptedRuntime(withoutLibrary());

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'From dot env' },
            runtime,
        });

        // One string, not two `toContain`s: '--contentlibrary' appears in the
        // opening banner as well, so asserting the two halves separately would
        // pass even if the confirmation named a different option.
        expect(runtime.output()).toContain('--contentlibrary checked');
    });

    test('becomes a question, opening on the supplied value, when the check fails', async () => {
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        // The promoted question needs an answer queued: it is asked after all.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'Deleted last year' },
            runtime,
        });

        const asked = runtime.asked.filter((a) => a.key === 'contentlibrary');

        expect(asked).toHaveLength(1);
        // Opened on what was supplied, so correcting it is an edit not a retype.
        expect(asked[0].default).toBe('Deleted last year');
        expect(qseowCreateThumbnails).not.toHaveBeenCalled();
    });

    test('the corrected answer is what the run uses', async () => {
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        const runtime = scriptedRuntime(
            baseAnswers({ contentlibrary: 'Butler sheet thumbnails', _review: 'run' })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'Deleted last year' },
            runtime,
        });

        expect(qseowCreateThumbnails.mock.calls[0][0].contentlibrary).toBe(
            'Butler sheet thumbnails'
        );
    });

    test('names the option and the environment variable the value came from', async () => {
        // The value is usually in a .env file nobody has opened in months, so
        // naming the variable is what makes the failure actionable.
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        // The promoted question needs an answer queued: it is asked after all.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'Deleted last year' },
            presetSources: { contentlibrary: 'env' },
            runtime,
        });

        const output = runtime.output();

        expect(output).toContain('--contentlibrary (from BSI_QSEOW_CST_CONTENT_LIBRARY)');
        expect(output).toContain("Content library 'Deleted last year' does not exist");
    });

    test('names the other values the check reads, because one may be the real cause', async () => {
        // A wrong --host is what makes this check fail, and re-typing the library
        // name can never fix it. Without this line the only clue is a message
        // about a value that is perfectly correct.
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        const answers = baseAnswers();
        delete answers.host;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { contentlibrary: 'Deleted last year', host: 'wrong.acme.com' },
            runtime,
        });

        expect(runtime.output()).toContain('This check also uses these values you supplied');
        expect(runtime.output()).toContain('--host');
    });

    test('names only what the check reads, not everything the .env file supplied', async () => {
        // The list exists to narrow the search. Naming every supplied option is
        // two dozen flags on the .env workflow this feature is for, which pushes
        // the actual error off screen and narrows nothing.
        qseowVerifyContentLibraryExists.mockResolvedValueOnce(false).mockResolvedValue(true);

        const answers = baseAnswers();
        delete answers.host;
        delete answers.logonuserid;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: {
                contentlibrary: 'Deleted last year',
                host: 'wrong.acme.com',
                // Supplied, but nothing the content library check reads.
                logonuserid: 'goran',
            },
            runtime,
        });

        const line = runtime
            .output()
            .split('\n')
            .find((text) => text.includes('This check also uses'));

        expect(line).toContain('--host');
        expect(line).not.toContain('--logonuserid');
    });

    test('reports both certificate files, on a line each', async () => {
        // The probe hangs off --certkeyfile only because it is the second of the
        // pair and cannot run before both paths are known. It checks --certfile
        // just as thoroughly, and naming only the key file hid that.
        const answers = baseAnswers();
        delete answers.certfile;
        delete answers.certkeyfile;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: {
                certfile: '/certs/client.pem',
                certkeyfile: '/certs/client_key.pem',
            },
            presetSources: { certfile: 'env', certkeyfile: 'env' },
            runtime,
        });

        const lines = runtime
            .output()
            .split('\n')
            .filter((text) => text.includes(' checked'));

        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('--certfile (from BSI_QSEOW_CST_CERT_FILE) checked');
        expect(lines[1]).toContain('--certkeyfile (from BSI_QSEOW_CST_CERTKEY_FILE) checked');
    });

    test('reports only the covered options that were supplied', async () => {
        // --certfile was typed on screen a moment ago, so confirming it exists
        // tells the operator nothing they did not just do themselves.
        const answers = baseAnswers();
        delete answers.certkeyfile;

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { certkeyfile: '/certs/client_key.pem' },
            runtime,
        });

        const lines = runtime
            .output()
            .split('\n')
            .filter((text) => text.includes(' checked'));

        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('--certkeyfile checked');
    });

    test('checks the certificates supplied for it too', async () => {
        // The other probe on this wizard, and a local one rather than a network
        // one - the twin cases have to behave the same way.
        qseowVerifyCertificatesExist.mockResolvedValueOnce(false).mockResolvedValue(true);

        const answers = baseAnswers({ certkeyfile: './cert/client_key.pem' });

        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { certkeyfile: './moved/client_key.pem' },
            runtime,
        });

        expect(qseowVerifyCertificatesExist).toHaveBeenCalled();
        expect(runtime.output()).toContain('Certificate file(s) not found');
    });
});

describe('choosing which apps to update', () => {
    test('offers every app on the server', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(listAllApps).toHaveBeenCalledTimes(1);
        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question.choices.map((c) => c.value)).toEqual(['app-a', 'app-b', 'app-c']);
    });

    test('labels every app with its id, marked as an id', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question.choices[0].name).toBe('Finance  (id: app-a)');
    });

    test('reports what a tag matches instead of offering a list that cannot narrow', async () => {
        // The tag reaches the worker as well, and the two are additive, so
        // unticking an app in a list of tagged apps never removed it from the
        // run. Saying how many the tag matched is the honest version of that.
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', qliksensetag: ['BSI'] })
        );

        await runInteractive({ path: PATH, runtime });

        expect(listAppsByTag).toHaveBeenCalledTimes(1);
        expect(runtime.asked.map((a) => a.key)).not.toContain('appid');
        expect(runtime.output()).toContain("1 app(s) carry the tag 'BSI' and will be updated.");
    });

    test('lists the tags that apps carry, each with how many apps carry it', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', qliksensetag: ['BSI'] })
        );

        await runInteractive({ path: PATH, runtime });

        // `Unused` is on no app, so it cannot select one.
        const question = runtime.asked.find((a) => a.key === 'qliksensetag');
        expect(question.type).toBe('checkbox');
        expect(question.choices).toEqual([
            { name: 'BSI  (1 app)', value: 'BSI', checked: false },
            { name: 'Monthly  (2 apps)', value: 'Monthly', checked: false },
        ]);
    });

    test('several tags: says what each one selects, and how many apps that is in all', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({
                _appSource: 'grouped',
                qliksensetag: ['BSI', 'Monthly'],
                _review: 'run',
            })
        );

        await runInteractive({ path: PATH, runtime });

        const output = runtime.output();
        expect(output).toContain("1 app(s) carry the tag 'BSI' and will be updated.");
        expect(output).toContain("2 app(s) carry the tag 'Monthly' and will be updated.");
        expect(output).toContain('2 app(s) in all, each updated once.');
        expect(qseowCreateThumbnails.mock.calls[0][0].qliksensetag).toEqual(['BSI', 'Monthly']);
    });

    describe('when the tags cannot be listed', () => {
        /**
         * Runs the wizard with the tag typed instead of picked.
         *
         * @param {string|string[]} typed - The text, or one text for each time it is asked.
         *
         * @returns {Promise<object>} The runtime.
         */
        const typeTags = async (typed) => {
            const listed = await listAllApps();
            listAllApps.mockRejectedValue(new Error('403 Forbidden'));
            listAppsByTag.mockImplementation(async ({ qliksensetag }) =>
                listed.filter((app) => app.tags.includes(qliksensetag))
            );
            const runtime = scriptedRuntime(
                baseAnswers({ _appSource: 'grouped', qliksensetag: typed, _review: 'run' })
            );
            await runInteractive({ path: PATH, runtime });

            return runtime;
        };

        /**
         * The tags the run was started with.
         *
         * @returns {string[]} The value of the option.
         */
        const tagsOfTheRun = () => qseowCreateThumbnails.mock.calls[0][0].qliksensetag;

        test('a list is typed with commas, and the run reads it the same way', async () => {
            const runtime = await typeTags('BSI, Monthly');

            expect(runtime.output()).toContain("1 app(s) carry the tag 'BSI'");
            expect(runtime.output()).toContain("2 app(s) carry the tag 'Monthly'");
            expect(tagsOfTheRun()).toEqual(['BSI, Monthly']);
        });

        test('a tag with a space in it is one tag', async () => {
            existingTags.push('Nightly thumbnails');
            listAllApps.mockResolvedValue([
                { id: 'app-a', name: 'Finance', tags: ['Nightly thumbnails'] },
            ]);

            await typeTags('Nightly thumbnails');

            expect(tagsOfTheRun()).toEqual(['Nightly thumbnails']);
        });

        test('a tag that does not exist is asked about again', async () => {
            const runtime = await typeTags(['nosuchtag', 'BSI']);

            expect(runtime.output()).toContain("There is no tag 'nosuchtag' on the server.");
            expect(tagsOfTheRun()).toEqual(['BSI']);
        });

        test('a tag that no app carries is asked about again', async () => {
            const runtime = await typeTags(['Unused', 'BSI']);

            expect(runtime.output()).toContain("No apps on the server carry the tag 'Unused'.");
            expect(tagsOfTheRun()).toEqual(['BSI']);
        });
    });

    test('a tag with a space, and one with a comma, reach the run unchanged', async () => {
        // The answers become a command line that Commander reads again, so a name that was cut
        // up on the way would be two tags.
        const names = ['Nightly thumbnails', 'Sales, north'];
        existingTags = names;
        listAllApps.mockResolvedValue([{ id: 'app-a', name: 'Finance', tags: names }]);

        for (const picked of [[names[0]], [names[1]], names]) {
            qseowCreateThumbnails.mockClear();
            const runtime = scriptedRuntime(
                baseAnswers({ _appSource: 'grouped', qliksensetag: picked, _review: 'run' })
            );

            await runInteractive({ path: PATH, runtime });

            expect(qseowCreateThumbnails.mock.calls[0][0].qliksensetag).toEqual(picked);
        }
    });

    test('still asks for app ids on the tag route when some were supplied', async () => {
        // Otherwise the banner promises --appid is asked about again and then
        // this route quietly skips it.
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'grouped', qliksensetag: ['BSI'], appid: ['app-a'] })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { appid: ['app-a'] },
            runtime,
        });

        expect(runtime.asked.map((a) => a.key)).toContain('appid');
    });

    test('still lets an app id be typed, without fetching any list', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _appSource: 'typed', appid: 'app-z' }));

        await runInteractive({ path: PATH, runtime });

        expect(listAllApps).not.toHaveBeenCalled();
        expect(listAppsByTag).not.toHaveBeenCalled();
    });

    test('does not ask for a tag when apps are chosen another way', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((a) => a.key)).not.toContain('qliksensetag');
    });
});

describe('the static/dynamic classification', () => {
    // PER_RUN_KEYS in spec-ops.js is the one statement of the rule: an option
    // describing this run is always asked, opening on what was supplied; an
    // option describing this environment stays answered.
    const connection = {
        host: 'sense.acme.com',
        certfile: './cert/client.pem',
        certkeyfile: './cert/client_key.pem',
        apiuserdir: 'INTERNAL',
        apiuserid: 'sa_api',
        logonuserdir: 'ACME',
        logonuserid: 'goran',
        logonpwd: 'a-password',
    };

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
        // Otherwise the worst of both worlds: a filter from a .env file quietly
        // excluding sheets, behind a question answered "no".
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

    test('the other filters stay behind the gate', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _filtering: false, excludeSheetNumber: '2' })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, excludeSheetNumber: ['7'] },
            runtime,
        });

        expect(runtime.asked.map((a) => a.key)).not.toContain('blurSheetNumber');
    });

    test('an option describing the environment stays answered', async () => {
        // --contentlibrary and --imagedir sit outside PER_RUN_KEYS on purpose.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, contentlibrary: 'Butler sheet thumbnails' },
            runtime,
        });

        expect(runtime.asked.map((a) => a.key)).not.toContain('contentlibrary');
        expect(runtime.output()).toContain('not asked about again');
    });

    test('a supplied option inside the advanced block is shown, gate declined or not', async () => {
        // PER_RUN_KEYS promises that moving a key in or out is the whole edit.
        // It only holds if a gated question can see what was supplied: without
        // that, reclassifying --image-dir would have the banner promise it and
        // the advanced gate silently swallow it.
        const runtime = scriptedRuntime(baseAnswers({ _advanced: false, imagedir: './out' }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...connection, imagedir: './from-env' },
            runtime,
        });

        // Static today, so not asked - but the gate no longer hides it, which is
        // what makes the reclassification safe.
        const hidden = runtime.asked.map((a) => a.key);
        expect(hidden).not.toContain('imagedir');
        expect(runtime.output()).toContain('not asked about again');
    });
});

describe('the sheet filters', () => {
    test('a status can actually be ticked and submitted', async () => {
        // --exclude-sheet-status is a checkbox over a closed value set, and the
        // prompt validates the selected *choices* rather than their values. That
        // made every entry stringify to "[object Object]", so ticking `private`
        // was rejected with "Allowed choices are private, published, public" and
        // the operator could not get past the prompt at all.
        const runtime = scriptedRuntime(
            baseAnswers({
                _filtering: true,
                excludeSheetStatus: ['private'],
                excludeSheetTag: '',
                excludeSheetNumber: '',
                excludeSheetTitle: '',
                // Covered too, and not as an empty list: --blur-sheet-status
                // takes a narrower set than --exclude-sheet-status, and an empty
                // list short-circuits validateEntries without calling the
                // option's parser even once.
                blurSheetStatus: ['published'],
                blurSheetTag: '',
                blurSheetNumber: '',
                blurSheetTitle: '',
                blurFactor: '5',
                _review: 'run',
            })
        );

        await runInteractive({ path: PATH, runtime });

        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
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
        expect(qseowCreateThumbnails).not.toHaveBeenCalled();
    });

    test('is allowed when a tag is carrying the selection instead', async () => {
        // The run is the union of the two, so naming no apps is fine as long as
        // the tag names some.
        const runtime = scriptedRuntime(
            baseAnswers({ qliksensetag: ['BSI'], appid: [], _review: 'run' })
        );

        await runInteractive({
            path: PATH,
            presetOptions: { qliksensetag: ['BSI'] },
            runtime,
        });

        expect(runtime.asked.filter((a) => a.key === 'appid')).toHaveLength(1);
        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ qliksensetag: ['BSI'] })
        );
    });
});

describe('an app id supplied before the wizard starts', () => {
    // An id in a .env file used to remove the app question but leave the
    // question that leads to it, so the wizard asked how apps should be chosen,
    // was answered, and then went straight on to the sheet question without
    // ever showing a list.
    const supplied = {
        host: 'sense.acme.com',
        certfile: './cert/client.pem',
        certkeyfile: './cert/client_key.pem',
        apiuserdir: 'INTERNAL',
        apiuserid: 'sa_api',
        logonuserdir: 'ACME',
        logonuserid: 'goran',
        logonpwd: 'a-password',
        appid: ['app-b'],
        contentlibrary: 'Butler sheet thumbnails',
    };

    test('still gets the picker, with the supplied app ticked and listed first', async () => {
        // First, not merely ticked. On the QSEoW test server the app that came
        // from a .env file sat at index 16 of 519, ten rows below the fold, so
        // the list looked entirely unticked and submitting it silently kept an
        // app nobody had chosen in this run.
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'] }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question).toBeDefined();
        expect(question.choices).toEqual([
            expect.objectContaining({ value: 'app-b', checked: true }),
            expect.objectContaining({ value: 'app-a', checked: false }),
            expect.objectContaining({ value: 'app-c', checked: false }),
        ]);
    });

    test('matches a supplied id that differs only in case', async () => {
        // GUIDs are not case-sensitive and are routinely pasted out of the QMC
        // in upper case. Comparing exactly reported an app that is plainly on
        // the server as missing, and left its row unticked so it was dropped.
        const runtime = scriptedRuntime(baseAnswers({ appid: ['app-a'] }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...supplied, appid: ['APP-B'] },
            runtime,
        });

        const question = runtime.asked.find((a) => a.key === 'appid');
        expect(question.choices[0]).toEqual(
            expect.objectContaining({ value: 'app-b', checked: true })
        );
        expect(runtime.output()).not.toContain('no longer on the server');
    });

    test('says a supplied app the server no longer has is not in the list', async () => {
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

        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ appid: ['app-a'] })
        );
    });
});

describe('a tag supplied before the wizard starts', () => {
    // A tag is a second way of naming apps, not an alternative to naming them:
    // the run covers --appid *and* everything carrying the tag. So a supplied
    // tag applies whichever route is taken, and asking about it only on the tag
    // route let it add apps the operator was never shown - while the banner
    // said it would be asked about again.
    const supplied = {
        host: 'sense.acme.com',
        certfile: './cert/client.pem',
        certkeyfile: './cert/client_key.pem',
        apiuserdir: 'INTERNAL',
        apiuserid: 'sa_api',
        logonuserdir: 'ACME',
        logonuserid: 'goran',
        logonpwd: 'a-password',
        qliksensetag: ['BSI'],
        contentlibrary: 'Butler sheet thumbnails',
    };

    test('is asked about on the all-apps route too, opening on the supplied tag', async () => {
        const runtime = scriptedRuntime(baseAnswers({ qliksensetag: ['BSI'] }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        const question = runtime.asked.find((a) => a.key === 'qliksensetag');
        expect(question).toBeDefined();
        expect(question.choices).toEqual([
            { name: 'BSI  (1 app)', value: 'BSI', checked: true },
            { name: 'Monthly  (2 apps)', value: 'Monthly', checked: false },
        ]);
    });

    test.each([
        ['a list in one value ticks each of them', ['BSI,Monthly'], ['BSI', 'Monthly'], ''],
        [
            'one that does not exist is said, not dropped',
            ['BSI', 'nosuchtag'],
            ['BSI'],
            'nosuchtag - supplied, but there is no such tag on the server',
        ],
        [
            'one that no app carries is said, not dropped',
            ['Unused', 'BSI'],
            ['BSI'],
            'Unused - supplied, but no app carries the tag',
        ],
    ])('%s', async (_case, qliksensetag, ticked, said) => {
        const runtime = scriptedRuntime(baseAnswers({ qliksensetag: ticked }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...supplied, qliksensetag },
            runtime,
        });

        const { choices } = runtime.asked.find((a) => a.key === 'qliksensetag');
        expect(choices.filter((c) => c.checked).map((c) => c.value)).toEqual(ticked);
        expect(runtime.output()).toContain(said);
    });

    test('a supplied tag with a comma in its name ticks that one tag', async () => {
        existingTags.push('BSI,Monthly');
        listAllApps.mockResolvedValue([
            { id: 'app-a', name: 'Finance', tags: ['BSI,Monthly', 'BSI', 'Monthly'] },
        ]);
        const runtime = scriptedRuntime(baseAnswers({ qliksensetag: ['BSI,Monthly'] }));

        await runInteractive({
            path: PATH,
            presetOptions: { ...supplied, qliksensetag: ['BSI,Monthly'] },
            runtime,
        });

        const { choices } = runtime.asked.find((a) => a.key === 'qliksensetag');
        expect(choices.filter((c) => c.checked).map((c) => c.value)).toEqual(['BSI,Monthly']);
    });

    test('is asked about on the typed route too', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ _appSource: 'typed', appid: 'app-z', qliksensetag: ['BSI'] })
        );

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(runtime.asked.map((a) => a.key)).toContain('qliksensetag');
    });

    test('clearing it stops the tagged apps being added to the run', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ qliksensetag: [], appid: ['app-a'], _review: 'run' })
        );

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        // No tag is nothing to put on the command line, so the bag carries
        // exactly what the plain CLI produces when no tag is given: the run
        // covers the picked app and nothing else.
        const bag = qseowCreateThumbnails.mock.calls[0][0];
        expect(bag.appid).toEqual(['app-a']);
        expect(bag.qliksensetag).toBe('');
    });

    test('keeping it still adds the tagged apps, as the CLI does', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ qliksensetag: ['BSI'], appid: ['app-a'], _review: 'run' })
        );

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ appid: ['app-a'], qliksensetag: ['BSI'] })
        );
    });

    test('a tag that was never supplied is still only asked on the tag route', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((a) => a.key)).not.toContain('qliksensetag');
    });
});

describe('progressive disclosure', () => {
    test('declining both gates keeps the conversation short', async () => {
        // This command declares 42 options, the most in the CLI, which is what
        // makes the gating matter more here than anywhere else.
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.filter((a) => a.key !== '_review').map((a) => a.key);

        // Pinned exactly, so an option quietly joining the default path shows up
        // as a diff and has to be classified.
        expect(asked).toEqual([
            // Connection
            'host',
            'certfile',
            'certkeyfile',
            'apiuserdir',
            'apiuserid',
            'skipLogin',
            'loginMethod',
            'logonuserdir',
            'logonuserid',
            'logonpwd',
            // Apps
            '_appSource',
            'appid',
            // Sheets
            'contentlibrary',
            'includesheetpart',
            // The two gates, both declined
            '_filtering',
            '_advanced',
        ]);
    });

    test('accepting advanced options asks for the ports and the rest', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({
                _advanced: true,
                loglevel: 'info',
                engineport: '4747',
                qrsport: '4242',
                port: '', // optional, left blank on purpose
                qpsport: '4243',
                schemaversion: '12.612.0',
                rejectUnauthorized: false,
                secure: true,
                prefix: '',
                headless: true,
                pagewait: '5',
                imagedir: './img',
                captureOverviewAfter: true,
                changeAppOwner: false,
                senseVersion: '2025-Nov',
                browser: 'chrome',
                browserVersion: 'recommended',
                browserPageTimeout: '90',
                browserCacheDir: '',
                browserExecutablePath: '',
                browserGpu: false,
            })
        );

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.map((a) => a.key);
        expect(asked).toContain('engineport');
        // With the other ports: only a server whose proxy API is not on 4243 needs it (#1256).
        expect(asked).toContain('qpsport');
        expect(asked).toContain('senseVersion');
        // Behind the advanced gate rather than in the main flow: most runs never name a
        // browser cache directory, and an unplaced key would be asked last and ungated.
        expect(asked).toContain('browserCacheDir');
        expect(asked).toContain('browserExecutablePath');
        // Likewise --browser-gpu (issue #1235): only sheets with WebGL charts need it.
        expect(asked).toContain('browserGpu');
        // As a question the operator can answer, not the option's help text.
        expect(runtime.asked.find((a) => a.key === 'browserGpu').message).toBe(
            'Do any sheets have charts drawn with WebGL, such as the Network.qs extension?'
        );
        // Owner changes are rare enough to sit behind the same gate (issue #1209), and the wait
        // means nothing while the owner is left alone.
        expect(asked).toContain('changeAppOwner');
        expect(asked).not.toContain('changeAppOwnerWait');
    });

    test('asks how long to wait after an owner change only when the owner will be changed', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({
                _advanced: true,
                loglevel: 'info',
                engineport: '4747',
                qrsport: '4242',
                port: '',
                qpsport: '4243',
                schemaversion: '12.612.0',
                rejectUnauthorized: false,
                secure: true,
                prefix: '',
                headless: true,
                pagewait: '5',
                imagedir: './img',
                captureOverviewAfter: true,
                _review: 'run',
                changeAppOwner: true,
                changeAppOwnerWait: '10',
                senseVersion: '2025-Nov',
                browser: 'chrome',
                browserVersion: 'recommended',
                browserPageTimeout: '90',
                browserCacheDir: '',
                browserExecutablePath: '',
                browserGpu: false,
            })
        );

        await runInteractive({ path: PATH, runtime });

        const asked = runtime.asked.map((a) => a.key);
        // Asked straight after the switch it belongs to.
        expect(asked.indexOf('changeAppOwnerWait')).toBe(asked.indexOf('changeAppOwner') + 1);

        const options = qseowCreateThumbnails.mock.calls[0][0];
        expect(options.changeAppOwner).toBe(true);
        expect(options.changeAppOwnerWait).toBe(10);
    });
});

describe('the run itself', () => {
    test('cancelling runs nothing', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime });

        expect(qseowCreateThumbnails).not.toHaveBeenCalled();
    });

    test('confirming calls the worker with a Commander-shaped bag', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({ path: PATH, runtime });

        const options = qseowCreateThumbnails.mock.calls[0][0];
        expect(options.host).toBe('sense.acme.com');
        expect(options.appid).toEqual(['app-a']);
        expect(options._appSource).toBeUndefined();
        expect(options._filtering).toBeUndefined();
    });

    // The Cloud twin's test, for the same reason: `--host` is read by the engine
    // url, the app and hub urls and the QRS hostname, all of which prepend a
    // scheme of their own. See issue #1148.
    test('a pasted server url reaches the worker as a bare host', async () => {
        const runtime = scriptedRuntime(
            baseAnswers({ host: 'https://sense.acme.com/', _review: 'run' })
        );

        await runInteractive({ path: PATH, runtime });

        expect(qseowCreateThumbnails).toHaveBeenCalledTimes(1);
        expect(qseowCreateThumbnails.mock.calls[0][0].host).toBe('sense.acme.com');
    });

    // The QRS lookups run mid-conversation on the answers as stored, and QRS does
    // not tolerate a scheme in the hostname: handed the raw answer, the content
    // library check failed naming the library, and the app picker silently fell
    // back to free text. The driver now stores the parsed value.
    test('the QRS probes see the bare host, not the pasted url', async () => {
        let seenByProbe;
        qseowVerifyContentLibraryExists.mockImplementation(async (options) => {
            seenByProbe = { ...options };

            return true;
        });

        const runtime = scriptedRuntime(baseAnswers({ host: 'https://sense.acme.com/' }));

        await runInteractive({ path: PATH, runtime });

        expect(seenByProbe.host).toBe('sense.acme.com');
        expect(listAllApps).toHaveBeenCalledWith(
            expect.objectContaining({ host: 'sense.acme.com' })
        );
    });

    test('never prints the logon password', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({ path: PATH, runtime });

        expect(runtime.output()).not.toContain('a-password');
    });
});

describe('both platforms label an app the same way', () => {
    // The two wizards must not drift: an operator moving between a QSEoW server
    // and a Cloud tenant should read the same thing.
    test('the label carries the full id, never truncated', () => {
        const id = 'a1b2c3d4-1111-2222-3333-444455556666';

        expect(labelForApp({ id, name: 'Finance' })).toBe(`Finance  (id: ${id})`);
    });

    test('two apps sharing a name stay distinguishable', () => {
        // Three duplicated names exist on the QSEoW test server today.
        expect(labelForApp({ id: 'app-a', name: 'Performance review' })).not.toBe(
            labelForApp({ id: 'app-b', name: 'Performance review' })
        );
    });
});

describe('--dry-run combined with -i (#993)', () => {
    // The regression this pins: --dry-run has no wizard question, and the
    // final options bag is rebuilt from the question specs - which is how the
    // flag used to evaporate between the CLI parse and wizard.run, turning
    // the safety flag into a real, writing run.
    test('the dry-run flag survives the wizard into the run options', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({
            path: PATH,
            runtime,
            presetOptions: { dryRun: true },
        });

        expect(qseowCreateThumbnails).toHaveBeenCalledTimes(1);
        expect(qseowCreateThumbnails).toHaveBeenCalledWith(
            expect.objectContaining({ dryRun: true })
        );
        expect(runtime.output()).toContain('DRY RUN: --dry-run is in effect');
    });

    test('without the flag, the run options carry no dryRun key', async () => {
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runInteractive({ path: PATH, runtime });

        expect(qseowCreateThumbnails).toHaveBeenCalledTimes(1);
        expect(qseowCreateThumbnails.mock.calls[0][0].dryRun).toBeUndefined();
        expect(runtime.output()).not.toContain('DRY RUN');
    });
});

describe('a supplied value the parse refused', () => {
    // The launcher hands these over separately from the presets: they sit on the
    // command because the relaxation kept the parse alive, but they are not answers
    // the run could use. The wizard asks about them, says why, and opens the prompt
    // on the refused text so fixing it is an edit rather than a retype.
    const refused = {
        host: {
            value: 'https://sense.acme.com/form/hub',
            message: 'Enter the host on its own - a path is not part of it.',
            source: 'env',
        },
    };

    test('is asked about, with the parser message shown first', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime, rejectedOptions: refused });

        expect(runtime.asked.map((entry) => entry.key)).toContain('host');
        expect(runtime.output()).toContain(
            'Supplied, but not usable as given, so asked about below'
        );
        expect(runtime.output()).toContain('--host (from BSI_QSEOW_CST_HOST)');
        expect(runtime.output()).toContain('a path is not part of it');
    });

    test('opens the prompt on the refused value', async () => {
        const runtime = scriptedRuntime(baseAnswers());

        await runInteractive({ path: PATH, runtime, rejectedOptions: refused });

        const host = runtime.asked.find((entry) => entry.key === 'host');
        expect(host.default).toBe('https://sense.acme.com/form/hub');
    });

    // Required again, although the variable is set: `specFromOption` counts a set
    // variable as a supplied answer, and a blank would otherwise be accepted and
    // then dropped from the command line - leaving the run with no host at all.
    test('is required again, so a blank answer is refused', async () => {
        const runtime = scriptedRuntime(baseAnswers({ host: ['', 'sense.acme.com'] }));
        const saved = process.env.BSI_QSEOW_CST_HOST;
        process.env.BSI_QSEOW_CST_HOST = refused.host.value;

        try {
            await runInteractive({ path: PATH, runtime, rejectedOptions: refused });
        } finally {
            if (saved === undefined) {
                delete process.env.BSI_QSEOW_CST_HOST;
            } else {
                process.env.BSI_QSEOW_CST_HOST = saved;
            }
        }

        const attempts = runtime.asked.filter((entry) => entry.key === 'host');
        expect(attempts).toHaveLength(2);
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
        delete answers.logonuserdir;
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
        expect(asked).not.toContain('logonuserdir');
        expect(asked).not.toContain('logonuserid');
        expect(asked).not.toContain('logonpwd');
    });

    test('hands the run skipLogin and no credentials', async () => {
        const runtime = scriptedRuntime({ ...skipLoginAnswers(), _review: 'run' });

        await runInteractive({ path: PATH, runtime });

        const bag = qseowCreateThumbnails.mock.calls[0][0];
        expect(bag.skipLogin).toBe(true);
        expect(bag).not.toHaveProperty('logonuserdir');
        expect(bag).not.toHaveProperty('logonuserid');
        expect(bag).not.toHaveProperty('logonpwd');
    });

    test('refuses a yes at the question while logon values are already set', async () => {
        // Left in .env from earlier form-login runs, they are not questions, so a yes would hide
        // nothing and still pass them to the run - which refuses them only after every other
        // answer and the confirmation. Said where the decision is made instead.
        const supplied = { logonuserdir: 'ACME', logonuserid: 'goran', logonpwd: 'hunter2' };
        const runtime = scriptedRuntime(baseAnswers({ skipLogin: [true, false], _review: 'run' }));

        await runInteractive({ path: PATH, presetOptions: supplied, runtime });

        expect(runtime.asked.filter((entry) => entry.key === 'skipLogin')).toHaveLength(2);
        expect(runtime.output()).toContain(
            '--logonuserdir (BSI_QSEOW_CST_LOGON_USER_DIR), --logonuserid (BSI_QSEOW_CST_LOGON_USER_ID), --logonpwd (BSI_QSEOW_CST_LOGON_PWD) are already set, and the run refuses logon credentials alongside --skip-login. Answer no, or remove them - from the command line, the environment and any .env file - and start again.'
        );
        expect(runtime.output()).not.toContain('hunter2');
        expect(qseowCreateThumbnails.mock.calls[0][0].skipLogin).toBe(false);
    });

    test('still requires a password when there is a login page', async () => {
        // Not mandatory to Commander any more, so the wizard has to say so itself: a blank
        // answer is refused and the question asked again, rather than reaching the run.
        const runtime = scriptedRuntime(baseAnswers({ logonpwd: ['', 'a-password'] }));

        await runInteractive({ path: PATH, runtime });

        const attempts = runtime.asked.filter((entry) => entry.key === 'logonpwd');
        expect(attempts).toHaveLength(2);
    });
});

describe('--login-method (issue #1259)', () => {
    /**
     * Answers for a session sign-in: a user, and no password queued.
     *
     * @returns {object} Answers for the scripted runtime.
     */
    const sessionAnswers = () => {
        const answers = baseAnswers({ loginMethod: 'session', _review: 'run' });
        delete answers.logonpwd;
        return answers;
    };

    test('offers form and session, and asks no password for a session', async () => {
        const runtime = scriptedRuntime(sessionAnswers());

        await runInteractive({ path: PATH, runtime });

        const question = runtime.asked.find((entry) => entry.key === 'loginMethod');
        expect(question.choices.map((choice) => choice.value ?? choice)).toEqual([
            'form',
            'session',
        ]);
        const asked = runtime.asked.map((entry) => entry.key);
        expect(asked).toContain('logonuserdir');
        expect(asked).toContain('logonuserid');
        expect(asked).not.toContain('logonpwd');

        const bag = qseowCreateThumbnails.mock.calls[0][0];
        expect(bag.loginMethod).toBe('session');
        expect(bag).not.toHaveProperty('logonpwd');
    });

    test('is not asked once the operator says the proxy signs the browser in by itself', async () => {
        const answers = baseAnswers({ skipLogin: true });
        delete answers.loginMethod;
        delete answers.logonuserdir;
        delete answers.logonuserid;
        delete answers.logonpwd;
        const runtime = scriptedRuntime(answers);

        await runInteractive({ path: PATH, runtime });

        expect(runtime.asked.map((entry) => entry.key)).not.toContain('loginMethod');
    });

    test('refuses session while a password is already set, without showing it', async () => {
        const runtime = scriptedRuntime({
            ...sessionAnswers(),
            loginMethod: ['session', 'form'],
        });

        await runInteractive({ path: PATH, presetOptions: { logonpwd: 'hunter2' }, runtime });

        expect(runtime.asked.filter((entry) => entry.key === 'loginMethod')).toHaveLength(2);
        expect(runtime.output()).toContain(
            '--logonpwd (BSI_QSEOW_CST_LOGON_PWD) is already set, and the run refuses a password alongside --login-method session. Answer form, or remove it - from the command line, the environment and any .env file - and start again.'
        );
        expect(runtime.output()).not.toContain('hunter2');
        expect(qseowCreateThumbnails.mock.calls[0][0].loginMethod).toBe('form');
    });

    test('a supplied skip asks neither the skip-login question nor a logon user', async () => {
        const answers = baseAnswers({ _review: 'run' });
        for (const key of ['loginMethod', 'skipLogin', 'logonuserdir', 'logonuserid', 'logonpwd']) {
            delete answers[key];
        }
        const runtime = scriptedRuntime(answers);

        await runInteractive({ path: PATH, presetOptions: { loginMethod: 'skip' }, runtime });

        const asked = runtime.asked.map((entry) => entry.key);
        for (const key of ['skipLogin', 'logonuserdir', 'logonuserid', 'logonpwd']) {
            expect(asked).not.toContain(key);
        }
        expect(qseowCreateThumbnails.mock.calls[0][0].loginMethod).toBe('skip');
    });

    test('a supplied skip with a password already set is refused where it is checked', async () => {
        const answers = baseAnswers({ loginMethod: 'form', _review: 'run' });
        delete answers.logonpwd;
        const runtime = scriptedRuntime(answers);

        await runInteractive({
            path: PATH,
            presetOptions: { loginMethod: 'skip', logonpwd: 'hunter2' },
            runtime,
        });

        expect(runtime.output()).toContain(
            '--login-method skip is set, and --logonpwd (BSI_QSEOW_CST_LOGON_PWD) is already set as well. The run refuses logon credentials when nothing is typed into a login page. Remove it - from the command line, the environment and any .env file - and start again.'
        );
        expect(runtime.output()).not.toContain('hunter2');
        expect(qseowCreateThumbnails.mock.calls[0][0].loginMethod).toBe('form');
    });

    test('a supplied session refuses a yes to the skip-login question', async () => {
        const answers = baseAnswers({ skipLogin: [true, false], _review: 'run' });
        delete answers.loginMethod;
        delete answers.logonpwd;
        const runtime = scriptedRuntime(answers);

        await runInteractive({ path: PATH, presetOptions: { loginMethod: 'session' }, runtime });

        expect(runtime.asked.filter((entry) => entry.key === 'skipLogin')).toHaveLength(2);
        expect(runtime.output()).toContain(
            '--login-method session (BSI_QSEOW_CST_LOGIN_METHOD) is already set, and the run refuses it alongside --skip-login. Answer no, or remove it - from the command line, the environment and any .env file - and start again.'
        );
        const asked = runtime.asked.map((entry) => entry.key);
        expect(asked).toContain('logonuserid');
        expect(asked).not.toContain('logonpwd');
        expect(qseowCreateThumbnails.mock.calls[0][0].loginMethod).toBe('session');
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
        qseowCreateThumbnails.mockResolvedValueOnce(outcome);
        const runtime = scriptedRuntime(baseAnswers({ _review: 'run' }));

        await runCommand('QSEOW MAIN 1', () => runInteractive({ path: PATH, runtime }));

        return runtime;
    };

    test('some apps failed: exit 2, and the closing line does not say Done', async () => {
        const runtime = await runThroughCommand(
            createRunOutcome({ selected: 2, attempted: 2, failed: 1 })
        );

        expect(qseowCreateThumbnails).toHaveBeenCalledTimes(1);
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
