import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import dotenv from 'dotenv';

// The sheet filters from the first question to the run, for both platforms, started with `-i` and
// from the menu (issues #1354 and #1355). A filter that gets lost or changed on the way leaves a
// sheet readable that the operator meant to blur, so these tests look at what the run is given, not
// at what a question shows.

const APPS = [
    { id: 'app-a', name: 'Finance', tags: ['Monthly'] },
    { id: 'app-b', name: 'Sales', tags: ['North, south'] },
];

const run = jest.fn();
const runMenu = jest.fn();

jest.unstable_mockModule('../../qseow/qseow-certificates.js', () => ({
    qseowVerifyCertificatesExist: async () => true,
}));
jest.unstable_mockModule('../../qseow/qseow-contentlibrary.js', () => ({
    qseowVerifyContentLibraryExists: async () => true,
}));
const listAllApps = jest.fn();
jest.unstable_mockModule('../../qseow/qseow-app-lookup.js', () => ({
    listAllApps,
    listAppsByTag: async ({ qliksensetag }) =>
        APPS.filter((app) => app.tags.includes(qliksensetag)),
}));
// The real check of which tags exist, against a repository that has the tags of these apps.
jest.unstable_mockModule('../../qseow/qseow-qrs.js', () => ({
    setupQseowQrsConnection: () => ({}),
}));
jest.unstable_mockModule('../../qseow/qrs-client.js', () => ({
    QrsClient: jest.fn(() => ({
        Get: async (url) => {
            const [, name] = /\(name eq '(.*)'\)$/.exec(decodeURIComponent(url));

            return {
                statusCode: 200,
                body: { value: APPS.some((app) => app.tags.includes(name)) ? 1 : 0 },
            };
        },
    })),
}));
jest.unstable_mockModule('../../qseow/qseow-create-thumbnails.js', () => ({
    qseowCreateThumbnails: run,
}));
jest.unstable_mockModule('../../cloud/cloud-repo.js', () => ({
    default: jest.fn(() => ({})),
}));
jest.unstable_mockModule('../../cloud/cloud-test-connection.js', () => ({
    qscloudTestConnection: async () => true,
}));
jest.unstable_mockModule('../../cloud/cloud-apps.js', () => ({
    listApps: async () => APPS,
    listCollections: async () => [
        { id: 'coll-1', name: 'One' },
        { id: 'coll-2', name: 'Two' },
    ],
    listAppsByCollections: async (_tenant, ids) => ids.map((id) => ({ id, apps: APPS })),
}));
jest.unstable_mockModule('../../cloud/cloud-create-thumbnails.js', () => ({
    qscloudCreateThumbnails: run,
}));
jest.unstable_mockModule('../menu.js', () => ({ runMenu }));
const realTty = await import('../tty.js');
jest.unstable_mockModule('../tty.js', () => ({ ...realTty, assertInteractiveCapable: () => {} }));

const { defaultRuntime: realRuntime, ...promptRuntime } = await import('../prompt-runtime.js');
let runtime;
jest.unstable_mockModule('../prompt-runtime.js', () => ({
    ...promptRuntime,
    defaultRuntime: {
        ...realRuntime,
        ask: (...args) => runtime.ask(...args),
        write: (text) => runtime.write(text),
    },
}));

const { handleInteractive } = await import('../interactive-command.js');
const { relaxMandatoryOptionsIfInteractive } = await import('../mandatory-relaxation.js');
const { leafCommandAt } = await import('../command-tree.js');
const { specsFromCommand } = await import('../option-introspect.js');

const ENV_SNAPSHOT = { ...process.env };

