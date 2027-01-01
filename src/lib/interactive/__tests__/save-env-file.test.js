import { describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { chmod, mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import dotenv from 'dotenv';
import { formatEnvFile, SECRET_PLACEHOLDER, quoteEnvValue } from '../render-env-file.js';
import { saveEnvFile, ENV_FILE, BACKUP_FILE } from '../save-env-file.js';
import { specsFromCommand } from '../option-introspect.js';
import { leafCommandAt } from '../command-tree.js';
import { resolveAppTags } from '../../qseow/qseow-preflight.js';

const PATH = 'qscloud create-sheet-thumbnails';
const specs = () => specsFromCommand(leafCommandAt(PATH), { env: {} });

const ANSWERS = {
    tenanturl: 'acme.eu.qlikcloud.com',
    apikey: 'super-secret-key',
    appid: ['app-a', 'app-b'],
    imagedir: './shots',
};

let dir;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bsi-env-'));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

/**
 * A runtime that answers the confirmations in order and records what it wrote.
 *
 * @param {boolean[]} answers - Answers to the confirmations, in order.
 *
 * @returns {object} A runtime plus the questions it was asked.
 */
const runtimeAnswering = (answers) => {
    const asked = [];
    const written = [];
    const queue = [...answers];

    return {
        asked,
        written,
        output: () => written.join(''),
        write: (text) => written.push(text),
        ask: async (spec) => {
            asked.push(spec.key);

            return queue.shift();
        },
    };
};

const theme = { style: { error: (t) => t, help: (t) => t } };

describe('formatEnvFile', () => {
    test('writes the environment variable each option declares', () => {
        const file = formatEnvFile(PATH, specs(), ANSWERS);

        // Quoted, because bare values are silently lossy - dotenv reads
        // everything after an unquoted '#' as a comment. See quoteEnvValue.
        expect(file).toContain("BSI_QSCLOUD_CST_TENANTURL='acme.eu.qlikcloud.com'");
        expect(file).toContain("BSI_QSCLOUD_CST_IMAGE_DIR='./shots'");
    });

    test('joins a variadic value with commas, not spaces', () => {
        // Commander wraps an environment variable in a one-element array without
        // splitting it, so a space-separated list would come back as one value.
        // Commas are what --appid's parser splits on - the trap #895 fixed.
        expect(formatEnvFile(PATH, specs(), ANSWERS)).toContain("APP_ID='app-a,app-b'");
    });

    test('leaves credentials out by default, with a placeholder and an explanation', () => {
        const file = formatEnvFile(PATH, specs(), ANSWERS);

        expect(file).not.toContain('super-secret-key');
        expect(file).toContain(SECRET_PLACEHOLDER);
        expect(file).toContain('deliberately not written');
    });

    test('writes credentials only when asked to', () => {
        const file = formatEnvFile(PATH, specs(), ANSWERS, { includeSecrets: true });

        expect(file).toContain('super-secret-key');
        expect(file).not.toContain(SECRET_PLACEHOLDER);
    });

    test('names the command it was written for', () => {
        expect(formatEnvFile(PATH, specs(), ANSWERS)).toContain(`butler-sheet-icons ${PATH}`);
    });
});

describe('a saved file reads back as what was saved', () => {
    // The property the module claims: a saved file reproduces the run, rather
    // than approximately reproducing it. Asserting substrings is not enough -
    // writing values bare passed every such test while dotenv silently
    // truncated `pass#word` to `pass`.
    const AWKWARD = {
        tenanturl: 'acme.eu.qlikcloud.com',
        apikey: 'pass#word',
        contentlibrary: 'Butler sheet thumbnails',
        imagedir: './img with spaces/',
        appid: ['app-a', 'app-b'],
    };

    test.each([
        ['a hash, which starts a comment when unquoted', 'apikey', 'pass#word'],
        ['surrounding spaces, which are otherwise stripped', 'imagedir', '  ./img  '],
        ['a double quote', 'apikey', 'pa"ss'],
        ['a single quote', 'apikey', "pa'ss"],
        ['a backslash', 'imagedir', String.raw`C:\Qlik\img`],
        ['an equals sign', 'apikey', 'a=b=c'],
        ['a newline', 'apikey', 'line1\nline2'],
    ])('survives %s', (_label, key, value) => {
        const file = formatEnvFile(
            PATH,
            specs(),
            { ...AWKWARD, [key]: value },
            {
                includeSecrets: true,
            }
        );
        const parsed = dotenv.parse(Buffer.from(file));
        const envVar = specs().find((spec) => spec.key === key).option.envVar;

        expect(parsed[envVar]).toBe(value);
    });

    test('a variadic value reads back as the same list', () => {
        const file = formatEnvFile(PATH, specs(), AWKWARD, { includeSecrets: true });
        const parsed = dotenv.parse(Buffer.from(file));

        expect(parsed.BSI_QSCLOUD_CST_APP_ID).toBe('app-a,app-b');
    });

    test('every written value reads back identically', () => {
        const file = formatEnvFile(PATH, specs(), AWKWARD, { includeSecrets: true });
        const parsed = dotenv.parse(Buffer.from(file));

        expect(parsed.BSI_QSCLOUD_CST_TENANTURL).toBe(AWKWARD.tenanturl);
        expect(parsed.BSI_QSCLOUD_CST_APIKEY).toBe(AWKWARD.apikey);
        expect(parsed.BSI_QSCLOUD_CST_CONTENT_LIBRARY ?? parsed.BSI_QSCLOUD_CST_IMAGE_DIR).toBe(
            AWKWARD.imagedir
        );
    });

    test('says so rather than lying when a value cannot be represented', () => {
        // A newline plus both quote characters has no faithful form in dotenv.
        // Writing something that reads back wrong is the failure being avoided.
        const impossible = `line1\nhas'both"quotes`;
        const file = formatEnvFile(
            PATH,
            specs(),
            { ...AWKWARD, apikey: impossible },
            {
                includeSecrets: true,
            }
        );

        expect(dotenv.parse(Buffer.from(file)).BSI_QSCLOUD_CST_APIKEY).toBeUndefined();
        expect(file).toContain('could not be written');
    });
});

describe('several tags in a saved file (issue #1093)', () => {
    const TAG_PATH = 'qseow create-sheet-thumbnails';
    const TAG_VARIABLE = 'BSI_QSEOW_CST_QLIKSENSE_TAG';
    const tagSpecs = () => specsFromCommand(leafCommandAt(TAG_PATH), { env: {} });
    const ON_THE_SERVER = ['North, south', 'Sales', 'Finance'];

    let before;

    beforeEach(() => {
        before = process.env[TAG_VARIABLE];
        delete process.env[TAG_VARIABLE];
    });

    afterEach(() => {
        delete process.env[TAG_VARIABLE];
        if (before !== undefined) {
            process.env[TAG_VARIABLE] = before;
        }
    });

    /**
     * The tags that the next run selects its apps by, with this file in place.
     *
     * @param {string} file - The contents of the file.
     *
     * @returns {Promise<{tags: string[], missing: string[]}>} The tags, and those not found.
     */
    const tagsOfNextRun = async (file) => {
        Object.assign(process.env, dotenv.parse(Buffer.from(file)));
        const reader = new Command();
        reader.addOption(tagSpecs().find((spec) => spec.key === 'qliksensetag').option);
        reader.parse([], { from: 'user' });

        const qrsClient = {
            Get: async (url) => ({
                statusCode: 200,
                body: {
                    value: ON_THE_SERVER.filter((tag) =>
                        decodeURIComponent(url).includes(`name eq '${tag}'`)
                    ).length,
                },
            }),
        };

        return resolveAppTags(reader.opts(), { qrsClient });
    };

    test.each([
        ['several', ['Sales', 'Finance']],
        ['one with a comma in its name', ['North, south']],
    ])('%s: the next run uses the same tags', async (_case, qliksensetag) => {
        const file = formatEnvFile(TAG_PATH, tagSpecs(), { qliksensetag });

        await expect(tagsOfNextRun(file)).resolves.toEqual({ tags: qliksensetag, missing: [] });
    });

    test('one with a comma next to another is not saved, and an earlier value goes', async () => {
        await writeFile(join(dir, ENV_FILE), `${TAG_VARIABLE}='Finance'\nOTHER='kept'\n`);

        await saveEnvFile({
            commandPath: TAG_PATH,
            specs: tagSpecs(),
            answers: { qliksensetag: ['North, south', 'Sales'] },
            runtime: runtimeAnswering([true, true, true]),
            theme,
            cwd: dir,
        });
        const file = await readFile(join(dir, ENV_FILE), 'utf8');

        expect(file).toContain(`# ${TAG_VARIABLE} could not be written`);
        expect(dotenv.parse(Buffer.from(file))).toEqual({ OTHER: 'kept' });
        await expect(tagsOfNextRun(file)).resolves.toEqual({ tags: [], missing: [] });
    });
});

describe('every option that takes several values (issue #1355)', () => {
    const TWO = {
        appid: ['app-a', 'app-b'],
        collectionid: ['coll-1', 'coll-2'],
        qliksensetag: ['Sales overview', 'Margins'],
        SheetStatus: ['published', 'public'],
        SheetNumber: ['1', '2'],
        SheetTitle: ['Sales overview', 'Margins'],
        SheetTag: ['Sales overview', 'Margins'],
    };
    const CASES = ['qseow', 'qscloud'].flatMap((platform) => {
        const path = `${platform} create-sheet-thumbnails`;

        return specsFromCommand(leafCommandAt(path), { env: {} })
            .filter((spec) => spec.variadic)
            .map((spec) => ({
                path,
                key: spec.key,
                spec,
                two: TWO[spec.key.replace(/^(exclude|blur)/, '')],
                saved: ['appid', 'collectionid', 'qliksensetag'].includes(spec.key),
            }));
    });

    /**
     * What the option holds in the next run, with only this file in place.
     *
     * @param {object} spec - The question about the option.
     * @param {string} file - The contents of the file.
     *
     * @returns {unknown} The value, undefined when the file has none.
     */
    const nextRun = (spec, file) => {
        const before = process.env;
        process.env = { ...dotenv.parse(Buffer.from(file)) };

        try {
            return new Command()
                .addOption(spec.option)
                .parse([], { from: 'user' })
                .getOptionValue(spec.key);
        } finally {
            process.env = before;
        }
    };

    test('they are all here', () => {
        expect(CASES).toHaveLength(20);
        expect(CASES.every(({ two }) => two?.length === 2)).toBe(true);
    });

    test.each(CASES)('$path $key: one value comes back', ({ path, key, spec, two }) => {
        const file = formatEnvFile(path, [spec], { [key]: [two[0]] }, { env: {} });

        expect(nextRun(spec, file)).toEqual([two[0]]);
        expect(file).toContain('# options at all.');
    });

    test.each(CASES)('$path $key: two come back, or are missing', (args) => {
        const { path, key, spec, two, saved } = args;
        const file = formatEnvFile(path, [spec], { [key]: two }, { env: {} });
        const read = nextRun(spec, file);

        if (saved) {
            // The run itself splits tags, after asking the server.
            expect(key === 'qliksensetag' ? read[0].split(',') : read).toEqual(two);
            expect(file).toContain('# options at all.');
        } else {
            expect(read ?? []).toEqual([]);
            expect(file).toContain(
                `# ${spec.option.envVar} could not be written: it has several values, and the variable can hold only one. Give it on the command line, with ${spec.option.long}.`
            );
            expect(file).not.toContain('# options at all.');
        }
    });

    test('a single value that would come back changed is not saved', () => {
        const title = specs().find((spec) => spec.key === 'blurSheetTitle');
        // Single quote: double quotes around it. There, `\\n` is read as a line break.
        const file = formatEnvFile(PATH, [title], { blurSheetTitle: [String.raw`it's C:\new`] });

        expect(dotenv.parse(Buffer.from(file))).toEqual({});
        expect(file).toContain('characters that a .env file cannot hold');
    });
});

describe('what cannot be saved is said before saving', () => {
    const TITLE = 'BSI_QSCLOUD_CST_BLUR_SHEET_TITLE';
    const answers = {
        tenanturl: 'acme.eu.qlikcloud.com',
        blurSheetTitle: ['Sales overview', 'Margins'],
        excludeSheetNumber: ['1', '2'],
    };
    const save = async (runtime, more = {}) =>
        saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers,
            runtime,
            theme,
            cwd: dir,
            ...more,
        });

    test('a no leaves everything as it was', async () => {
        const before = `${TITLE}='Old'\n`;
        await writeFile(join(dir, ENV_FILE), before);
        const runtime = runtimeAnswering([true, false, false]);

        expect(await save(runtime)).toEqual({ saved: false, path: join(dir, ENV_FILE) });
        expect(runtime.asked).toEqual(['_overwriteEnv', '_saveSecrets', '_saveRest']);
        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toBe(before);
        await expect(stat(join(dir, BACKUP_FILE))).rejects.toThrow('ENOENT');

        // The options by name, and what it means for the sheets to blur.
        expect(runtime.output()).toContain('--blur-sheet-title: it has several values');
        expect(runtime.output()).toContain('--exclude-sheet-number: it has several values');
        expect(runtime.output()).toContain(
            'The sheets to blur with --blur-sheet-title then get readable thumbnails.'
        );
    });

    test('a password that cannot be saved is not said to be on the command line', async () => {
        const runtime = runtimeAnswering([true, false]);
        await save(runtime, { answers: { apikey: `p"w'd` } });

        expect(runtime.output()).toContain('Set BSI_QSCLOUD_CST_APIKEY in another way');
        expect(runtime.output()).not.toContain('Use the command line');
        expect(runtime.output()).not.toContain(`p"w'd`);
    });

    test('with no file there, a no makes none', async () => {
        expect((await save(runtimeAnswering([false, false]))).saved).toBe(false);
        await expect(stat(join(dir, ENV_FILE))).rejects.toThrow('ENOENT');
    });

    test('no is the default, and blurring is only named when it is about blurring', async () => {
        const configs = [];
        const runtime = runtimeAnswering([false, false]);
        const { ask } = runtime;
        runtime.ask = (spec, config) => {
            configs.push([spec.key, config.default]);
            return ask(spec);
        };
        await save(runtime, { answers: { excludeSheetNumber: ['1', '2'] } });

        expect(configs).toContainEqual(['_saveRest', false]);
        expect(runtime.output()).not.toContain('readable');
    });

    test('a yes saves the rest, and no older value stays', async () => {
        await writeFile(join(dir, ENV_FILE), `${TITLE}='Older'\nX=1\n${TITLE}='Old'\n`);
        const runtime = runtimeAnswering([true, false, true]);

        expect((await save(runtime)).saved).toBe(true);
        const file = await readFile(join(dir, ENV_FILE), 'utf8');
        expect(dotenv.parse(Buffer.from(file))).toEqual({
            X: '1',
            BSI_QSCLOUD_CST_TENANTURL: 'acme.eu.qlikcloud.com',
        });
        expect(file.match(/could not be written/g)).toHaveLength(2);
        expect(runtime.output()).toContain(`1 setting(s) will be removed from it: ${TITLE}.`);
        expect(runtime.output()).toContain(
            '1 setting(s) belonging to this command will be updated'
        );
    });

    test('nothing is asked when everything can be saved', async () => {
        const runtime = runtimeAnswering([false]);

        expect((await save(runtime, { answers: ANSWERS })).saved).toBe(true);
        expect(runtime.asked).toEqual(['_saveSecrets']);
    });

    test('an old value that cannot be taken out stops the save before any question', async () => {
        // dotenv reads this form, and the merge does not follow it.
        const before = `${TITLE}: Old\n`;
        await writeFile(join(dir, ENV_FILE), before);
        const runtime = runtimeAnswering([]);

        await expect(save(runtime)).rejects.toThrow(`the old value of ${TITLE} could not be taken`);
        expect(runtime.asked).toEqual([]);
        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toBe(before);
    });
});

