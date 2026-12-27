import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build as esbuild } from 'esbuild';

import {
    ALLOWED_LICENCES,
    thirdPartyNotices,
    WITHOUT_A_FILE,
    writeThirdPartyNotices,
} from '../../scripts/lib/third-party-notices.mjs';

// The licence texts that every download carries, which scripts/bundle.mjs has
// scripts/lib/third-party-notices.mjs make from what esbuild bundled. Issue #1334.
//
// Most of these run against throwaway checkouts with a few made-up packages in them. The last ones
// read the packages that are really installed, so that a new dependency with no licence text is
// found on its own pull request.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const TEXTS = join(ROOT, 'scripts', 'lib', 'licence-texts');

const MIT = readFileSync(join(TEXTS, 'MIT.txt'), 'utf8').trim();
const ISC =
    'Permission to use, copy, modify, and/or distribute this software for any\npurpose with or without fee is hereby granted.';
const GPL = 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007';
const NODE = 'Node.js is licensed for use as follows:\n\nThe terms of Node.js.\n';

/** What goes above and below a section's title. */
const RULE = '-'.repeat(80);

let scratch;
let builds = 0;

beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'bsi-notices-'));
});

afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
});

/**
 * Write files, and the folders they are in.
 *
 * @param {string} dir - Where.
 * @param {Record<string, string|Buffer>} files - Their paths and contents.
 *
 * @returns {void} Nothing.
 */
const write = (dir, files) => {
    for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
    }
};

/**
 * Describe a package: MIT, with its own licence file, and one file of it in the bundle.
 *
 * @param {string} name - Its name.
 * @param {object} [changes] - What is different about this one.
 * @param {string} [changes.version] - Its version.
 * @param {object} [changes.manifest] - What its package.json says about the licence.
 * @param {Record<string, string|Buffer>} [changes.files] - Every file in it but package.json.
 * @param {string[]} [changes.bundled] - Which of them the bundle has.
 * @param {object|false} [changes.locked] - Its entry in the lockfile, or false for none.
 * @param {string} [changes.under] - The folder its `node_modules` is in, for a nested copy.
 *
 * @returns {object} The package, for {@link buildOf}.
 */
const pack = (name, changes = {}) => ({
    name,
    version: '1.0.0',
    manifest: { license: 'MIT' },
    files: { LICENSE: `Copyright (c) 2020 The ${name} Authors\n\n${MIT}\n`, 'index.js': '' },
    bundled: ['index.js'],
    locked: {},
    under: '',
    ...changes,
});

/**
 * Lay out a checkout and a Node, as a build finds them.
 *
 * @param {object[]} packages - From {@link pack}. One without `files` is not installed.
 * @param {Record<string, string>} [node] - Node's files, relative to its folder.
 *
 * @returns {object} The build, as `thirdPartyNotices` takes it.
 */
const buildOf = (packages, node = { LICENSE: NODE }) => {
    const dir = join(scratch, String((builds += 1)));
    const root = join(dir, 'checkout');
    const lock = { '': {} };
    const inputs = { 'src/index.js': {} };

    for (const { name, version, manifest, files, bundled, locked, under } of packages) {
        const folder = `${under}node_modules/${name}`;

        if (files) {
            write(join(root, folder), {
                'package.json': JSON.stringify({ name, version, ...manifest }),
                ...files,
            });
        }

        if (locked) {
            lock[folder] = { version, ...locked };
        }

        for (const file of bundled) {
            inputs[`${folder}/${file}`] = {};
        }
    }

    write(root, {
        'package.json': JSON.stringify({ name: 'butler-sheet-icons', version: '9.9.9' }),
        'package-lock.json': JSON.stringify({ packages: lock }),
        LICENSE: `Copyright (c) 2017 The Authors\n\n${MIT}\n`,
    });
    write(join(dir, 'node'), { 'bin/node': '', ...node });

    return {
        metafile: { inputs },
        root,
        execPath: join(dir, 'node', 'bin', 'node'),
        nodeVersion: '24.0.0',
    };
};