const PLATFORMS = {
    qseow: {
        path: 'qseow create-sheet-thumbnails',
        prefix: 'BSI_QSEOW_CST_',
        connection: {
            host: 'sense.acme.com',
            apiuserdir: 'INTERNAL',
            apiuserid: 'sa_api',
            skipLogin: true,
            contentlibrary: 'Thumbnails',
        },
    },
    qscloud: {
        path: 'qscloud create-sheet-thumbnails',
        prefix: 'BSI_QSCLOUD_CST_',
        connection: { tenanturl: 'acme.eu.qlikcloud.com', apikey: 'a-key', skipLogin: true },
    },
};

/**
 * What the real prompt answers with when the user only presses Enter.
 *
 * @param {object} spec - The question.
 * @param {object} config - What the prompt was given.
 *
 * @returns {unknown} The answer.
 */
const enterOn = (spec, config) => {
    if (spec.type === 'checkbox') {
        return config.choices.filter((choice) => choice.checked).map((choice) => choice.value);
    }

    if (spec.type === 'select') {
        const first = config.choices[0];

        return config.default ?? first?.value ?? first;
    }

    return config.default ?? (spec.type === 'confirm' ? false : '');
};

/**
 * Press Enter on every question, except for the ones an answer is given for.
 *
 * @param {object} typed - The answers to type, by question. A function is called for its answer.
 *
 * @returns {object} A runtime that keeps what was asked and written.
 */
const pressingEnter = (typed) => ({
    asked: {},
    times: 0,
    written: '',
    write(text) {
        this.written += text;
    },
    async ask(spec, config) {
        // A check that keeps failing asks again for ever, which would hang the tests.
        this.times += 1;
        if (this.times > 200) throw new Error(`asked over and over: ${spec.key}`);

        const given = spec.key in typed ? typed[spec.key] : enterOn(spec, config);
        const answer = typeof given === 'function' ? given() : given;
        const judged =
            spec.type === 'checkbox'
                ? config.choices.filter((choice) => answer.includes(choice.value))
                : answer;

        this.asked[spec.key] = { type: spec.type, hint: spec.hint, ...config };
        expect([spec.key, (await config.validate?.(judged)) ?? true]).toEqual([spec.key, true]);

        return answer;
    },
});

/**
 * Run a wizard from its start to the run itself.
 *
 * @param {object} args - Arguments.
 * @param {string} args.platform - `qseow` or `qscloud`.
 * @param {string} args.route - `-i` or `menu`.
 * @param {object} [args.env] - Variables to set, without the command's prefix.
 * @param {string[]} [args.argv] - Options on the command line, for `-i`.
 * @param {object} [args.typed] - Answers to type, by question.
 *
 * @returns {Promise<{options: object, asked: object, written: string}>} What the run was given.
 */
const wizard = async ({ platform, route, env = {}, argv = [], typed = {} }) => {
    const { path, prefix, connection } = PLATFORMS[platform];

    for (const [name, value] of Object.entries(env)) {
        process.env[`${prefix}${name}`] = value;
    }

    runtime = pressingEnter({
        ...connection,
        _appSource: 'typed',
        ...(env.APP_ID ? {} : { appid: 'app-a' }),
        _review: 'run',
        ...typed,
    });
    runMenu.mockResolvedValue(path);

    if (route === 'menu') {
        await handleInteractive();
    } else {
        const words = [...path.split(' '), '-i', ...argv];
        const root = new Command('bsi').exitOverride();
        root.command(words[0]).addCommand(leafCommandAt(path).exitOverride());
        relaxMandatoryOptionsIfInteractive(root, ['node', 'bsi', ...words]);
        await root.parseAsync(words, { from: 'user' });
    }

    expect(run).toHaveBeenCalledTimes(1);

    return { options: run.mock.calls[0][0], asked: runtime.asked, written: runtime.written };
};

/**
 * Read the command line that the wizard printed, with the real options.
 *
 * @param {string} platform - `qseow` or `qscloud`.
 * @param {string} written - Everything the wizard wrote.
 *
 * @returns {object} The options of that command line.
 */
