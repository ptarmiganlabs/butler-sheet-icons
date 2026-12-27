import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';

// The Linux and Windows zips of a release: each holds the program and the licence texts of what is
// in it, and nothing else, and a release stops when one does not. Issue #1334. The macOS zip is made
// in sign-macos.yaml, and macos-signing-workflow.test.js covers it.
//
// The steps' own shell is taken out of ci.yaml and run, with the real zip and unzip. For real they
// run only during a release: a signing rehearsal ends before publish-win64. So this is the only
// place where a fault in them shows earlier.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { jobs } = load(readFileSync(path.join(repoRoot, '.github/workflows/ci.yaml'), 'utf8'));

const NOTICES = 'THIRD-PARTY-NOTICES.txt';

/** The steps run on Linux. Not skipped when zip or unzip is missing: then these tests fail. */
const describePosix = process.platform === 'win32' ? describe.skip : describe;

/**
 * A step of a job, by name.
 *
 * @param {string} job - The job.
 * @param {string} name - The step.
 *
 * @returns {object} The step.
 */
const stepOf = (job, name) => jobs[job].steps.find((step) => step.name === name);

/**
 * The artifacts a job uploads or downloads.
 *
 * @param {string} job - The job.
 * @param {'upload'|'download'} direction - Which way.
 *
 * @returns {object[]} What each of those steps is given.
 */
const artifacts = (job, direction) =>
    jobs[job].steps
        .filter(({ uses }) => uses?.startsWith(`actions/${direction}-artifact@`))
        .map((step) => step.with);

/**
 * The SHA-256 of some content, as PowerShell's Get-FileHash writes it.
 *
 * @param {string} content - What to hash.
 *
 * @returns {string} The digest, in uppercase hex.
 */
const sha256 = (content) => createHash('sha256').update(content).digest('hex').toUpperCase();

describe('how the licence texts get to the Windows zip', () => {
    test('build-win64 hands them on in an artifact of their own, and reports their hash', () => {
        const [binary, notices, ...others] = artifacts('build-win64', 'upload');

        expect(others).toEqual([]);
        expect(notices).toEqual({
            name: 'win64-notices',
            path: `build/${NOTICES}`,
            // As long as the binary: running publish-win64 again takes both.
            'retention-days': binary['retention-days'],
            'if-no-files-found': 'error',
        });
        expect(jobs['build-win64'].outputs).toEqual({
            notices_sha256: '${{ steps.build.outputs.notices_sha256 }}',
        });

        const { id, run } = stepOf('build-win64', 'Build the unsigned binary');

        expect(id).toBe('build');
        expect(run).toContain(`Get-FileHash -LiteralPath ./build/${NOTICES} -Algorithm SHA256`);
        expect(run).toContain('$env:GITHUB_OUTPUT -Value "notices_sha256=$notices"');
    });

    test('sign-win64, which holds the signing identity, never sees them', () => {
        expect(artifacts('sign-win64', 'download')).toEqual([
            { name: 'win64-unsigned', path: 'to-sign' },
        ]);
        expect(JSON.stringify(jobs['sign-win64'])).not.toMatch(/notices/i);
    });

    test('publish-win64 waits for both jobs, and is told what each of them made', () => {
        const { needs, if: condition } = jobs['publish-win64'];

        expect(needs).toEqual(['release-please', 'build-win64', 'sign-win64']);
        expect(condition).toBe(
            "!cancelled() && needs.release-please.outputs.releases_created == 'true'" +
                " && needs.build-win64.result == 'success' && needs.sign-win64.result == 'success'"
        );
        expect(artifacts('publish-win64', 'download')).toEqual([
            { name: 'win64-signed', path: 'package' },
            { name: 'win64-notices', path: 'notices' },
        ]);
        expect(
            stepOf('publish-win64', 'Zip it, and check it holds the binary sign-win64 verified').env
        ).toEqual({
            RELEASE_TAG: '${{ needs.release-please.outputs.release_tag_name }}',
            SIGNED_SHA256: '${{ needs.sign-win64.outputs.signed_sha256 }}',
            NOTICES_SHA256: '${{ needs.build-win64.outputs.notices_sha256 }}',
        });
    });
});