/**
 * The list at the top of the file.
 *
 * @param {string} text - The file.
 *
 * @returns {string[][]} Each item's name and licence.
 */
const listed = (text) =>
    text
        .split('\n\n\n')[2]
        .split('\n')
        .map((line) => line.trim().split(/ {2,}/));

/**
 * The names in that list, without the program and Node.js.
 *
 * @param {string} text - The file.
 *
 * @returns {string[]} The packages, in the order they are listed.
 */
const packagesIn = (text) =>
    listed(text)
        .slice(2)
        .map(([title]) => title);

/**
 * What the file has below an item's heading.
 *
 * @param {string} text - The file.
 * @param {string} title - The item, with its version.
 *
 * @returns {string|undefined} The text, or undefined when there is no such section.
 */
const sectionOf = (text, title) =>
    text
        .split(`${RULE}\n${title}\nLicence: `)[1]
        ?.split(`\n\n\n${RULE}\n`)[0]
        .replace(/^.*\n-+\n\n/, '')
        .trimEnd();

/**
 * The section of a build's only package.
 *
 * @param {string} name - The package.
 * @param {object} changes - As {@link pack} takes them.
 *
 * @returns {string} What the file has below its heading.
 */
const textFor = (name, changes) =>
    sectionOf(thirdPartyNotices(buildOf([pack(name, changes)])).text, `${name} 1.0.0`);

describe('what is listed', () => {
    test('opens with the program itself and Node.js, and then has the packages by name', () => {
        const { text, count } = thirdPartyNotices(
            buildOf([
                pack('zeta', { version: '2.1.0' }),
                pack('Beta'),
                pack('alpha', {
                    manifest: { license: 'ISC' },
                    files: { LICENSE: `Copyright 2019 A\n\n${ISC}`, 'index.js': '' },
                }),
                pack('@scope/part'),
            ])
        );

        expect(text.split('\n')[0]).toBe(
            'The licences of Butler Sheet Icons 9.9.9, and of the software it is built with'
        );
        expect(listed(text)).toEqual([
            ['Butler Sheet Icons 9.9.9', 'MIT'],
            ['Node.js 24.0.0', 'MIT, and the licences of what Node.js includes'],
            ['@scope/part 1.0.0', 'MIT'],
            ['alpha 1.0.0', 'ISC'],
            ['Beta 1.0.0', 'MIT'],
            ['zeta 2.1.0', 'MIT'],
        ]);
        expect(count).toBe(6);
        // And every one of them has its text further down.
        expect(listed(text).filter(([title]) => !sectionOf(text, title))).toEqual([]);
        expect(sectionOf(text, 'Butler Sheet Icons 9.9.9')).toContain('2017 The Authors');
        expect(sectionOf(text, 'Node.js 24.0.0')).toContain('The terms of Node.js.');
    });

    test('takes the packages from the bundle and from the lockfile, because neither has them all', () => {
        const { text } = thirdPartyNotices(
            buildOf([
                // As `has-flag`: a development package that something bundled picks up.
                pack('only-in-the-bundle', { locked: { dev: true } }),
                // As `color`: built into another package before that was published.
                pack('only-in-the-lockfile', { bundled: [] }),
                pack('a-build-tool', { locked: { dev: true }, bundled: [] }),
            ])
        );

        expect(packagesIn(text)).toEqual([
            'only-in-the-bundle 1.0.0',
            'only-in-the-lockfile 1.0.0',
        ]);
    });

    test('does without an optional package npm did not install here, and not without any other', () => {
        const missing = (name, locked) => pack(name, { files: undefined, bundled: [], locked });
        const optional = [
            missing('for-another-platform', { optional: true }),
            missing('optional-and-for-development', { devOptional: true }),
            missing('a-peer', { peer: true }),
        ];

        expect(packagesIn(thirdPartyNotices(buildOf([pack('left'), ...optional])).text)).toEqual([
            'left 1.0.0',
        ]);
        expect(() => thirdPartyNotices(buildOf([pack('left'), missing('gone', {})]))).toThrow(
            /node_modules.gone is not there, or not whole\. Run 'npm ci'\./
        );
    });

    test('has a package once for each version, with what the bundle has from every copy of it', () => {
        const holding = (file, notice) => ({
            files: { ...pack('twice').files, [file]: `/* ${notice} */` },
            bundled: [file],
        });
        const { text } = thirdPartyNotices(
            buildOf([
                pack('twice', holding('a.js', 'Copyright 2011 Somebody Else')),
                pack('twice', {
                    ...holding('b.js', 'Copyright 2012 A Third'),
                    under: 'node_modules/left/',
                }),
                pack('twice', { version: '2.0.0', under: 'node_modules/right/' }),
            ])
        );

        expect(packagesIn(text)).toEqual(['twice 1.0.0', 'twice 2.0.0']);
        expect(sectionOf(text, 'twice 1.0.0')).toMatch(
            /In a\.js:\n\nCopyright 2011 Somebody Else\n\nIn b\.js:\n\nCopyright 2012 A Third$/
        );
    });

    test('says nothing about where it was built, and the same in whichever order esbuild lists', () => {
        const notice = '/* Copyright 2011 Somebody Else */';
        const build = buildOf([
            pack('left', {
                files: { ...pack('left').files, 'b.js': notice, 'a.js': notice },
                bundled: ['b.js', 'a.js'],
            }),
            pack('right'),
        ]);
        const { text } = thirdPartyNotices(build);
        const reversed = Object.fromEntries(Object.entries(build.metafile.inputs).reverse());

        expect(text).not.toContain(scratch);
        expect(text).toContain('In a.js and 1 other file:');
        expect(thirdPartyNotices({ ...build, metafile: { inputs: reversed } }).text).toBe(text);
    });
});

