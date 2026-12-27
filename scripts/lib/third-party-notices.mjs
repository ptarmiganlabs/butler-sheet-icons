// Platform: Cross-platform (macOS, Linux, Windows)
// Requires: Node.js

/**
 * Makes THIRD-PARTY-NOTICES.txt, which is in every download beside the program: the licence of
 * Butler Sheet Icons, that of the Node.js the program is made from, and those of the npm packages in
 * it. Issue #1334.
 *
 * Nearly all of that software is under MIT, ISC, BSD or Apache-2.0. Those licences ask that their
 * text and their copyright lines go with every copy, and the program is a single file with no
 * `node_modules` to look in.
 *
 * `scripts/bundle.mjs` runs this in a plain build, on the metafile of the esbuild run that made the
 * bundle. So every build makes the file anew, and it can't go out of date. It is not committed.
 *
 * ## Which packages
 *
 * Two lists together, because neither is complete. Measured at 6.1.0:
 *
 *   - The packages esbuild bundled. `has-flag` and `supports-color` are only in this list: they are
 *     development packages in the lockfile, and `debug` picks them up because they are installed.
 *   - The production packages in the lockfile. **Don't remove this list as superfluous.**
 *     `@so-ric/colorspace` is published with the code of `color`, `color-convert`, `color-name`,
 *     `color-string` and `text-hex` already built in. esbuild sees one file of `@so-ric/colorspace`
 *     and can't know about the five others.
 *
 * The second list also has some packages that end up with no code in the program, such as type
 * definitions. Naming one too many does no harm.
 *
 * Build tools are left out: esbuild and postject make the program, and are not part of it.
 *
 * ## Which text
 *
 * Each package's own licence file, whole. The few that have none are in WITHOUT_A_FILE. A package
 * can also hold somebody else's code, with the notice in a comment in that source and not in the
 * licence file: Puppeteer carries RxJS and three more that way. So a comment with a copyright line
 * that the package's own text does not have is added below that text.
 *
 * Anything this can't answer for stops the build, with every problem listed at once: a package with
 * no text, one under a licence that is not in ALLOWED_LICENCES, or one whose licence file is not the
 * licence it declares.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'acorn';

/** The standard licence texts, for the packages that name a licence and carry no copy of it. */
const LICENCE_TEXTS = join(dirname(fileURLToPath(import.meta.url)), 'licence-texts');

/** Words that every copy of the MIT licence has. {@link wordsOf} is how they are compared. */
const MIT_WORDS = 'permission is hereby granted free of charge';

/**
 * The licences a package may be under, each with words that its text always has.
 *
 * Every one of them is satisfied by passing its text on, which is all this file does. Another
 * licence can ask for more, such as offering the source, so a person reads it before it is added
 * here. The words are there because a licence file can be anything: a single line that says "MIT",
 * or the text of another licence than the package declares.
 */
export const ALLOWED_LICENCES = Object.freeze({
    MIT: [MIT_WORDS],
    ISC: ['permission to use copy modify and or distribute this software'],
    'Apache-2.0': ['apache license version 2 0'],
    'BSD-2-Clause': ['redistribution and use in source and binary forms'],
    'BSD-3-Clause': [
        'redistribution and use in source and binary forms',
        'to endorse or promote products derived from this software',
    ],
    'BlueOak-1.0.0': ['blue oak model license'],
    '(MIT AND Zlib)': [
        MIT_WORDS,
        'this software is provided as is without any express or implied warranty',
    ],
});

/**
 * The GNU licences, by the name in their text. Looked for as well as the words above, because a
 * package can declare one licence and come with the text of another, or of two.
 */
const COPYLEFT = / gnu (?:(?:lesser|library|affero) )?general public license /;

/**
 * The packages published without a licence file: the licence, whose it is, and where that is stated.
 *
 * Read on 2026-12-27. `licence` has to match what the package itself declares, so a package that
 * changes its licence stops the build instead of being described by an old entry. A package that
 * starts to carry a licence file is read from that file, and its entry here is no longer used.
 */