describe('an answer that was emptied', () => {
    const STATUS = 'BSI_QSCLOUD_CST_BLUR_SHEET_STATUS';
    const save = (asked) =>
        saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: { blurSheetStatus: [] },
            asked,
            runtime: runtimeAnswering([true, false]),
            theme,
            cwd: dir,
        });

    test.each([
        ['asked about: its setting goes', new Set(['blurSheetStatus']), ''],
        ['not asked about: its setting stays', new Set(['blurSheetTitle']), `${STATUS}='public'\n`],
        ['not known whether it was asked about: it stays', undefined, `${STATUS}='public'\n`],
    ])('%s', async (_case, asked, left) => {
        await writeFile(join(dir, ENV_FILE), `${STATUS}='public'\nX=1\n`);
        await save(asked);

        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toBe(`${left}X=1\n`);
    });
});

describe('credentials that are in the file already (issue #1359)', () => {
    const PLATFORMS = [
        ['qseow', 'BSI_QSEOW_CST_LOGON_PWD', 'logonpwd', { host: 'sense.acme.com' }],
        ['qscloud', 'BSI_QSCLOUD_CST_APIKEY', 'apikey', { tenanturl: 'acme.eu.qlikcloud.com' }],
    ];
    const read = async (name) => dotenv.parse(await readFile(join(dir, name)));

    describe.each(PLATFORMS)('%s', (platform, NAME, key, others) => {
        const path = `${platform} create-sheet-thumbnails`;
        const save = async (confirmations) => {
            const runtime = runtimeAnswering(confirmations);
            const result = await saveEnvFile({
                commandPath: path,
                specs: specsFromCommand(leafCommandAt(path), { env: {} }),
                answers: { ...others, [key]: 'typed in the wizard' },
                runtime,
                theme,
                cwd: dir,
            });

            return { ...result, written: runtime.output() };
        };

        test('two saves without credentials leave them in both files', async () => {
            await writeFile(join(dir, ENV_FILE), `${NAME}='real one'\n`);

            const first = await save([true, false]);
            const second = await save([true, false]);

            expect((await read(ENV_FILE))[NAME]).toBe('real one');
            expect((await read(BACKUP_FILE))[NAME]).toBe('real one');
            expect(first.kept).toEqual([NAME]);
            expect(second.kept).toEqual([NAME]);
            expect(first.written).toContain('. 1 setting(s) belonging to this command');
        });

        test.each([
            ['over several lines', `${NAME}="one\ntwo"\nX=1\n`, 'one\ntwo'],
            ['in backticks', `${NAME}=\`o'n"e\`\n`, `o'n"e`],
            ['given twice', `${NAME}=old\nX=1\nexport ${NAME}='used'\n`, 'used'],
            ['in a form the merge does not follow', `${NAME}: real\n`, 'real'],
        ])('one written %s is left as it is', async (_how, before, value) => {
            await writeFile(join(dir, ENV_FILE), before);
            const { kept } = await save([true, false]);
            const file = await readFile(join(dir, ENV_FILE), 'utf8');

            expect(kept).toEqual([NAME]);
            expect(file.startsWith(before)).toBe(true);
            expect(file).not.toContain(SECRET_PLACEHOLDER);
            expect((await read(ENV_FILE))[NAME]).toBe(value);
        });

        test.each([
            ['no such variable', 'X=1\n'],
            ['an empty one', `${NAME}=\n`],
            ['a value and then an empty one, which is what counts', `${NAME}=old\n${NAME}=\n`],
            ['the placeholder', `${NAME}='${SECRET_PLACEHOLDER}'\n`],
        ])('a file with %s gets the placeholder', async (_what, before) => {
            await writeFile(join(dir, ENV_FILE), before);
            const { kept } = await save([true, false]);

            expect(kept).toEqual([]);
            expect((await read(ENV_FILE))[NAME]).toBe(SECRET_PLACEHOLDER);
        });

        test('a yes replaces it', async () => {
            await writeFile(join(dir, ENV_FILE), `${NAME}='real one'\n`);
            const { kept } = await save([true, true]);

            expect(kept).toEqual([]);
            expect((await read(ENV_FILE))[NAME]).toBe('typed in the wizard');
        });

        test('a new file gets the placeholder', async () => {
            expect((await save([false])).kept).toEqual([]);
            expect((await read(ENV_FILE))[NAME]).toBe(SECRET_PLACEHOLDER);
        });
    });
});