describePosix.each([
    {
        platform: 'Windows',
        job: 'publish-win64',
        step: 'Zip it, and check it holds the binary sign-win64 verified',
        binary: 'butler-sheet-icons.exe',
        binaryAt: 'package/butler-sheet-icons.exe',
        noticesAt: `notices/${NOTICES}`,
        zip: 'v1.2.3-win.zip',
    },
    {
        platform: 'Linux',
        job: 'release-linux',
        step: 'Compress release binary',
        binary: 'butler-sheet-icons',
        binaryAt: 'butler-sheet-icons',
        noticesAt: `build/${NOTICES}`,
        zip: 'v1.2.3-linux.zip',
    },
])('the $platform zip', ({ job, step, binary, binaryAt, noticesAt, zip }) => {
    const PROGRAM = 'the program';
    const LICENCE_TEXTS = 'The licence texts, by Göran and others.\r\n';

    let dir;

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), 'bsi-release-zips-'));

        for (const [file, content, mode] of [
            [binaryAt, PROGRAM, 0o755],
            [noticesAt, LICENCE_TEXTS, 0o644],
        ]) {
            mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            writeFileSync(path.join(dir, file), content, { mode });
        }

        // What the runner's Linux has, and an older Mac has not.
        standIn('sha256sum', 'exec shasum -a 256 "$@"');
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    /**
     * Puts a command first on PATH.
     *
     * @param {string} name - The command it stands in for.
     * @param {string} body - What it does, in shell.
     */
    const standIn = (name, body) => {
        const file = path.join(dir, 'bin', name);

        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, `#!/bin/bash\n${body}\n`);
        chmodSync(file, 0o755);
    };

    /**
     * Runs the step the way the runner does, which without a named shell is without pipefail.
     *
     * @param {object} [env] - Variables, in place of those the step is given.
     *
     * @returns {{status: (number|null), output: string}} How it ended.
     */
    const zipIt = (env = {}) => {
        expect(stepOf(job, step).shell).toBeUndefined();
        writeFileSync(path.join(dir, 'step.sh'), stepOf(job, step).run);

        const { status, stdout, stderr } = spawnSync('/bin/bash', ['-e', 'step.sh'], {
            cwd: dir,
            encoding: 'utf8',
            env: {
                PATH: [path.join(dir, 'bin'), process.env.PATH].join(path.delimiter),
                DIST_FILE_NAME: jobs[job].env?.DIST_FILE_NAME,
                RELEASE_TAG: 'v1.2.3',
                RELEASE_TAG_NAME: 'v1.2.3',
                SIGNED_SHA256: sha256(PROGRAM),
                NOTICES_SHA256: sha256(LICENCE_TEXTS),
                ...env,
            },
        });

        return { status, output: stdout + stderr };
    };

    /**
     * Has the real zip do its work, and then something go wrong with the zip it made.
     *
     * @param {string} after - What goes wrong, in shell, in an empty folder. The zip is $ZIP.
     *
     * @returns {void} Nothing.
     */
    const thenSpoil = (after) =>
        standIn(
            'zip',
            `PATH="\${PATH#*:}"
            zip "$@"
            ZIP="$PWD/${zip}"
            mkdir spoil && cd spoil
            ${after}`
        );

    test('holds the program and the licence texts, side by side', () => {
        expect(zipIt()).toMatchObject({ status: 0 });

        const listed = spawnSync('unzip', ['-Z1', zip], { cwd: dir, encoding: 'utf8' });

        expect(listed.stdout.trim().split('\n').sort()).toEqual([NOTICES, binary]);
        expect(spawnSync('unzip', ['-q', zip, '-d', 'unpacked'], { cwd: dir }).status).toBe(0);
        expect(readFileSync(path.join(dir, 'unpacked', binary), 'utf8')).toBe(PROGRAM);
        expect(readFileSync(path.join(dir, 'unpacked', NOTICES), 'utf8')).toBe(LICENCE_TEXTS);
    });

    // Windows has no such thing as an executable bit.
    if (job === 'release-linux') {
        test('holds the program to run as it is unpacked, and the licence texts to be read', () => {
            expect(zipIt()).toMatchObject({ status: 0 });
            expect(spawnSync('unzip', ['-q', zip, '-d', 'unpacked'], { cwd: dir }).status).toBe(0);

            const modes = [binary, NOTICES].map(
                (file) => statSync(path.join(dir, 'unpacked', file)).mode & 0o777
            );

            expect(modes).toEqual([0o755, 0o644]);
        });
    }

    test('is what gets attached to the release', () => {
        expect(stepOf(job, 'Upload to existing release').with.artifacts).toBe(
            `./${zip.replace('v1.2.3', '${{ needs.release-please.outputs.release_tag_name }}')}`
        );
    });

    test.each([
        ['the program', binaryAt],
        ['the licence texts', noticesAt],
    ])('stops the release when it is to be made without %s', (_, file) => {
        rmSync(path.join(dir, file));

        expect(zipIt().status).not.toBe(0);
    });

    test.each([
        ['lacks the licence texts', `zip -q -d "$ZIP" ${NOTICES}`, 'does not hold exactly'],
        ['lacks the program', `zip -q -d "$ZIP" ${binary}`, 'does not hold exactly'],
        ['has more in it', 'touch more; zip -q "$ZIP" more', 'does not hold exactly'],
        [
            'has other licence texts',
            `echo other > ${NOTICES}; zip -q "$ZIP" ${NOTICES}`,
            `The ${NOTICES} in ${zip} is not`,
        ],
        [
            'has another program',
            `echo other > ${binary}; zip -q "$ZIP" ${binary}`,
            `The ${binary} in ${zip} is not`,
        ],
    ])('stops the release when the finished zip %s', (_, after, said) => {
        thenSpoil(after);

        expect(zipIt()).toMatchObject({ status: 1, output: expect.stringContaining(said) });
    });

    if (job === 'publish-win64') {
        test.each([
            ['sign-win64 signed another program', 'SIGNED_SHA256', sha256('another')],
            ['sign-win64 reported no hash', 'SIGNED_SHA256', ''],
            ['build-win64 made other licence texts', 'NOTICES_SHA256', sha256('another')],
            ['build-win64 reported no hash', 'NOTICES_SHA256', ''],
        ])('stops the release when %s', (_, name, hash) => {
            expect(zipIt({ [name]: hash })).toMatchObject({
                status: 1,
                output: expect.stringContaining('Refusing to publish'),
            });
        });
    }
});