export const WITHOUT_A_FILE = Object.freeze({
    // Both: https://github.com/puppeteer/puppeteer/blob/main/LICENSE
    '@puppeteer/browsers': { licence: 'Apache-2.0', holder: 'Copyright 2017 Google Inc.' },
    'puppeteer-core': { licence: 'Apache-2.0', holder: 'Copyright 2017 Google Inc.' },
    // Its README.
    '@tokenizer/token': { licence: 'MIT', holder: 'Copyright (c) 2020 Borewit' },
    // Their READMEs.
    'agent-base': {
        licence: 'MIT',
        holder: 'Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>',
    },
    'https-proxy-agent': {
        licence: 'MIT',
        holder: 'Copyright (c) 2013 Nathan Rajlich <nathan@tootallnate.net>',
    },
    // Its README and its source.
    omggif: { licence: 'MIT', holder: '(c) Dean McNamee <dean@gmail.com>, 2013.' },
    // Its package.json. It states no copyright line anywhere, so the author is named instead.
    os: { licence: 'MIT', holder: 'Author: Diego Rodríguez Baquero' },
    // https://github.com/mattdesl/parse-bmfont-ascii/blob/master/LICENSE.md
    'parse-bmfont-ascii': { licence: 'MIT', holder: 'Copyright (c) 2015 Matt DesLauriers' },
});

/**
 * The licences of packages whose package.json names none. The text is in the package all the same.
 */
const UNDECLARED = Object.freeze({
    // Its LICENSE.md.
    'exif-parser': 'MIT',
});

/** The words Node's own licence file opens with. */
const NODE_LICENCE = /^Node\.js is licensed for use as follows:/;

/** A file that holds a licence or a notice, by its name. A module called `license.js` does not. */
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|unlicense)(?!.*\.(?:[cm]?[jt]s|json|map)$)/i;

/** A line that says who holds a copyright, rather than one that only mentions the word. */
const COPYRIGHT_LINE = /\bcopyright\s*(?:\(c\)|©|\d{4})|^\s*\(c\)\s|(?:\(c\)|©)\s*\d{4}/i;

/**
 * The same without a sign or a year in front, as "Copyright Joyent, Inc. and other Node
 * contributors." is. It has to open the line, and a name or a year has to follow. Licences wrap at
 * any word, so a line of one can open with "COPYRIGHT HOLDERS" too, and that names nobody.
 */
const COPYRIGHT_NAME =
    /^\W*(?:Copyright|COPYRIGHT|copyright(?=:)|(?<=@)copyright):?\s+(?!(?:holder|owner|notice|law)s?\b|(?:Holder|Owner|Notice|Law)s?\b|(?:HOLDER|OWNER|NOTICE|LAW)S?\b)[\p{Lu}\d]/u;

/** What a comment says to a tool, such as a minifier or a linter, and is no part of the notice. */
const FOR_A_TOOL = /^[^\S\n]*(?:@(?:licen[cs]e|preserve)\b[^\S\n]*|@ts-.*|eslint-.*)\n?/gm;

/** The width of the rules between the sections. */
const WIDTH = 80;

/**
 * Trim a text's line ends and the blank lines around it.
 *
 * @param {string} text - The text.
 *
 * @returns {string} The text, tidied.
 */
const tidy = (text) =>
    text
        .replace(/\r\n?/g, '\n')
        .replace(/[^\S\n]+$/gm, '')
        .replace(/^\n+|\n+$/g, '');

/**
 * Read a text file as the notices carry it: Unix line endings, no byte-order mark, and no blank
 * lines around it.
 *
 * @param {string} path - The file.
 *
 * @returns {string} Its text.
 *
 * @throws {TypeError} When the file is not UTF-8, so that a name in it is never printed garbled.
 */
const readText = (path) =>
    tidy(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));

/**
 * Read a package.json or a lockfile.
 *
 * @param {...string} path - The file, in parts.
 *
 * @returns {object} What it holds.
 */
const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));

/**
 * A text reduced to its words, so that two copies compare equal however they are wrapped.
 *
 * @param {string} text - The text.
 *
 * @returns {string} Its words, with a space around each.
 */
const wordsOf = (text) =>
    ` ${text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()} `;

/**
 * The packages esbuild bundled, with the files it took from each.
 *
 * @param {object} metafile - What esbuild says about the bundle. Its paths are relative to the
 *     checkout, and have forward slashes on Windows too.
 * @param {string} root - The checkout.
 *
 * @returns {Map<string, string[]>} The files of each package by its folder, all absolute.
 */