describe('quoteEnvValue', () => {
    test('leaves a plain value readable rather than over-quoting', () => {
        expect(quoteEnvValue('chrome')).toBe("'chrome'");
    });

    test('gives up rather than corrupting the impossible case', () => {
        expect(quoteEnvValue(`a\nb'c"d`)).toBeUndefined();
    });
});

describe('saveEnvFile', () => {
    test('writes the file when none is there, asking only about credentials', async () => {
        const runtime = runtimeAnswering([false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(result.saved).toBe(true);
        expect(runtime.asked).toEqual(['_saveSecrets']);
        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toContain('BSI_QSCLOUD_CST_TENANTURL');
    });

    test('asks a second time before replacing a file that already exists', async () => {
        // The whole point of the extra confirmation: a .env in a working
        // directory holds settings for every command run from it, so replacing
        // it wholesale can destroy work unrelated to this wizard.
        await writeFile(join(dir, ENV_FILE), 'SOMETHING_ELSE=keep me\n', 'utf8');
        const runtime = runtimeAnswering([true, false]);

        await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(runtime.asked).toEqual(['_overwriteEnv', '_saveSecrets']);
    });

    test('declining the overwrite leaves the existing file untouched', async () => {
        await writeFile(join(dir, ENV_FILE), 'SOMETHING_ELSE=keep me\n', 'utf8');
        const runtime = runtimeAnswering([false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(result.saved).toBe(false);
        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toBe('SOMETHING_ELSE=keep me\n');
    });

    test('keeps every setting the command does not own', async () => {
        // The whole point of merging. A .env holds settings for every Butler
        // Sheet Icons command run from that directory, plus whatever the
        // operator put there themselves; saving one command's answers must not
        // cost them the rest.
        await writeFile(
            join(dir, ENV_FILE),
            ['# my notes', 'BSI_QSEOW_CST_HOST=sense.acme.com', 'UNRELATED=keep me'].join('\n') +
                '\n',
            'utf8'
        );
        const runtime = runtimeAnswering([true, false]);

        await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        const after = await readFile(join(dir, ENV_FILE), 'utf8');
        expect(after).toContain('# my notes');
        expect(after).toContain('BSI_QSEOW_CST_HOST=sense.acme.com');
        expect(after).toContain('UNRELATED=keep me');
        expect(after).toContain("BSI_QSCLOUD_CST_TENANTURL='acme.eu.qlikcloud.com'");
    });

    test('updates a setting it owns rather than appending a second copy', async () => {
        await writeFile(join(dir, ENV_FILE), 'BSI_QSCLOUD_CST_TENANTURL=old.tenant\n', 'utf8');
        const runtime = runtimeAnswering([true, false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        const after = await readFile(join(dir, ENV_FILE), 'utf8');
        expect(after).not.toContain('old.tenant');
        expect(result.updated).toContain('BSI_QSCLOUD_CST_TENANTURL');
        expect(dotenv.parse(Buffer.from(after)).BSI_QSCLOUD_CST_TENANTURL).toBe(
            'acme.eu.qlikcloud.com'
        );
    });

    test('names how many settings will change rather than threatening the file', async () => {
        await writeFile(join(dir, ENV_FILE), 'UNRELATED=keep me\n', 'utf8');
        const runtime = runtimeAnswering([false]);

        await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(runtime.output()).toContain('everything else in the file is left untouched');
    });

    test('copies the previous contents to .env.bak before replacing them', async () => {
        // Consenting to an overwrite should be recoverable, not final.
        await writeFile(join(dir, ENV_FILE), 'SOMETHING_ELSE=keep me\n', 'utf8');
        const runtime = runtimeAnswering([true, false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(result.backupPath).toBe(join(dir, BACKUP_FILE));
        expect(await readFile(join(dir, BACKUP_FILE), 'utf8')).toBe('SOMETHING_ELSE=keep me\n');
        expect(await readFile(join(dir, ENV_FILE), 'utf8')).toContain('BSI_QSCLOUD_CST_TENANTURL');
    });

    test('writes no backup when there was nothing to back up', async () => {
        const runtime = runtimeAnswering([false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(result.backupPath).toBeUndefined();
        await expect(stat(join(dir, BACKUP_FILE))).rejects.toThrow();
    });

    // Windows has no POSIX permission bits - Node reports 0o666 whatever the
    // file was created with - so this asserts something about the operating
    // system rather than about the code when it runs there.
    const posixOnly = process.platform === 'win32' ? test.skip : test;

    posixOnly('restricts permissions when credentials were written', async () => {
        const runtime = runtimeAnswering([true]);

        await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        const mode = (await stat(join(dir, ENV_FILE))).mode & 0o777;
        expect(mode).toBe(0o600);
    });

    describe('the permissions of a file that is there already', () => {
        const savedOver = async (before, secrets) => {
            await writeFile(join(dir, ENV_FILE), "OTHER_KEY='not ours'\n");
            await chmod(join(dir, ENV_FILE), before);
            await saveEnvFile({
                commandPath: PATH,
                specs: specs(),
                answers: ANSWERS,
                runtime: runtimeAnswering([true, secrets]),
                theme,
                cwd: dir,
            });

            return Promise.all(
                [ENV_FILE, BACKUP_FILE].map(
                    async (name) => (await stat(join(dir, name))).mode & 0o777
                )
            );
        };

        posixOnly.each([0o600, 0o640, 0o644, 0o400])(
            'without credentials they stay as they were (%#)',
            async (before) => {
                expect(await savedOver(before, false)).toEqual([before, before]);
            }
        );

        posixOnly('with credentials the file is closed to others', async () => {
            expect(await savedOver(0o644, true)).toEqual([0o600, 0o644]);
        });

        posixOnly('with credentials a stricter mode stays too', async () => {
            expect(await savedOver(0o400, true)).toEqual([0o400, 0o400]);
        });
    });

    test('reports whether credentials went in, so the caller can say so', async () => {
        const runtime = runtimeAnswering([false]);

        const result = await saveEnvFile({
            commandPath: PATH,
            specs: specs(),
            answers: ANSWERS,
            runtime,
            theme,
            cwd: dir,
        });

        expect(result.includedSecrets).toBe(false);
    });
});