describe('the text of a package', () => {
    test('is its own licence and notice files, whole, with their line ends tidied', () => {
        const text = textFor('left', {
            files: {
                'LICENSE.md': `\uFEFF\r\nCopyright (c) 2020 Ångström  \r\n\r\n${MIT}\r\n\r\n`,
                'NOTICE.txt': 'This product includes software of the Left Foundation.\n',
                'license.js': 'module.exports = "not a licence";',
                'licence-checker.json': '{}',
                'index.js': '',
            },
        });

        expect(text).toBe(
            `Copyright (c) 2020 Ångström\n\n${MIT}\n\nThis product includes software of the Left Foundation.`
        );
    });

    test('is made up for the few that have no licence file, from what their authors state', () => {
        const files = { 'index.js': '' };

        expect(textFor('omggif', { files })).toBe(`${WITHOUT_A_FILE.omggif.holder}\n\n${MIT}`);
        expect(textFor('puppeteer-core', { files, manifest: { license: 'Apache-2.0' } })).toMatch(
            /^Copyright 2017 Google Inc\.\n\n +Apache License\n[^]+END OF TERMS AND CONDITIONS/
        );
        // Once it has a file of its own, that is what counts.
        expect(textFor('omggif', {})).toContain('Copyright (c) 2020 The omggif Authors');
    });

    test.each([
        ['an object', 'left', { license: { type: 'MIT' } }],
        ['a list', 'left', { licenses: [{ type: 'MIT' }, { type: 'GPL-2.0' }] }],
        ['nothing, for the one package known to do so', 'exif-parser', {}],
    ])('is found whichever way package.json names the licence: %s', (_form, name, manifest) => {
        expect(textFor(name, { manifest })).toContain(`The ${name} Authors`);
    });
});