const bundledPackages = (metafile, root) => {
    const packages = new Map();

    // Sorted, so that the notices name the same file first in every build of a commit.
    for (const file of Object.keys(metafile.inputs).sort()) {
        const folder = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1];

        if (folder) {
            const absolute = resolve(root, folder);

            packages.set(absolute, [...(packages.get(absolute) ?? []), resolve(root, file)]);
        }
    }

    return packages;
};

/**
 * The folders of the production packages in the lockfile. A package that npm leaves out on some
 * platforms is there only when it is installed.
 *
 * @param {string} root - The checkout.
 *
 * @returns {string[]} The folders, absolute.
 */
const productionPackages = (root) =>
    Object.entries(readJson(root, 'package-lock.json').packages)
        .filter(([path, entry]) => path.includes('node_modules/') && !entry.dev && !entry.link)
        .map(([path, entry]) => ({
            folder: resolve(root, path),
            canBeLeftOut: entry.optional || entry.devOptional || entry.peer,
        }))
        .filter(({ folder, canBeLeftOut }) => !canBeLeftOut || existsSync(folder))
        .map(({ folder }) => folder);

/**
 * The licence a package declares, in either of the forms package.json has had for it.
 *
 * @param {object} manifest - The package's package.json.
 *
 * @returns {string|undefined} The SPDX expression, or undefined when it declares none.
 */
const declaredLicenceOf = (manifest) => {
    const declared = manifest.license ?? manifest.licenses?.[0];

    return (typeof declared === 'object' ? declared?.type : declared) || UNDECLARED[manifest.name];
};

/**
 * Every comment in a source file, as the words inside it. `//` lines with nothing but blank lines
 * between them are one comment, because a notice can be written that way.
 *
 * Parsed rather than matched, because a string or a pattern can hold what looks like the start of a
 * comment, and a glob such as `**\/*.js` does.
 *
 * @param {string} source - The file's text.
 *
 * @returns {string[]} The comments, without their markers.
 *
 * @throws {SyntaxError} When the file is neither a module nor a script.
 */
const commentsIn = (source) => {
    const read = (sourceType) => {
        const comments = [];

        parse(source, {
            ecmaVersion: 'latest',
            sourceType,
            allowHashBang: true,
            allowReturnOutsideFunction: true,
            onComment: (block, text, start, end) => {
                const last = comments.at(-1);
                const between = source.slice(last?.end, start);

                if (!block && last && !last.block && /^\s*$/.test(between)) {
                    last.text += between.replace(/[^\n]/g, '') + text;
                    last.end = end;
                } else {
                    comments.push({ block, text, end });
                }
            },
        });

        return comments;
    };

    let comments;

    try {
        comments = read('module');
    } catch {
        comments = read('script');
    }

    return comments.map(({ block, text }) =>
        tidy(
            (block
                ? text.replace(/^[*!]+/, '').replace(/^[^\S\n]*\*? ?/gm, '')
                : text.replace(/^[!/]* ?/gm, '')
            ).replace(FOR_A_TOOL, '')
        )
    );
};

/**
 * The notices a package's source files have in comments and its own licence text does not.
 *
 * Longest first, and a comment is left out when the ones before it have all its copyright lines.
 * Many packages open every file with the same few lines, and one of them is enough: `image-q` says
 * whose it is 29 times, each time with another file name below.
 *
 * @param {{path: string, name: string}[]} files - Its files that are in the bundle: where each is,
 *     and its name inside the package.
 * @param {string} text - The package's own licence text.
 *
 * @returns {string[]} One paragraph for each notice: where it is, and the whole comment.
 */
const noticesInSource = (files, text) => {
    const found = new Map();

    for (const { path, name } of files) {
        const source = /\.[cm]?js$/.test(path) ? readFileSync(path, 'utf8') : '';

        // Parsing is the slow part, and few files say anything about copyright.
        if (!/copyright|©|\(c\)/i.test(source)) {
            continue;
        }

        for (const comment of commentsIn(source)) {
            const holders = comment
                .split('\n')
                .filter((line) => COPYRIGHT_LINE.test(line) || COPYRIGHT_NAME.test(line))
                .map(wordsOf);

            if (holders.length > 0) {
                const words = wordsOf(comment);
                const entry = found.get(words) ?? { comment, words, holders, files: new Set() };

                entry.files.add(name);
                found.set(words, entry);
            }
        }
    }

    let have = wordsOf(text);
    const missing = [...found.values()]
        .sort((a, b) => b.words.length - a.words.length)
        .filter(({ words, holders }) => {
            const isNew = holders.some((holder) => !have.includes(holder));

            have += isNew ? words : '';

            return isNew;
        });

    return missing.map(({ comment, files: where }) => {
        const [first, ...others] = where;
        const more =
            others.length === 0
                ? ''
                : ` and ${others.length} other file${others.length === 1 ? '' : 's'}`;

        return `In ${first}${more}:\n\n${comment}`;
    });
};