const optionsOfPrintedLine = (platform, written) => {
    const [line] = /butler-sheet-icons q.*/.exec(written);
    const words = [...line.matchAll(/(?:'[^']*'|\\'|[^\s'])+/g)].map(([word]) =>
        word.replaceAll(/\\'|'([^']*)'/g, (match, inside) =>
            match === String.raw`\'` ? "'" : inside
        )
    );
    const reader = leafCommandAt(PLATFORMS[platform].path);
    const { operands, unknown } = reader.parseOptions(words.slice(3));

    expect([...operands, ...unknown]).toEqual([]);

    return reader.opts();
};

beforeEach(() => {
    for (const key of Object.keys(process.env)) {
        if (key.startsWith('BSI_')) delete process.env[key];
    }
    jest.clearAllMocks();
    run.mockResolvedValue(true);
    listAllApps.mockResolvedValue(APPS);
});

afterEach(() => {
    for (const key of Object.keys(process.env)) {
        if (!(key in ENV_SNAPSHOT)) delete process.env[key];
    }
    Object.assign(process.env, ENV_SNAPSHOT);
});

const ROUTES = ['qseow', 'qscloud'].flatMap((platform) =>
    ['-i', 'menu'].map((route) => ({ platform, route }))
);

const NAME_QUESTIONS = ['excludeSheetTitle', 'blurSheetTitle', 'excludeSheetTag', 'blurSheetTag'];

describe.each(ROUTES)('$platform, started with $route', (start) => {
    test.each(NAME_QUESTIONS)('%s: a typed name may have spaces in it', async (key) => {
        const { options, asked, written } = await wizard({
            ...start,
            typed: { _filtering: true, [key]: `Sales overview,Margins , "North, south", O'Neill` },
        });
        const names = ['Sales overview', 'Margins', 'North, south', "O'Neill"];

        expect(options[key]).toEqual(names);
        expect(optionsOfPrintedLine(start.platform, written)[key]).toEqual(names);
        expect(asked[key].hint).toMatch(/Separate several (titles|tags) with commas/);
    });

    test('sheet numbers and app ids may still be separated by spaces or commas', async () => {
        const { options } = await wizard({
            ...start,
            typed: { _filtering: true, blurSheetNumber: '1 3, 5', appid: 'app-a app-b' },
        });

        expect(options.blurSheetNumber).toEqual(['1', '3', '5']);
        expect(options.appid).toEqual(['app-a', 'app-b']);
    });

    test('filters in the environment are asked about and kept, also after a "no" to filters', async () => {
        const env = {
            BLUR_SHEET_TITLE: 'Sales overview, 2026',
            EXCLUDE_SHEET_TAG: 'Not ready',
            BLUR_SHEET_NUMBER: '3',
            BLUR_SHEET_STATUS: 'public',
        };
        const expected = {
            blurSheetTitle: ['Sales overview, 2026'],
            excludeSheetTag: ['Not ready'],
            blurSheetNumber: ['3'],
            blurSheetStatus: ['public'],
        };
        const { options, asked, written } = await wizard({
            ...start,
            env,
            typed: { _filtering: false },
        });

        expect(Object.keys(asked)).toEqual(expect.arrayContaining(Object.keys(expected)));
        expect(asked).not.toHaveProperty('blurSheetTag');
        expect(options).toMatchObject(expected);
        expect(optionsOfPrintedLine(start.platform, written)).toMatchObject(expected);
        expect(written).toContain('so you can change it for this run');
    });

    test('editing a supplied title that has a comma in it keeps it whole', async () => {
        const first = await wizard({ ...start, env: { BLUR_SHEET_TITLE: 'Margins, 2026' } });
        run.mockClear();
        const { options } = await wizard({
            ...start,
            typed: { blurSheetTitle: `${first.asked.blurSheetTitle.default}, Sales overview` },
        });

        expect(options.blurSheetTitle).toEqual(['Margins, 2026', 'Sales overview']);
    });

    test('a number that the option refuses is explained, and asked about', async () => {
        const { options, asked, written } = await wizard({
            ...start,
            env: { BLUR_SHEET_NUMBER: '1,2' },
            typed: { _filtering: true },
        });

        expect(written).toContain('Blur sheet number must be a non-negative integer.');
        expect(asked.blurSheetNumber.default).toBe('1, 2');
        expect(options.blurSheetNumber).toEqual(['1', '2']);
    });

    test('refused values are asked about after a "no" to filters as well', async () => {
        const { options, asked } = await wizard({
            ...start,
            env: { BLUR_SHEET_NUMBER: '1,2', EXCLUDE_SHEET_STATUS: 'published,public' },
            typed: { _filtering: false },
        });

        expect(Object.keys(asked)).toEqual(
            expect.arrayContaining(['blurSheetNumber', 'excludeSheetStatus'])
        );
        expect(options.blurSheetNumber).toEqual(['1', '2']);
        expect(options.excludeSheetStatus).toEqual(['published', 'public']);
    });

    test.each(['typed', 'all'])(
        'app ids with a space between them in the variable are two apps (%s)',
        async (_appSource) => {
            const { options, written } = await wizard({
                ...start,
                env: { APP_ID: 'app-a APP-B' },
                typed: { _appSource },
            });

            expect(options.appid.map((id) => id.toLowerCase())).toEqual(['app-a', 'app-b']);
            expect(written).not.toContain('not listed below');
        }
    );

    test('variables with nothing in them do not stop anything', async () => {
        const { options, asked, written } = await wizard({
            ...start,
            env: { BLUR_SHEET_NUMBER: '', BLUR_SHEET_STATUS: '', QLIKSENSE_TAG: '' },
            typed: { _filtering: false },
        });

        expect(asked).not.toHaveProperty('blurSheetNumber');
        expect(options.blurSheetNumber ?? []).toEqual([]);
        // With -i they are refused by the command line itself, as before.
        expect(written.includes('not usable as given')).toBe(start.route === '-i');
    });

    test('other settings in the environment are not taken over by the menu', async () => {
        const { asked } = await wizard({ ...start, env: { PAGE_WAIT: '9' } });

        // With -i it is announced as supplied; from the menu that is issue #1358.
        expect(asked).not.toHaveProperty('pagewait');
        expect(runtime.written.includes('--pagewait')).toBe(start.route === '-i');
    });
});

describe.each(['-i', 'menu'])('which apps, from the environment, started with %s', (route) => {
    test('client-managed: a supplied tag is ticked', async () => {
        const { options, asked } = await wizard({
            platform: 'qseow',
            route,
            env: { QLIKSENSE_TAG: 'North, south' },
        });

        expect(asked.qliksensetag.choices[0]).toMatchObject({
            value: 'North, south',
            checked: true,
        });
        expect(options.qliksensetag).toEqual(['North, south']);
    });

    test('client-managed: with no list of tags to pick from, the supplied one is kept', async () => {
        listAllApps.mockRejectedValue(new Error('no answer'));
        const { options, asked } = await wizard({
            platform: 'qseow',
            route,
            env: { QLIKSENSE_TAG: 'North, south' },
        });

        expect(asked.qliksensetag.type).toBe('list');
        expect(options.qliksensetag).toEqual(['North, south']);
    });

    test('client-managed: with no list to pick from, several supplied ones stay apart', async () => {
        listAllApps.mockRejectedValue(new Error('no answer'));

        const { options } = await wizard({
            platform: 'qseow',
            route: '-i',
            argv: ['--qliksensetag', 'Monthly', 'North, south'],
        });

        expect(options.qliksensetag).toEqual(['Monthly', 'North, south']);
    });

    test.each(['coll-2', 'coll-2,coll-1', 'coll-2 coll-1'])(
        'Cloud: supplied collections are ticked (%s)',
        async (COLLECTION_ID) => {
            const { options, asked, written } = await wizard({
                platform: 'qscloud',
                route,
                env: { COLLECTION_ID },
            });
            const ids = COLLECTION_ID.split(/[ ,]/);

            expect(asked.collectionid.choices[0]).toMatchObject({ value: 'coll-2', checked: true });
            expect(options.collectionid).toEqual(ids);
            expect(written).not.toContain('not listed below');
        }
    );
});

describe('values on the command line', () => {
    test.each(['qseow', 'qscloud'])(
        '%s: accepted with Enter, they are unchanged',
        async (platform) => {
            const titles = ['Sales overview', 'Margins, 2026', '"Best" sellers', ' edge '];
            const { options, written } = await wizard({
                platform,
                route: '-i',
                argv: ['--blur-sheet-title', ...titles, '--exclude-sheet-tag', 'a b', 'c,d'],
            });

            expect(options.blurSheetTitle).toEqual(titles);
            expect(options.excludeSheetTag).toEqual(['a b', 'c,d']);
            expect(optionsOfPrintedLine(platform, written)).toMatchObject({
                blurSheetTitle: titles,
                excludeSheetTag: ['a b', 'c,d'],
            });
        }
    );
});

describe.each(ROUTES)('saving to .env: $platform, started with $route', (start) => {
    const { path, prefix } = PLATFORMS[start.platform];
    const home = process.cwd();
    let dir;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'bsi-wizard-'));
        process.chdir(dir);
    });

    afterEach(async () => {
        process.chdir(home);
        await rm(dir, { recursive: true, force: true });
    });

    /**
     * The answers that save to `.env` and then run.
     *
     * @param {boolean} [saveRest] - The answer when something cannot be saved.
     *
     * @returns {object} Answers by question.
     */
    const savingThenRunning = (saveRest = true) => {
        const decisions = ['save', 'run'];

        return {
            _filtering: true,
            _review: () => decisions.shift(),
            _overwriteEnv: true,
            _saveSecrets: true,
            _saveRest: saveRest,
        };
    };

    /**
     * Run the command itself, with no options and nothing but the saved file.
     *
     * @returns {Promise<object>} The options the run was given.
     */
    const runWithFileAlone = async () => {
        for (const key of Object.keys(process.env)) {
            if (key.startsWith('BSI_')) delete process.env[key];
        }
        Object.assign(process.env, dotenv.parse(await readFile(join(dir, '.env'))));
        run.mockClear();
        await leafCommandAt(path).exitOverride().parseAsync([], { from: 'user' });
        expect(run).toHaveBeenCalledTimes(1);

        return run.mock.calls[0][0];
    };

    test('one value of each filter is in the next run', async () => {
        const one = {
            excludeSheetTitle: 'Sales overview',
            blurSheetTitle: '"Margins, 2026"',
            excludeSheetTag: "it's",
            blurSheetTag: 'Not ready',
            excludeSheetNumber: '3',
            blurSheetNumber: '4',
            blurSheetStatus: ['public'],
        };
        const { options, asked } = await wizard({
            ...start,
            typed: { ...savingThenRunning(), ...one, appid: 'app-a app-b' },
        });
        const next = await runWithFileAlone();

        expect(asked).not.toHaveProperty('_saveRest');
        expect(options.blurSheetTitle).toEqual(['Margins, 2026']);
        for (const key of ['appid', ...Object.keys(one)]) {
            expect([key, next[key]]).toEqual([key, options[key]]);
        }
    });

    test('several are not, and the file and the question before it say so', async () => {
        const several = {
            excludeSheetTitle: 'Sales overview, Margins',
            blurSheetTitle: 'Sales overview, Margins',
            excludeSheetTag: 'a b, c',
            blurSheetTag: 'a b, c',
            excludeSheetNumber: '1, 2',
            blurSheetNumber: '3, 4',
            excludeSheetStatus: ['published', 'public'],
            blurSheetStatus: ['published', 'public'],
        };
        await writeFile('.env', `${prefix}BLUR_SHEET_TITLE='Old'\nUNRELATED=1\n`);
        const { options, asked, written } = await wizard({
            ...start,
            typed: { ...savingThenRunning(), ...several },
        });
        const file = await readFile('.env', 'utf8');
        const next = await runWithFileAlone();
        const command = leafCommandAt(path);

        expect(asked._saveRest.default).toBe(false);
        for (const key of Object.keys(several)) {
            const option = command.options.find((each) => each.attributeName() === key);

            expect(options[key]).toHaveLength(2);
            expect([key, next[key] ?? []]).toEqual([key, []]);
            expect(file).toContain(`# ${option.envVar} could not be written: `);
            expect(file).toContain(`with ${option.long}.`);
            expect(written).toContain(`    ${option.long}: it has several values`);
        }
        expect(written).toContain('then get readable thumbnails.');
        expect(dotenv.parse(file)).toMatchObject({ UNRELATED: '1', [`${prefix}APP_ID`]: 'app-a' });
    });

    test('a no to saving the rest leaves no file, and goes back to the review', async () => {
        const { options } = await wizard({
            ...start,
            typed: { ...savingThenRunning(false), blurSheetNumber: '3, 4' },
        });

        await expect(stat(join(dir, '.env'))).rejects.toThrow('ENOENT');
        expect(options.blurSheetNumber).toEqual(['3', '4']);
    });

    test('a credential in the file stays after a no to credentials, and the wizard says so', async () => {
        const name = start.platform === 'qseow' ? 'LOGON_PWD' : 'APIKEY';
        await writeFile('.env', `${prefix}${name}='real one'\n`);
        const { written } = await wizard({
            ...start,
            typed: {
                ...savingThenRunning(),
                _filtering: false,
                _saveSecrets: false,
                ...(start.platform === 'qseow'
                    ? { skipLogin: false, logonuserdir: 'ACME', logonuserid: 'joe', logonpwd: 'x' }
                    : {}),
            },
        });

        expect(dotenv.parse(await readFile('.env'))[`${prefix}${name}`]).toBe('real one');
        expect(written).toContain(
            `Credentials that were in the file already have not been changed: ${prefix}${name}.`
        );
    });

    test('a filter emptied in the wizard goes from the file, one not asked about stays', async () => {
        await writeFile(
            '.env',
            `${prefix}BLUR_SHEET_TITLE='Old'\n${prefix}BLUR_SHEET_TAG='Keep'\n`
        );
        // Only the title reaches this run: the tag is in the file, and no question came up for it.
        const { options, written } = await wizard({
            ...start,
            env: { BLUR_SHEET_TITLE: 'Old' },
            typed: { ...savingThenRunning(), _filtering: false, blurSheetTitle: '' },
        });

        expect(options.blurSheetTitle ?? []).toEqual([]);
        expect(dotenv.parse(await readFile('.env'))).toMatchObject({
            [`${prefix}BLUR_SHEET_TAG`]: 'Keep',
        });
        expect(await readFile('.env', 'utf8')).not.toContain(`${prefix}BLUR_SHEET_TITLE`);
        expect(written).toContain(`removed from it: ${prefix}BLUR_SHEET_TITLE.`);
    });
});

test.each(['qseow', 'qscloud'])(
    '%s: every option that takes any text, several times, is asked about as names',
    async (platform) => {
        const { default: wizardOf } = await import(
            `../../commands/${platform}/create-sheet-thumbnails.interactive.js`
        );
        const command = leafCommandAt(PLATFORMS[platform].path);
        const free = wizardOf
            .refine(specsFromCommand(command, { env: {} }))
            .filter(({ type, option }) => type === 'list' && !option.parseArg);

        expect(free.map(({ key }) => key).sort()).toEqual([...NAME_QUESTIONS].sort());
        for (const spec of free) {
            expect(spec.split('a b, c')).toEqual(['a b', 'c']);
        }
    }
);