// A package can hold somebody else's code, with the notice in that source and nowhere else.
describe('a notice in a package’s source', () => {
    const own = pack('left').files.LICENSE;

    /**
     * What is added to a package's own text for the source it has in the bundle.
     *
     * @param {Record<string, string>} source - Its bundled files.
     *
     * @returns {string} The text after the package's own.
     */
    const added = (source) =>
        textFor('left', {
            files: { LICENSE: own, ...source },
            bundled: Object.keys(source),
        })
            .slice(own.trimEnd().length)
            .trim();

    test('is added whole, from a block and from a run of lines, and says which file has it', () => {
        expect(
            added({
                'a.js': '/*!\n * Tiny v1\n * Copyright (c) 2011 A. Nother\n *\n * All of it.\n */\nx();',
                'lib/b.js':
                    '// (c) 2012 B. Nother\n// Under the same terms.\n\n// A remark.\nx(); // no notice',
            })
        ).toBe(
            // The longest first.
            [
                'In lib/b.js:\n\n(c) 2012 B. Nother\nUnder the same terms.\n\nA remark.',
                'In a.js:\n\nTiny v1\nCopyright (c) 2011 A. Nother\n\nAll of it.',
            ].join('\n\n')
        );
    });

    test('is not added when the package’s own text has its copyright line already', () => {
        expect(added({ 'a.js': '/* Copyright (c) 2020   The left Authors. */' })).toBe('');
    });

    test.each([
        'Copyright Joyent, Inc. and other Node contributors.',
        'Copyright: 2012 A. Nother',
        'copyright: A. Nother',
        '@copyright A. Nother 2012',
        'COPYRIGHT Ångström AB',
    ])('is found without a (c) or a year in front: %s', (line) => {
        expect(added({ 'a.js': `// ${line}\n` })).toBe(`In a.js:\n\n${line}`);
    });

    test.each([
        'Reads the copyright field (c) of an image.',
        'Copyright information is in the header.',
        'COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM.',
        'Copyright Holder means whoever is named above.',
    ])('is not taken from a comment that only mentions copyright: %s', (line) => {
        expect(added({ 'a.js': `// ${line}\n` })).toBe('');
    });

    test('is added once, however many files repeat it', () => {
        const short = '/* Copyright (c) 2011 A. Nother */';
        const long = '/* Copyright (c) 2011 A. Nother\n * All of it. */';

        expect(added({ 'a.js': short, 'b.js': short, 'c.js': short })).toBe(
            'In a.js and 2 other files:\n\nCopyright (c) 2011 A. Nother'
        );
        expect(added({ 'a.js': short, 'b.js': long })).toBe(
            'In b.js:\n\nCopyright (c) 2011 A. Nother\nAll of it.'
        );
    });

    test('is added without what it says to a tool', () => {
        expect(
            added({
                'a.js': '/**\n * @license Copyright 2011 A. Nother\n * eslint-disable no-var\n * @preserve\n */',
                'b.js': '// @ts-nocheck\n// Copyright 2012 B. Nother\n',
            })
        ).toBe('In a.js:\n\nCopyright 2011 A. Nother\n\nIn b.js:\n\nCopyright 2012 B. Nother');
    });

    test('is read from comments alone, not from what looks like one inside a string', () => {
        expect(
            added({
                'a.js': 'glob("**/*.js", "// Copyright 2011 Nobody", "/* (c) 2012 Nobody */");',
            })
        ).toBe('');
    });

    test('is read from old scripts too, which are no modules', () => {
        expect(
            added({ 'a.js': '/* Copyright 2011 A. Nother */\nwith (x) { y = 010; }\nreturn;' })
        ).toBe('In a.js:\n\nCopyright 2011 A. Nother');
    });

    test('counts for the licence a package declares, as pako’s second one has to', () => {
        const zlib =
            "// (C) 1995-2013 Jean-loup Gailly and Mark Adler\n// This software is provided 'as-is', without any express or implied warranty.";
        const changes = {
            manifest: { license: '(MIT AND Zlib)' },
            files: { LICENSE: own, 'index.js': '', 'zlib.js': zlib },
        };

        expect(textFor('left', { ...changes, bundled: ['zlib.js'] })).toContain('Jean-loup Gailly');
        expect(() => textFor('left', changes)).toThrow(
            'left 1.0.0 declares (MIT AND Zlib), but the licence text it comes with is not that'
        );
    });
});