/**
 * A package's section, or what is wrong with it.
 *
 * @param {string} title - The package's name and version.
 * @param {object} copy - What is installed of it.
 * @param {string} copy.folder - Its folder, absolute.
 * @param {object} copy.manifest - Its package.json.
 * @param {{path: string, name: string}[]} copy.files - Its files that are in the bundle, as
 *     {@link noticesInSource} takes them.
 *
 * @returns {{title: string, licence: string, text: string}|{problem: string}} The section.
 */
const sectionFor = (title, { folder, manifest, files }) => {
    const { name } = manifest;
    const licence = declaredLicenceOf(manifest);

    if (!licence) {
        return {
            problem: `${title} does not say which licence it is under. Find out, and add it to UNDECLARED.`,
        };
    }

    if (!Object.hasOwn(ALLOWED_LICENCES, licence)) {
        return {
            problem: `${title} is under ${licence}, which is not in ALLOWED_LICENCES. Read that licence. If passing its text on is all it asks, add it there. Otherwise do without the package.`,
        };
    }

    const own = readdirSync(folder)
        .filter((file) => LICENCE_FILE.test(file))
        .sort()
        .map((file) => readText(join(folder, file)))
        .join('\n\n');
    const stated = WITHOUT_A_FILE[name];
    let text = own;

    if (own === '') {
        if (!stated) {
            return {
                problem: `${title} (${licence}) has no licence file. Find the copyright line its authors state, and add it to WITHOUT_A_FILE.`,
            };
        }

        if (stated.licence !== licence) {
            return {
                problem: `${title} is under ${licence} now, and WITHOUT_A_FILE says ${stated.licence}. Read what its authors state today, and correct the entry.`,
            };
        }

        text = `${stated.holder}\n\n${readText(join(LICENCE_TEXTS, `${licence}.txt`))}`;
    }

    // With the notices from the source, because that is where pako keeps its second licence.
    text = [text, ...noticesInSource(files, text)].join('\n\n');

    const words = wordsOf(text);

    if (COPYLEFT.test(words)) {
        return {
            problem: `${title} declares ${licence}, and its licence text has a GNU General Public License in it, which asks for more than passing the text on. Find out from its authors which one holds, or do without the package.`,
        };
    }

    if (!ALLOWED_LICENCES[licence].every((phrase) => words.includes(` ${phrase} `))) {
        return {
            problem: `${title} declares ${licence}, but the licence text it comes with is not that licence's. Read it, and find out from its authors which one holds.`,
        };
    }

    return { title, licence, text };
};

/**
 * The sections of every package, sorted by name.
 *
 * @param {object} metafile - What esbuild says about the bundle.
 * @param {string} root - The checkout.
 *
 * @returns {{sections: object[], problems: string[]}} The sections, and what stands in the way of
 *     the rest.
 */
const packageSections = (metafile, root) => {
    const bundled = bundledPackages(metafile, root);
    const installed = new Map();
    const sections = [];
    const problems = [];
    const attempt = (folder, step) => {
        try {
            step();
        } catch (error) {
            problems.push(
                error.code === 'ENOENT'
                    ? `${folder} is not there, or not whole. Run 'npm ci'.`
                    : `${folder} could not be read: ${error.message}`
            );
        }
    };

    // The same version can be installed in several folders, and the bundle can have other files from
    // each. So they are one package here, with the files of them all.
    for (const folder of new Set([...bundled.keys(), ...productionPackages(root)])) {
        attempt(folder, () => {
            const manifest = readJson(folder, 'package.json');
            const title = `${manifest.name} ${manifest.version}`;
            const copy = installed.get(title) ?? { folder, manifest, files: [] };

            for (const path of bundled.get(folder) ?? []) {
                const name = path.slice(folder.length + 1).replaceAll('\\', '/');

                copy.files.push({ path, name });
            }

            installed.set(title, copy);
        });
    }

    for (const [title, copy] of installed) {
        attempt(copy.folder, () => {
            const section = sectionFor(title, copy);

            if (section.problem) {
                problems.push(section.problem);
            } else {
                sections.push(section);
            }
        });
    }

    const order = ({ title }) => title.toLowerCase();

    return {
        sections: sections.sort((a, b) => (order(a) < order(b) ? -1 : 1)),
        problems,
    };
};