describe('what stops the build', () => {
    /**
     * A package whose licence file says something else than MIT's words.
     *
     * @param {string|Buffer} text - What it says.
     *
     * @returns {object} The change, for {@link pack}.
     */
    const saying = (text) => ({ files: { LICENSE: text, 'index.js': '' } });

    test.each([
        [
            'names no licence',
            { manifest: {} },
            'left 1.0.0 does not say which licence it is under.',
        ],
        [
            'is under a licence nobody has read',
            { manifest: { license: 'MPL-2.0' } },
            'left 1.0.0 is under MPL-2.0, which is not in ALLOWED_LICENCES.',
        ],
        [
            'names a licence that is a property of every object',
            { manifest: { license: 'constructor' } },
            'left 1.0.0 is under constructor, which is not in ALLOWED_LICENCES.',
        ],
        [
            'has no licence file, and is not in the list of those',
            { files: { 'index.js': '' } },
            'left 1.0.0 (MIT) has no licence file.',
        ],
        [
            'has another licence’s text',
            saying(`Copyright 2020 Left\n\n${ISC}`),
            "left 1.0.0 declares MIT, but the licence text it comes with is not that licence's.",
        ],
        [
            'has the GNU GPL beside the licence it declares',
            saying(`${MIT}\n\n${GPL}`),
            'left 1.0.0 declares MIT, and its licence text has a GNU General Public License in it',
        ],
        [
            'has a licence file in another encoding, which would garble the names in it',
            saying(Buffer.from('Copyright 2020 \xC5ngstr\xF6m', 'latin1')),
            'left could not be read: The encoded data was not valid',
        ],
    ])('a package that %s', (_what, changes, problem) => {
        expect(() => thirdPartyNotices(buildOf([pack('left', changes)]))).toThrow(problem);
    });

    test('a package without a licence file that changed its licence since its entry was written', () => {
        expect(() =>
            textFor('omggif', { files: { 'index.js': '' }, manifest: { license: 'ISC' } })
        ).toThrow('omggif 1.0.0 is under ISC now, and WITHOUT_A_FILE says MIT.');
    });

    test('is all said at once, so that one run is enough to see it', () => {
        const build = buildOf(
            [
                pack('left', { files: { 'index.js': '' } }),
                pack('fine'),
                pack('right', { manifest: { license: 'MPL-2.0' } }),
            ],
            {}
        );
        let message;

        try {
            thirdPartyNotices(build);
        } catch (error) {
            ({ message } = error);
        }

        expect(message.split('\n')).toEqual([
            'The licence texts for this build are not complete, so it stops here:',
            expect.stringMatching(/^ {2}- left 1\.0\.0 \(MIT\) has no licence file\./),
            expect.stringMatching(/^ {2}- right 1\.0\.0 is under MPL-2\.0,/),
            expect.stringMatching(/^ {2}- There is no LICENSE of Node\.js beside /),
            'The lists named above are in scripts/lib/third-party-notices.mjs.',
        ]);
    });
});

describe('Node’s own licence', () => {
    test('is one level above the program, and beside it on Windows', () => {
        for (const place of ['LICENSE', 'bin/LICENSE']) {
            const { text } = thirdPartyNotices(buildOf([pack('left')], { [place]: NODE }));

            expect(sectionOf(text, 'Node.js 24.0.0')).toBe(NODE.trim());
        }
    });

    test('is Node’s, and not that of something else in the same folder', () => {
        // Such as a package manager's, where Node came from one.
        expect(() =>
            thirdPartyNotices(buildOf([pack('left')], { LICENSE: `Copyright 2009\n\n${MIT}` }))
        ).toThrow('There is no LICENSE of Node.js beside');

        const { text } = thirdPartyNotices(
            buildOf([pack('left')], { 'bin/LICENSE': MIT, LICENSE: NODE })
        );

        expect(sectionOf(text, 'Node.js 24.0.0')).toBe(NODE.trim());
    });

    // Windows lets only an administrator, or a machine in developer mode, make a link to a file.
    (process.platform === 'win32' ? test.skip : test)(
        'is found beside what a link leads to, as Homebrew’s node is one',
        () => {
            const build = buildOf([pack('left')]);
            const link = join(scratch, 'node-link');

            symlinkSync(build.execPath, link);

            const { text } = thirdPartyNotices({ ...build, execPath: link });

            expect(sectionOf(text, 'Node.js 24.0.0')).toBe(NODE.trim());
        }
    );
});

describe('the file', () => {
    test('has the line ends and the byte-order mark an older Windows needs, there alone', () => {
        const build = buildOf([pack('left')]);
        const { text, count } = thirdPartyNotices(build);
        const file = join(scratch, 'NOTICES.txt');

        expect(text).toMatch(/[^\n]\n$/);

        for (const platform of ['linux', 'darwin']) {
            expect(writeThirdPartyNotices(file, build, platform)).toBe(count);
            expect(readFileSync(file, 'utf8')).toBe(text);
        }

        writeThirdPartyNotices(file, build, 'win32');
        expect(readFileSync(file, 'utf8')).toBe(`\uFEFF${text.replaceAll('\n', '\r\n')}`);
    });

    test('is not written when the texts are not complete', () => {
        const file = join(scratch, 'never.txt');

        expect(() => writeThirdPartyNotices(file, buildOf([pack('left')], {}))).toThrow();
        expect(readdirSync(scratch)).not.toContain('never.txt');
    });
});

describe('this repository', () => {
    /** The folders of the packages in the program, relative to the checkout. */
    const folders = new Set();

    /** What the file lists for it. */
    let names;

    beforeAll(async () => {
        // As scripts/bundle.mjs does, but only for what esbuild has to say about it.
        const { metafile } = await esbuild({
            absWorkingDir: ROOT,
            entryPoints: ['src/butler-sheet-icons.js'],
            bundle: true,
            write: false,
            outfile: 'unwritten.cjs',
            format: 'cjs',
            platform: 'node',
            metafile: true,
            logLevel: 'error',
            logOverride: { 'empty-import-meta': 'silent' },
        });
        const { assets } = JSON.parse(
            readFileSync(join(ROOT, 'build-script', 'sea-config.json'), 'utf8')
        );

        for (const file of [...Object.keys(metafile.inputs), ...Object.values(assets)]) {
            const [, folder] = /^(?:\.\/)?(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file) ?? [];

            if (folder) {
                folders.add(folder);
            }
        }

        // Node's licence is a made-up one, because the Node on a developer's machine can lack it.
        // The builds in CI read the real one.
        const { execPath, nodeVersion } = buildOf([]);

        names = packagesIn(thirdPartyNotices({ metafile, root: ROOT, execPath, nodeVersion }).text);
    });

    test('has a licence text for every package in the program, its assets included', () => {
        const titles = [...folders].map((folder) => {
            const manifest = readFileSync(join(ROOT, folder, 'package.json'), 'utf8');
            const { name, version } = JSON.parse(manifest);

            return `${name} ${version}`;
        });

        expect(titles.length).toBeGreaterThan(100);
        expect(names).toEqual(expect.arrayContaining(titles));
    });

    test('has one for what a package was published with, which esbuild cannot see', () => {
        // @so-ric/colorspace comes with the code of these five built in. They are not in the
        // metafile, only in the lockfile.
        for (const name of ['color', 'color-convert', 'color-name', 'color-string', 'text-hex']) {
            expect(names).toContainEqual(expect.stringMatching(new RegExp(`^${name} \\d`)));
        }
    });

    test('has a standard text for every licence a package without a file is under, and no other', () => {
        const needed = Object.values(WITHOUT_A_FILE).map(({ licence }) => licence);

        expect(needed.filter((licence) => !Object.hasOwn(ALLOWED_LICENCES, licence))).toEqual([]);
        expect(
            readdirSync(TEXTS)
                .map((file) => file.replace(/\.txt$/, ''))
                .sort()
        ).toEqual([...new Set(needed)].sort());
        // MIT's has a blank for the holder, who is in the list.
        expect(MIT).not.toMatch(/copyright \(c\)/i);
    });
});