/**
 * Node's own licence, which the program needs because it is a copy of Node with the bundle in it.
 *
 * @param {string} execPath - The Node this runs on, which the build scripts copy. It can be a link,
 *     as Homebrew's is, and the licence is beside what it leads to.
 *
 * @returns {string|undefined} The text, or undefined when there is none beside that Node. It is in
 *     the same folder as `node.exe` on Windows, and one level above `bin/node` elsewhere.
 */
const nodeLicenceOf = (execPath) => {
    const folder = dirname(realpathSync(execPath));

    return [folder, dirname(folder)]
        .map((place) => join(place, 'LICENSE'))
        .filter((path) => existsSync(path))
        .map(readText)
        .find((text) => NODE_LICENCE.test(text));
};

/**
 * The whole of the notices file, with Unix line endings.
 *
 * Nothing in it depends on where or when it was built, so two builds of a commit have the same one.
 *
 * @param {object} build - What was built.
 * @param {object} build.metafile - What esbuild says about the bundle.
 * @param {string} build.root - The checkout it was built in.
 * @param {string} [build.execPath] - The Node the program is a copy of.
 * @param {string} [build.nodeVersion] - That Node's version, without a `v`.
 *
 * @returns {{text: string, count: number}} The text, and how many licences it has.
 *
 * @throws {Error} When any item has no usable licence text, naming every one of them.
 */
export const thirdPartyNotices = ({
    metafile,
    root,
    execPath = process.execPath,
    nodeVersion = process.versions.node,
}) => {
    const { sections: packages, problems } = packageSections(metafile, root);
    const nodeLicence = nodeLicenceOf(execPath);

    if (!nodeLicence) {
        problems.push(
            `There is no LICENSE of Node.js beside ${execPath}. The program is a copy of that Node.js, so its licence has to come along. Build with a Node.js from nodejs.org, or from a version manager that installs that one.`
        );
    }

    if (problems.length > 0) {
        throw new Error(
            `The licence texts for this build are not complete, so it stops here:\n${problems.map((problem) => `  - ${problem}\n`).join('')}The lists named above are in scripts/lib/third-party-notices.mjs.`
        );
    }

    const program = `Butler Sheet Icons ${readJson(root, 'package.json').version}`;
    const sections = [
        { title: program, licence: 'MIT', text: readText(join(root, 'LICENSE')) },
        {
            title: `Node.js ${nodeVersion}`,
            licence: 'MIT, and the licences of what Node.js includes',
            text: nodeLicence,
        },
        ...packages,
    ];
    const heading = `The licences of ${program}, and of the software it is built with`;
    const column = Math.max(...sections.map(({ title }) => title.length)) + 2;
    const rule = '-'.repeat(WIDTH);

    return {
        count: sections.length,
        text: [
            `${heading}\n${'='.repeat(heading.length)}`,
            'The program beside this file is open source. It is built from the source code of\nButler Sheet Icons, from Node.js, and from the other open-source software listed\nhere. Each has a licence of its own, which follows in full below the list.',
            sections.map(({ title, licence }) => `  ${title.padEnd(column)}${licence}`).join('\n'),
            ...sections.map(
                ({ title, licence, text }) =>
                    `${rule}\n${title}\nLicence: ${licence}\n${rule}\n\n${text}`
            ),
        ]
            .join('\n\n\n')
            .concat('\n'),
    };
};

/**
 * Write the notices file for this build.
 *
 * On Windows it gets Windows line endings and a byte-order mark, so that the Notepad of an older
 * Windows Server shows its lines apart and its names intact.
 *
 * @param {string} file - Where to write it.
 * @param {object} build - As {@link thirdPartyNotices} takes it.
 * @param {string} [platform] - As `process.platform` reports it.
 *
 * @returns {number} How many licences it has.
 */
export const writeThirdPartyNotices = (file, build, platform = process.platform) => {
    const { text, count } = thirdPartyNotices(build);

    writeFileSync(file, platform === 'win32' ? `\uFEFF${text.replaceAll('\n', '\r\n')}` : text);

    return count;
};
