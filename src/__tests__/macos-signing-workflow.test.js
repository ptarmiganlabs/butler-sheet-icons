import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { load } from 'js-yaml';

// How the macOS binary is signed: no job both runs repository code and holds a signing credential,
// and only the zip that Apple notarized is published.
//
// The wiring is read from every workflow: which jobs and steps see the Apple secrets, and what else
// those jobs do. The steps' own shell is taken out of the workflow files and run, with stand-ins for
// Apple's tools first on PATH, so no keychain is touched and nothing is sent to Apple, on a Mac
// either. For real, those steps run only after a merge, holding the Developer ID, so without this a
// fault in their refusals or their teardown would be found there, or not at all.
//
// What this cannot show is that Apple accepts the result. The signing canary does:
//   gh workflow run macos-signing-canary.yaml -R ptarmiganlabs/butler-sheet-icons --ref main

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS = path.join(repoRoot, '.github', 'workflows');

/** What the steps' `shell: bash` is on macos-15, where it is bash 3.2. */
const BASH = '/bin/bash';

const describePosix = process.platform === 'win32' ? describe.skip : describe;

/** Every workflow, parsed, by file name. */
const workflows = new Map(
    readdirSync(WORKFLOWS)
        .filter((file) => /\.ya?ml$/.test(file))
        .map((file) => [file, load(readFileSync(path.join(WORKFLOWS, file), 'utf8'))])
);

/** Every job of every workflow, named "<file> <id>". */
const jobs = [...workflows].flatMap(([file, workflow]) =>
    Object.entries(workflow.jobs).map(([id, job]) => ({ name: `${file} ${id}`, job }))
);

const SIGN = 'sign-macos.yaml sign';
const TEST = 'sign-macos.yaml test';
const PUBLISH = 'ci.yaml publish-macos-arm64';

/** Who calls sign-macos.yaml: the job that builds the binary, how, and the job that calls. */
const CALLERS = [
    ['ci.yaml build-macos-arm64', 'release-macos.sh', 'ci.yaml sign-macos-arm64'],
    [
        'insiders-build.yaml insiders-build-macos',
        'insider-build-mac.sh',
        'insiders-build.yaml insiders-sign-macos',
    ],
    [
        'macos-signing-canary.yaml build',
        'release-macos.sh',
        'macos-signing-canary.yaml sign-and-notarize',
    ],
];

/**
 * A job, by name.
 *
 * @param {string} name - The job, as "<file> <id>".
 *
 * @returns {object} The job.
 */
const job = (name) => jobs.find((candidate) => candidate.name === name).job;

/**
 * The SHA-256 of some content.
 *
 * @param {string|Buffer} content - What to hash.
 *
 * @returns {string} The digest, in lowercase hex.
 */
const sha256 = (content) => createHash('sha256').update(content).digest('hex');

/**
 * A step of a job, by name.
 *
 * @param {string} jobName - The job.
 * @param {string} stepName - The step.
 *
 * @returns {object} The step.
 */
const stepOf = (jobName, stepName) => job(jobName).steps.find(({ name }) => name === stepName);

/**
 * The environment of a job, which names it outright or in an object.
 *
 * @param {object} candidate - The job.
 *
 * @returns {(string|undefined)} The environment's name, in lowercase, if it has one.
 */
const environmentOf = (candidate) =>
    (candidate.environment?.name ?? candidate.environment)?.toLowerCase();

/**
 * Whether a piece of a workflow can read one of the Apple secrets: by its name, by an index, with
 * all the others at once, or because it inherits them.
 *
 * @param {object} [piece] - A workflow's env, a job, a step or a part of one.
 *
 * @returns {boolean} Whether it can.
 */
const readsAppleSecrets = (piece) => {
    const expressions = JSON.stringify(piece ?? null).match(/\$\{\{.*?\}\}/g) ?? [];

    return (
        piece?.secrets === 'inherit' ||
        expressions.some((text) => /\bsecrets\b(?!\.(?!PROD_MACOS_)\w)/i.test(text))
    );
};

/**
 * The artifacts a job uploads or downloads.
 *
 * @param {string} name - The job.
 * @param {'upload'|'download'} direction - Which way.
 *
 * @returns {string[][]} For each artifact its name, and the path it is taken from or put in.
 */
const artifacts = (name, direction) =>
    job(name)
        .steps.filter(({ uses }) => uses?.startsWith(`actions/${direction}-artifact@`))
        .map((step) => [step.with.name, step.with.path]);

test('no job reads another one that it does not wait for', () => {
    for (const { name, job: reader } of jobs) {
        const waitsFor = [reader.needs ?? []].flat();
        const reads = [...JSON.stringify(reader).matchAll(/\bneeds\.([\w-]+)/g)];
        // GitHub says nothing about a job that is missing from needs. It reads as empty.
        const missing = reads.map(([, id]) => id).filter((id) => !waitsFor.includes(id));

        expect([name, missing]).toEqual([name, []]);
    }
});

describe('the jobs that hold a signing credential', () => {
    const holders = jobs.filter(
        ({ job: candidate }) => environmentOf(candidate) === 'release-signing'
    );

    test('are these two', () => {
        expect(holders.map(({ name }) => name).sort()).toEqual(['ci.yaml sign-win64', SIGN]);
    });

    test.each(holders)('$name runs no repository code', ({ job: { steps } }) => {
        for (const { run = '', uses = '' } of steps) {
            expect(uses).not.toMatch(/actions\/checkout|setup-node|^\.\//);
            expect(run.replace(/^\s*#.*$/gm, '')).not.toMatch(/\b(npm|npx|node)\b|\bscripts\//);
        }
    });

    test.each(holders)('$name uses no cache, and gives up in the end', ({ job: holder }) => {
        expect(holder['cache-mode']).toBe('none');
        expect(holder['timeout-minutes']).toBeGreaterThan(0);
    });

    test('share the Apple secrets with nobody but the jobs that call sign-macos.yaml', () => {
        const readers = jobs.filter(({ job: candidate }) => readsAppleSecrets(candidate));

        expect(readers.map(({ name }) => name).sort()).toEqual(
            [SIGN, ...CALLERS.map(([, , caller]) => caller)].sort()
        );

        for (const [file, { env }] of workflows) {
            expect([file, readsAppleSecrets(env)]).toEqual([file, false]);
        }
    });
});

describe('sign-macos.yaml', () => {
    test('runs only when it is called, with everything it has to be told', () => {
        const { on } = workflows.get('sign-macos.yaml');
        const inputs = Object.entries(on.workflow_call.inputs);

        expect(Object.keys(on)).toEqual(['workflow_call']);
        expect(inputs.map(([name, { required, type }]) => [name, required, type])).toEqual([
            ['sha256', true, 'string'],
            ['notices-sha256', true, 'string'],
            ['zip', true, 'string'],
            ['retention-days', true, 'number'],
            ['ref', false, 'string'],
            ['version', false, 'string'],
        ]);

        for (const [, , caller] of CALLERS) {
            expect(Object.keys(job(caller).with)).toEqual(
                expect.arrayContaining(['sha256', 'notices-sha256', 'zip', 'retention-days'])
            );
        }
    });

    test('ends in the end, and at an upload that finds nothing, like the jobs around it', () => {
        for (const name of [...CALLERS.map(([build]) => build), SIGN, TEST, PUBLISH]) {
            const { steps, 'timeout-minutes': minutes } = job(name);
            const uploads = steps.filter(({ uses }) =>
                uses?.startsWith('actions/upload-artifact@')
            );
            const otherwise = uploads.map((step) => step.with['if-no-files-found']);

            expect([name, minutes]).toEqual([name, expect.any(Number)]);
            expect([name, otherwise]).toEqual([name, uploads.map(() => 'error')]);
        }
    });

    test('is handed five secrets by name, and no others', () => {
        const declared = workflows.get('sign-macos.yaml').on.workflow_call.secrets;
        const names = Object.keys(declared);
        const passed = Object.fromEntries(names.map((name) => [name, `\${{ secrets.${name} }}`]));
        const calls = jobs.filter(({ job: { secrets } }) => secrets !== undefined);

        expect(names).toHaveLength(5);
        expect(Object.values(declared)).toEqual(names.map(() => ({ required: true })));
        expect(calls.map(({ name, job: { uses, secrets } }) => [name, uses, secrets])).toEqual(
            CALLERS.map(([, , caller]) => [caller, './.github/workflows/sign-macos.yaml', passed])
        );
    });

    test.each([
        [
            SIGN,
            'macos-15',
            [
                ['Download the unsigned binary', 'actions/download-artifact'],
                ['Verify the binary is the one the build job made', undefined],
                ['Download the licence texts', 'actions/download-artifact'],
                ['Verify the licence texts are the ones the build job made', undefined],
                ['Sign with the Developer ID', undefined],
                ['Verify the signature', undefined],
                ['Zip it', undefined],
                ['Notarize', undefined],
                ['Upload the zip', 'actions/upload-artifact'],
            ],
        ],
        [
            TEST,
            'macos-15',
            [
                ['Checkout the commit the binary was built from', 'actions/checkout'],
                ['Setup Node.js', 'actions/setup-node'],
                ['Pin npm', undefined],
                ['Install dependencies', undefined],
                ['Give the source the version the binary was built as', undefined],
                ['Download the zip', 'actions/download-artifact'],
                ['Unzip it', undefined],
                ['Test the signed binary', undefined],
            ],
        ],
        [
            PUBLISH,
            'ubuntu-latest',
            [
                ['Download the zip', 'actions/download-artifact'],
                ['Verify it is the zip that was notarized', undefined],
                ['Upload to existing release', 'ncipollo/release-action'],
            ],
        ],
    ])('%s runs on a hosted %s, in these steps and no others', (name, runner, steps) => {
        expect(job(name)['runs-on']).toBe(runner);
        expect(job(name).steps.map((step) => [step.name, step.uses?.split('@')[0]])).toEqual(steps);
    });

    test('gives Apple the time that it asks Apple to take', () => {
        const [, minutes] = stepOf(SIGN, 'Notarize').run.match(/ --timeout (\d+)m /);

        expect(job(SIGN)['timeout-minutes']).toBeGreaterThan(Number(minutes));
    });

    test('skips no step and stops at one that fails, and so does what publishes its zip', () => {
        // The one condition there is: only an insiders build has a version to pass on.
        const conditions = [SIGN, TEST, PUBLISH].flatMap((name) =>
            job(name).steps.map((step) => step.if)
        );

        expect(conditions.filter((condition) => condition !== undefined)).toEqual([
            'inputs.version',
        ]);

        for (const name of [SIGN, TEST, PUBLISH]) {
            expect(JSON.stringify(job(name))).not.toContain('continue-on-error');
        }
    });

    test('gives each secret to the one step that needs it', () => {
        const { steps, ...rest } = job(SIGN);
        const seen = steps.filter(readsAppleSecrets).map(({ name, env }) => [name, env]);

        expect(readsAppleSecrets(rest)).toBe(false);
        expect(seen).toEqual([
            [
                'Sign with the Developer ID',
                {
                    MACOS_CERTIFICATE: '${{ secrets.PROD_MACOS_CERTIFICATE_BASE64_CODESIGN }}',
                    MACOS_CERTIFICATE_PWD: '${{ secrets.PROD_MACOS_CERTIFICATE_CODESIGN_PWD }}',
                },
            ],
            [
                'Notarize',
                {
                    NOTARY_APPLE_ID: '${{ secrets.PROD_MACOS_NOTARIZATION_APPLE_ID }}',
                    NOTARY_TEAM_ID: '${{ secrets.PROD_MACOS_NOTARIZATION_TEAM_ID }}',
                    NOTARY_PWD: '${{ secrets.PROD_MACOS_NOTARIZATION_PWD }}',
                },
            ],
        ]);
    });

    test('has no permission in the repository but to read it, where it tests', () => {
        expect(workflows.get('sign-macos.yaml').permissions).toEqual({});
        expect(job(SIGN).permissions).toEqual({});
        expect(job(TEST).permissions).toEqual({ contents: 'read' });
    });

    test('takes the unsigned binary and the licence texts, and hands on the zip they are in', () => {
        // The texts are kept apart from what gets signed.
        expect(artifacts(SIGN, 'download')).toEqual([
            ['macos-arm64-unsigned', 'to-sign'],
            ['macos-arm64-notices', 'notices'],
        ]);
        expect(artifacts(SIGN, 'upload')).toEqual([['${{ inputs.zip }}', '${{ inputs.zip }}']]);
        expect(artifacts(TEST, 'download')).toEqual([['${{ inputs.zip }}', 'signed']]);
        expect(artifacts(TEST, 'upload')).toEqual([]);
    });

    test.each([
        ['ci.yaml build-macos-arm64', { ref: '${{ needs.release-please.outputs.release_sha }}' }],
        ['insiders-build.yaml insiders-build-macos', { 'fetch-depth': 2 }],
        ['macos-signing-canary.yaml build', {}],
        [TEST, { ref: '${{ inputs.ref }}' }],
    ])('%s starts from a commit and its lockfile', (name, commit) => {
        const options = (action) =>
            job(name).steps.find(({ uses }) => uses?.startsWith(`actions/${action}@`)).with;
        const pinned = stepOf(name, 'Pin npm').run;

        expect(options('checkout')).toEqual({ ...commit, 'persist-credentials': false });
        // No cache: what is built here gets signed.
        expect(options('setup-node')).toEqual({ 'node-version-file': '.nvmrc', cache: '' });
        // The same npm in all four, so that they install the same from the lockfile.
        expect(pinned).toMatch(/^npm install -g npm@\d+\.\d+\.\d+$/m);
        expect(pinned).toBe(stepOf('ci.yaml build-macos-arm64', 'Pin npm').run);
        expect(stepOf(name, 'Install dependencies').run).toBe(
            'npm ci --include=dev --include=prod'
        );
    });

    test.each(CALLERS)('is given what it takes by %s', (build, script, caller) => {
        expect(artifacts(build, 'upload')).toEqual([
            ['macos-arm64-unsigned', 'butler-sheet-icons'],
            ['macos-arm64-notices', 'build/THIRD-PARTY-NOTICES.txt'],
        ]);
        // Running the signing job again, days later, takes both.
        const kept = job(build)
            .steps.filter(({ uses }) => uses?.startsWith('actions/upload-artifact@'))
            .map((step) => step.with['retention-days']);

        expect(kept).toEqual([job(caller).with['retention-days'], kept[0]]);
        expect(job(build)['runs-on']).toBe('macos-15');
        expect(job(build).permissions).toEqual({ contents: 'read' });
        // Without a condition of its own, it runs only after a build that succeeded. What it may do
        // is all that the workflow it calls may do, whose second job checks out.
        expect([job(caller).if, job(caller).permissions]).toEqual([
            undefined,
            { contents: 'read' },
        ]);
    });

    test.each(CALLERS)('takes only the two files that %s reported', (build, script, caller) => {
        expect(job(build).outputs).toMatchObject({
            sha256: '${{ steps.build.outputs.sha256 }}',
            notices_sha256: '${{ steps.build.outputs.notices_sha256 }}',
        });
        expect(job(build).steps.find(({ id }) => id === 'build').run).toContain(
            `bash ./scripts/${script}\nsha256=$(shasum -a 256 butler-sheet-icons |`
        );
        expect(job(caller).with).toMatchObject({
            sha256: `\${{ needs.${build.split(' ')[1]}.outputs.sha256 }}`,
            'notices-sha256': `\${{ needs.${build.split(' ')[1]}.outputs.notices_sha256 }}`,
        });
        expect(stepOf(SIGN, 'Verify the binary is the one the build job made').env).toEqual({
            BUILT: '${{ inputs.sha256 }}',
        });
        expect(
            stepOf(SIGN, 'Verify the licence texts are the ones the build job made').env
        ).toEqual({ MADE: '${{ inputs.notices-sha256 }}' });
    });

    test('names the zip as it is told to, and tests the binary the caller built', () => {
        const zips = CALLERS.map(([, , caller]) => job(caller).with.zip);

        expect(zips).toEqual([
            '${{ needs.release-please.outputs.release_tag_name }}-macos-arm64.zip',
            'butler-sheet-icons--macos-arm64--${{ github.sha }}.zip',
            'canary-${{ github.run_id }}-macos-arm64.zip',
        ]);
        expect(workflows.get('sign-macos.yaml').env).toEqual({
            BINARY: 'butler-sheet-icons',
            NOTICES: 'THIRD-PARTY-NOTICES.txt',
            ZIP_NAME: '${{ inputs.zip }}',
        });
        // REQUIRE_BINARY turns a binary that is not there into a failure.
        expect(stepOf(TEST, 'Test the signed binary')).toMatchObject({
            run: 'npm run test:binary',
            env: {
                BSI_BINARY: 'signed/butler-sheet-icons/butler-sheet-icons',
                REQUIRE_BINARY: '1',
            },
        });
    });

    test('signs with the entitlements in release-config/, and with those only', () => {
        const file = readFileSync(
            path.join(repoRoot, 'release-config', 'butler-sheet-icons.entitlements'),
            'utf8'
        );
        const { run } = stepOf(SIGN, 'Sign with the Developer ID');
        const [, plist] = run.match(/<<'PLIST'\n([\s\S]*?)\nPLIST\n/);
        const tokens = (xml) => xml.replace(/>\s+</g, '><').trim();

        expect(tokens(plist)).toBe(tokens(file));
    });

    test("expects of Apple's certificates the hashes of those in release-config/apple-ca/", () => {
        const { run } = stepOf(SIGN, 'Sign with the Developer ID');
        const pins = [...run.matchAll(/^([0-9a-f]{64}) https:\/\/www\.apple\.com\/\S+\/(\S+)$/gm)];
        const folder = path.join(repoRoot, 'release-config', 'apple-ca');
        const files = readdirSync(folder).filter((file) => file.endsWith('.cer'));

        expect(pins.map(([, hash, file]) => [file, hash]).sort()).toEqual(
            files.map((file) => [file, sha256(readFileSync(path.join(folder, file)))]).sort()
        );
        expect(pins).toHaveLength(2);
    });
});

describe('a release', () => {
    test('publishes the zip that sign-macos.yaml was asked for, and nothing else', () => {
        expect(job(PUBLISH).env).toEqual({ ZIP_NAME: job('ci.yaml sign-macos-arm64').with.zip });
        expect(job(PUBLISH).permissions).toEqual({ contents: 'write' });
        expect(artifacts(PUBLISH, 'download').flat()[0]).toBe('${{ env.ZIP_NAME }}');
        // The other platforms' zips and the text of the release stay as they are, and so does a
        // release that is already published when this runs again.
        expect(stepOf(PUBLISH, 'Upload to existing release').with).toEqual({
            allowUpdates: true,
            omitBodyDuringUpdate: true,
            omitNameDuringUpdate: true,
            draft: true,
            omitDraftDuringUpdate: true,
            artifactContentType: 'raw',
            tag: '${{ needs.release-please.outputs.release_tag_name }}',
            artifacts: './${{ env.ZIP_NAME }}',
            token: '${{ github.token }}',
        });
    });

    test('tests and publishes only the zip that was notarized', () => {
        expect(job(SIGN).outputs).toEqual({ sha256: '${{ steps.notarize.outputs.sha256 }}' });
        expect(stepOf(SIGN, 'Notarize').id).toBe('notarize');
        expect(stepOf(TEST, 'Unzip it').env).toEqual({
            NOTARIZED: '${{ needs.sign.outputs.sha256 }}',
        });
        expect(workflows.get('sign-macos.yaml').on.workflow_call.outputs.sha256.value).toBe(
            '${{ jobs.sign.outputs.sha256 }}'
        );
        expect(stepOf(PUBLISH, 'Verify it is the zip that was notarized').env).toEqual({
            NOTARIZED: '${{ needs.sign-macos-arm64.outputs.sha256 }}',
        });
    });

    test('tests the binary beside the commit it was built from', () => {
        const checkout = job('ci.yaml build-macos-arm64').steps.find(({ uses }) =>
            uses?.startsWith('actions/checkout@')
        );

        expect(checkout.with.ref).toBe('${{ needs.release-please.outputs.release_sha }}');
        expect(job('ci.yaml sign-macos-arm64').with.ref).toBe(checkout.with.ref);
    });

    test('checks that it builds the version being released', () => {
        const {
            if: condition,
            shell,
            env,
        } = stepOf(
            'ci.yaml build-macos-arm64',
            'Verify the checkout is the version being released'
        );

        expect([condition, shell, env]).toEqual([
            undefined,
            'bash',
            { EXPECTED_VERSION: '${{ needs.release-please.outputs.release_version }}' },
        ]);
    });

    test('waits for the test of the signed binary', () => {
        expect(job('ci.yaml build-macos-arm64').if).toBe(
            "needs.release-please.outputs.releases_created == 'true'"
        );
        // The result of a job that calls a workflow is that of all its jobs.
        expect([job(TEST).needs, job(TEST).if]).toEqual(['sign', undefined]);
        expect(job(PUBLISH).if).toBe(
            "!cancelled() && needs.release-please.outputs.releases_created == 'true'" +
                " && needs.sign-macos-arm64.result == 'success'"
        );
    });
});

test('the canary runs every week, and by hand, and can write nothing', () => {
    const { on, permissions } = workflows.get('macos-signing-canary.yaml');

    expect(on).toEqual({
        schedule: [{ cron: expect.stringMatching(/^\d+ \d+ \* \* \d$/) }],
        workflow_dispatch: null,
    });
    expect(permissions).toEqual({});
});

describePosix("the steps' own shell", () => {
    // Says so when it runs, which nothing in the signing job may make it do.
    const UNSIGNED = '#!/bin/bash\necho "the binary ran" >> "$CALLS"\n';
    const NOTICES = 'THIRD-PARTY-NOTICES.txt';
    const LICENCE_TEXTS = 'The licence texts, by Göran and others.\n';
    const CERTIFICATE_PASSWORD = 'certificate-password';
    const APP_PASSWORD = 'app-password';

    let dir;

    beforeEach(() => {
        dir = mkdtempSync(path.join(os.tmpdir(), 'bsi-signing-workflow-'));

        for (const folder of ['bin', 'temp', 'to-sign', 'notices']) {
            mkdirSync(path.join(dir, folder));
        }

        writeFileSync(path.join(dir, 'to-sign', 'butler-sheet-icons'), UNSIGNED, { mode: 0o755 });
        writeFileSync(path.join(dir, 'notices', NOTICES), LICENCE_TEXTS);

        for (const file of ['output', 'summary', 'calls']) {
            writeFileSync(path.join(dir, file), '');
        }
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    /**
     * What a file in the test's own folder holds.
     *
     * @param {...string} parts - Its path, from that folder.
     *
     * @returns {string} The content.
     */
    const written = (...parts) => readFileSync(path.join(dir, ...parts), 'utf8');

    /**
     * Puts a command first on PATH that records how it was called, then does what is asked.
     *
     * @param {string} name - The command it stands in for.
     * @param {string} [body] - What it does, in shell.
     */
    const standIn = (name, body = ':') => {
        const file = path.join(dir, 'bin', name);

        writeFileSync(file, `#!/bin/bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
        chmodSync(file, 0o755);
    };

    /**
     * Runs a step's shell the way the runner does: with pipefail where the step or its workflow
     * names bash as the shell, and without it where neither does.
     *
     * @param {string} jobName - The job.
     * @param {string} stepName - The step.
     * @param {object} [options] - What to change.
     * @param {object} [options.env] - Variables, besides those the runner sets.
     * @param {(script: string) => string} [options.edit] - Changes the script before it runs.
     *
     * @returns {{status: (number|null), output: string, calls: string[]}} How it ended, and which
     *     stand-ins it called.
     */
    const runStep = (jobName, stepName, { env = {}, edit = (script) => script } = {}) => {
        const { defaults, env: shared } = workflows.get(jobName.split(' ')[0]);
        const step = stepOf(jobName, stepName);
        const script = edit(step.run);
        const shell = step.shell ?? defaults?.run?.shell;
        const flags = shell === 'bash' ? ['--noprofile', '--norc', '-eo', 'pipefail'] : ['-e'];

        // The stand-ins hide Apple's tools only from a script that calls them by name.
        expect(script).not.toMatch(/\/(security|xcrun|ditto|plutil)\b/);
        writeFileSync(path.join(dir, 'step.sh'), script);

        const { status, stdout, stderr } = spawnSync(BASH, [...flags, 'step.sh'], {
            cwd: dir,
            encoding: 'utf8',
            env: {
                PATH: [path.join(dir, 'bin'), process.env.PATH].join(path.delimiter),
                HOME: dir,
                TMPDIR: path.join(dir, 'temp'),
                RUNNER_TEMP: path.join(dir, 'temp'),
                GITHUB_OUTPUT: path.join(dir, 'output'),
                GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
                CALLS: path.join(dir, 'calls'),
                ...shared,
                ...job(jobName).env,
                ...step.env,
                ...env,
            },
        });

        const output = stdout + stderr;
        const calls = written('calls').split('\n').filter(Boolean);

        expect(calls).not.toContain('the binary ran');

        for (const password of [CERTIFICATE_PASSWORD, APP_PASSWORD]) {
            expect(output).not.toContain(password);
        }

        return { status, output, calls };
    };

    describe('building, and the check before signing', () => {
        const check = (built) =>
            runStep(SIGN, 'Verify the binary is the one the build job made', {
                env: { BUILT: built },
            });
        const checkNotices = (made) =>
            runStep(SIGN, 'Verify the licence texts are the ones the build job made', {
                env: { MADE: made },
            });
        /** What a build script leaves: the binary, and what bundling left in build/. */
        const BUILDS = `printf 'built' > "$DIST_FILE_NAME"; mkdir build; printf 'texts' > build/${NOTICES}`;

        test.each(CALLERS)('what %s reports is the hash of what it uploads', (build, script) => {
            // The script itself is a stand-in: what is run here is what the job does around it.
            mkdirSync(path.join(dir, 'scripts'));
            writeFileSync(
                path.join(dir, 'scripts', script),
                `${BUILDS}; echo '{"version":"1.2.3-abc1234"}' > package.json`
            );

            const step = job(build).steps.find(({ run }) => run?.includes(`scripts/${script}`));

            expect(runStep(build, step.name)).toMatchObject({ status: 0 });

            const [[, file], [, notices]] = artifacts(build, 'upload');
            const [, reported] = written('output').match(/^sha256=(.*)$/m);
            const [, noticesReported] = written('output').match(/^notices_sha256=(.*)$/m);

            cpSync(path.join(dir, file), path.join(dir, 'to-sign', file));
            cpSync(path.join(dir, notices), path.join(dir, 'notices', path.basename(notices)));
            expect(check(reported)).toMatchObject({ status: 0 });
            expect(checkNotices(noticesReported)).toMatchObject({ status: 0 });
        });

        test.each(
            CALLERS.flatMap(([build, script]) => [
                [build, 'fails', script, `${BUILDS}; exit 3`],
                [build, 'leaves no binary', script, `${BUILDS}; rm "$DIST_FILE_NAME"`],
                [build, 'leaves no licence texts', script, `${BUILDS}; rm build/*`],
            ])
        )('%s stops when its script %s', (build, _, script, body) => {
            mkdirSync(path.join(dir, 'scripts'));
            writeFileSync(path.join(dir, 'scripts', script), body);

            const step = job(build).steps.find(({ id }) => id === 'build');

            expect(runStep(build, step.name).status).not.toBe(0);
            expect(written('output')).toBe('');
        });

        test.each([
            ['builds the version being released', '1.2.3', 0],
            ['refuses to build another', '1.2.4', 1],
        ])('a release %s', (_, version, expected) => {
            const step = 'Verify the checkout is the version being released';

            writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));

            expect(
                runStep('ci.yaml build-macos-arm64', step, { env: { EXPECTED_VERSION: '1.2.3' } })
                    .status
            ).toBe(expected);
        });

        test('an insiders build says which version it was built as', () => {
            const build = 'insiders-build.yaml insiders-build-macos';

            mkdirSync(path.join(dir, 'scripts'));
            writeFileSync(path.join(dir, 'package.json'), '{"version":"1.2.3"}');
            writeFileSync(
                path.join(dir, 'scripts', 'insider-build-mac.sh'),
                `${BUILDS}; echo '{"version":"1.2.3-abc1234"}' > package.json`
            );

            expect(runStep(build, 'Build the macOS binary, not yet signed').status).toBe(0);
            expect(written('output')).toBe(
                `sha256=${sha256('built')}\nnotices_sha256=${sha256('texts')}\nversion=1.2.3-abc1234\n`
            );
            expect(job(build).outputs.version).toBe('${{ steps.build.outputs.version }}');
            expect(job('insiders-build.yaml insiders-sign-macos').with.version).toBe(
                '${{ needs.insiders-build-macos.outputs.version }}'
            );
        });

        test.each([
            ['any other file', sha256('another')],
            ['every file when the build job reported nothing', ''],
        ])('refuses %s', (_, hash) => {
            const refused = {
                status: 1,
                output: expect.stringContaining('Refusing to sign'),
            };

            expect(check(hash)).toMatchObject(refused);
            expect(checkNotices(hash)).toMatchObject(refused);
        });
    });

    describe('signing', () => {
        const IDENTITY = 'A'.repeat(40);
        const CERTIFICATE = 'the certificate';
        const APPLE_CA = 'what the stand-in for curl downloads';

        beforeEach(() => {
            // Keeps what the step hands over: the .p12, and the entitlements codesign gets.
            standIn(
                'security',
                `case "$1" in
                    import) [[ "$2" != *.p12 ]] || cp "$2" "$KEPT/certificate.p12" ;;
                    list-keychains)
                        [[ "$*" == *-s* ]] || { echo '    "/a/login.keychain-db"'; exit "$SEARCH_LIST_STATUS"; } ;;
                    find-identity)
                        [[ "$*" == *' -v '* ]] && printf '%s' "$IDENTITIES" || echo 'one that has expired' ;;
                esac`
            );
            standIn(
                'codesign',
                `while [[ $# -gt 0 ]]; do
                    if [[ "$1" == --entitlements ]]; then
                        cp "$2" "$KEPT/entitlements.plist"
                        [[ ! -e "$(dirname "$2")/certificate.p12" ]] || echo 'the .p12 is still there' >> "$CALLS"
                    fi
                    shift
                done
                [[ $(grep -c '^codesign ' "$CALLS") -gt "$CODESIGN_FAILURES" ]]`
            );
            standIn(
                'curl',
                `while [[ $# -gt 0 ]]; do
                    [[ "$1" != -o ]] || printf '%s' '${APPLE_CA}' > "$2"
                    shift
                done`
            );
            standIn('sleep');
        });

        /**
         * Runs the signing step. The hashes it expects Apple's certificates to have are replaced by
         * that of what the stand-in downloads, unless told not to. Whatever happens, the keychain
         * goes last and nothing is left of it.
         *
         * @param {object} [options] - What to change.
         * @param {string} [options.identities] - What the keychain says it holds.
         * @param {number} [options.codesignFailures] - How many times codesign fails first.
         * @param {boolean} [options.realPins] - Leave the hashes as they are.
         * @param {number} [options.searchListStatus] - What reading the search list exits with.
         *
         * @returns {{status: (number|null), output: string, calls: string[], codesigned: string[]}}
         *     How it ended, and how codesign was called.
         */
        const sign = ({
            identities = `  1) ${IDENTITY} "Developer ID Application: Somebody (8DSHWRDQ8C)"\n     1 valid identities found\n`,
            codesignFailures = 0,
            realPins = false,
            searchListStatus = 0,
        } = {}) => {
            const result = runStep(SIGN, 'Sign with the Developer ID', {
                env: {
                    KEPT: dir,
                    IDENTITIES: identities,
                    CODESIGN_FAILURES: String(codesignFailures),
                    SEARCH_LIST_STATUS: String(searchListStatus),
                    MACOS_CERTIFICATE: Buffer.from(CERTIFICATE).toString('base64'),
                    MACOS_CERTIFICATE_PWD: CERTIFICATE_PASSWORD,
                },
                edit: (script) =>
                    realPins
                        ? script
                        : script.replace(/^[0-9a-f]{64}(?= https:)/gm, sha256(APPLE_CA)),
            });

            expect(result.calls.at(-1)).toMatch(/^security delete-keychain /);
            expect(readdirSync(path.join(dir, 'temp'))).toEqual([]);

            return {
                ...result,
                codesigned: result.calls.filter((call) => call.startsWith('codesign ')),
            };
        };

        test('makes a keychain of its own, signs with what is in it, and deletes it', () => {
            const { status, calls } = sign();
            const keychain = '<work>/signing.keychain-db';
            const download =
                'curl -fsSL --proto =https --retry 3 -o <work>/apple-ca.cer https://www.apple.com';

            expect(status).toBe(0);
            expect(
                calls.map((call) =>
                    call
                        .replace(/\S+\/signing\.\w{6}(?=\/)/g, '<work>')
                        .replace(/\b[0-9a-f]{48}\b/g, '<its password>')
                )
            ).toEqual([
                `security create-keychain -p <its password> ${keychain}`,
                `security set-keychain-settings -t 3600 ${keychain}`,
                `security unlock-keychain -p <its password> ${keychain}`,
                `${download}/certificateauthority/DeveloperIDG2CA.cer`,
                `security import <work>/apple-ca.cer -k ${keychain}`,
                `${download}/appleca/AppleIncRootCertificate.cer`,
                `security import <work>/apple-ca.cer -k ${keychain}`,
                // Nothing but codesign may use the key, and nothing may export it.
                `security import <work>/certificate.p12 -k ${keychain} -P ${CERTIFICATE_PASSWORD} -T /usr/bin/codesign -x`,
                `security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k <its password> ${keychain}`,
                // The keychains that were on the search list stay there.
                'security list-keychains -d user',
                `security list-keychains -d user -s ${keychain} /a/login.keychain-db`,
                `security find-identity -v -p codesigning ${keychain}`,
                // The name macOS knows the binary by, and what notarization requires.
                `codesign --force --sign ${IDENTITY} --keychain ${keychain} --identifier com.ptarmiganlabs.butler-sheet-icons --options runtime --timestamp --entitlements <work>/entitlements.plist to-sign/butler-sheet-icons`,
                `security delete-keychain ${keychain}`,
            ]);
            expect(written('certificate.p12')).toBe(CERTIFICATE);
        });

        test('stops when the search list cannot be read, which only pipefail notices', () => {
            const { status, codesigned } = sign({ searchListStatus: 1 });

            expect(status).toBe(1);
            expect(codesigned).toEqual([]);
        });

        test('gives the binary the entitlements as they are written in the workflow', () => {
            sign();

            // The whole file, so no comment either: codesign's parser refuses some that plutil takes.
            expect(written('entitlements.plist').split('\n')).toEqual([
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
                '<plist version="1.0">',
                '<dict>',
                '    <key>com.apple.security.cs.allow-jit</key><true/>',
                '    <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>',
                '</dict>',
                '</plist>',
                '',
            ]);
        });

        test('tries again, a little later, when the timestamp server does not answer', () => {
            const { status, calls } = sign({ codesignFailures: 2 });
            const tries = calls
                .filter((call) => /^(codesign|sleep) /.test(call))
                .map((call) => call.replace(/^codesign .*/, 'codesign'));

            expect(status).toBe(0);
            expect(tries).toEqual(['codesign', 'sleep 5', 'codesign', 'sleep 5', 'codesign']);
        });

        test('gives up after three tries', () => {
            const { status, output, codesigned } = sign({ codesignFailures: 3 });

            expect(status).toBe(1);
            expect(output).toContain('codesign failed three times');
            expect(codesigned).toHaveLength(3);
        });

        test('refuses a certificate with no valid identity, and shows what it holds', () => {
            const { status, output, codesigned } = sign({
                identities: '     0 valid identities found\n',
            });

            expect(status).toBe(1);
            expect(output).toContain('no valid code-signing identity');
            expect(output).toContain('one that has expired');
            expect(codesigned).toEqual([]);
        });

        test("refuses a file that is not Apple's certificate", () => {
            const { status, output, calls, codesigned } = sign({ realPins: true });

            expect(status).toBe(1);
            expect(output).toContain('FAILED');
            expect(calls.filter((call) => /^security import .*\.cer/.test(call))).toEqual([]);
            expect(codesigned).toEqual([]);
        });
    });

    describe('the check after signing', () => {
        const GOOD = [
            'Identifier=com.ptarmiganlabs.butler-sheet-icons',
            'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded',
            'Timestamp=18 Dec 2026 at 17:36:35',
        ];

        /**
         * Runs the step that checks the signature.
         *
         * @param {string[]} details - What codesign says about the binary.
         * @param {number} [verdict] - What codesign's own verification exits with.
         *
         * @returns {{status: (number|null), output: string, calls: string[]}} How it ended.
         */
        const verify = (details, verdict = 0) => {
            standIn('codesign', `[[ "$1" == --display ]] || exit ${verdict}\necho "$DETAILS" >&2`);

            const { env } = stepOf(SIGN, 'Verify the signature');

            return runStep(SIGN, 'Verify the signature', {
                env: { ...env, DETAILS: details.join('\n') },
            });
        };

        test("accepts a hardened, timestamped signature by this team's Developer ID", () => {
            const { status, calls } = verify(GOOD);

            expect(status).toBe(0);
            // The requirement that src/__tests__/binary.test.js pins.
            expect(calls[0]).toBe(
                'codesign --verify --strict --verbose=2 --test-requirement==' +
                    'identifier "com.ptarmiganlabs.butler-sheet-icons" and anchor apple generic' +
                    ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists' +
                    ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
                    ' and certificate leaf[subject.OU] = "8DSHWRDQ8C" to-sign/butler-sheet-icons'
            );
        });

        test('refuses what codesign refuses', () => {
            expect(verify(GOOD, 3).status).not.toBe(0);
        });

        test.each([
            ['the hardened runtime', '0x10000(runtime)', '0x0(none)', '(runtime)'],
            ['a timestamp', 'Timestamp=', 'Signed Time=', '^Timestamp='],
        ])('refuses a signature without %s', (_, has, hasNot, named) => {
            expect(verify(GOOD.map((line) => line.replace(has, hasNot)))).toMatchObject({
                status: 1,
                output: expect.stringContaining(named),
            });
        });
    });

    describe('the zip', () => {
        const ZIP_NAME = 'butler-sheet-icons-v1.2.3-macos-arm64.zip';

        /**
         * Runs the step that makes the zip.
         *
         * @param {string} [before] - What goes wrong before the zip is made, in shell. The folder
         *     that is zipped is in $5.
         *
         * @returns {{status: (number|null), output: string, calls: string[]}} How it ended.
         */
        const zipIt = (before = ':') => {
            // The real ditto where there is one. It reaches nothing but the files it is given.
            const ditto =
                process.platform === 'darwin'
                    ? '/usr/bin/ditto "$@"'
                    : `[[ "$1 $2 $3 $4" == "-c -k --norsrc --keepParent" ]] || exit 64
                    zip="$PWD/$6"
                    cd "$(dirname "$5")" && command zip -q -r "$zip" "$(basename "$5")"`;

            standIn('ditto', `${before}\n${ditto}`);

            return runStep(SIGN, 'Zip it', { env: { ZIP_NAME } });
        };

        /**
         * Runs the step that makes the zip, and the one that has Apple notarize it.
         *
         * @param {string} answer - What notarytool prints.
         * @param {number} [exitCode] - What notarytool exits with.
         * @param {number} [logExitCode] - What it exits with when asked for Apple's log.
         *
         * @returns {{status: (number|null), output: string, calls: string[]}} How notarizing ended.
         */
        const zipAndNotarize = (answer, exitCode = 0, logExitCode = 0) => {
            expect(zipIt()).toMatchObject({ status: 0 });

            standIn(
                'xcrun',
                `[[ "$2" == submit ]] || { echo "the log Apple wrote"; exit ${logExitCode}; }
                printf '%s' "$ANSWER"; exit ${exitCode}`
            );
            // plutil -extract <key> raw -o - <file>, which exists on a Mac only.
            standIn(
                'plutil',
                `node -e '
                    const value = JSON.parse(require("fs").readFileSync(process.argv[2]))[process.argv[1]];
                    if (value === undefined) process.exit(1);
                    process.stdout.write(value);
                ' "$2" "$6"`
            );

            return runStep(SIGN, 'Notarize', {
                env: {
                    ZIP_NAME,
                    ANSWER: answer,
                    NOTARY_APPLE_ID: 'somebody@example.com',
                    NOTARY_TEAM_ID: 'TEAM',
                    NOTARY_PWD: APP_PASSWORD,
                },
            });
        };

        const ACCEPTED = '{"id":"1-2-3","status":"Accepted"}';
        const hashOfZip = () => sha256(readFileSync(path.join(dir, ZIP_NAME)));

        test('holds one folder with the binary, to run as it is unpacked, and the licence texts', () => {
            // As they arrive: an artifact does not keep the executable bit.
            chmodSync(path.join(dir, 'to-sign', 'butler-sheet-icons'), 0o644);
            chmodSync(path.join(dir, 'notices', NOTICES), 0o600);
            // Nothing but the one file is taken out of the artifact.
            writeFileSync(path.join(dir, 'notices', 'something-else.txt'), '');
            zipAndNotarize(ACCEPTED);

            const listed = spawnSync('unzip', ['-Z1', ZIP_NAME], { cwd: dir, encoding: 'utf8' });

            expect(listed.stdout.trim().split('\n').sort()).toEqual([
                'butler-sheet-icons/',
                `butler-sheet-icons/${NOTICES}`,
                'butler-sheet-icons/butler-sheet-icons',
            ]);

            spawnSync('unzip', ['-q', ZIP_NAME, '-d', 'unpacked'], { cwd: dir });

            const unpacked = ['butler-sheet-icons', NOTICES].map((file) =>
                path.join(dir, 'unpacked', 'butler-sheet-icons', file)
            );

            expect(unpacked.map((file) => readFileSync(file, 'utf8'))).toEqual([
                UNSIGNED,
                LICENCE_TEXTS,
            ]);
            expect(unpacked.map((file) => statSync(file).mode & 0o777)).toEqual([0o755, 0o644]);
        });

        test.each([
            ['without the licence texts', `rm "$5/${NOTICES}"`, 'does not hold exactly'],
            ['without the binary', 'rm "$5/butler-sheet-icons"', 'does not hold exactly'],
            ['with something else in it', 'touch "$5/more"', 'does not hold exactly'],
            [
                'with other licence texts',
                `echo other > "$5/${NOTICES}"`,
                `The ${NOTICES} in ${ZIP_NAME} is not the one`,
            ],
            [
                'with another binary',
                'echo other > "$5/butler-sheet-icons"',
                `The butler-sheet-icons in ${ZIP_NAME} is not the one`,
            ],
        ])('is refused %s, before Apple is asked', (_, before, said) => {
            expect(zipIt(before)).toMatchObject({
                status: 1,
                output: expect.stringContaining(said),
            });
        });

        test('is not made without the licence texts', () => {
            rmSync(path.join(dir, 'notices', NOTICES));
            expect(zipIt().status).not.toBe(0);
            expect(existsSync(path.join(dir, ZIP_NAME))).toBe(false);
        });

        test('is what Apple is asked about, and what is handed on is its hash', () => {
            const { status, output, calls } = zipAndNotarize(ACCEPTED);
            const account = `--apple-id somebody@example.com --team-id TEAM --password ${APP_PASSWORD}`;

            expect(status).toBe(0);
            expect(output).toContain('the log Apple wrote');
            expect(calls.filter((call) => call.startsWith('xcrun '))).toEqual([
                `xcrun notarytool submit ${ZIP_NAME} ${account} --wait --timeout 30m --output-format json`,
                `xcrun notarytool log 1-2-3 ${account}`,
            ]);
            expect(written('output')).toBe(`sha256=${hashOfZip()}\n`);
            expect(written('summary')).toContain(hashOfZip());
        });

        test("is handed on without Apple's log when that cannot be fetched", () => {
            expect(zipAndNotarize(ACCEPTED, 0, 1)).toMatchObject({ status: 0 });
        });

        test('is refused when Apple calls it invalid, even when notarytool exits 0', () => {
            const { status, output, calls } = zipAndNotarize('{"id":"1-2-3","status":"Invalid"}');

            expect(status).toBe(1);
            expect(output).toContain('the log Apple wrote');
            expect(output).toContain("Its verdict: 'Invalid'");
            expect(calls.at(-1)).toMatch(/^xcrun notarytool log 1-2-3 /);
            expect(written('output')).toBe('');
        });

        test.each([
            ['no answer', '', 'No verdict from Apple'],
            ['an answer without a verdict', '{"message":"Unauthorized"}', 'No verdict from Apple'],
            ['something else than an answer', 'HTTP status code: 401', 'No verdict from Apple'],
            ['a verdict still to come', '{"id":"1-2-3","status":"In Progress"}', "'In Progress'"],
        ])('is refused on %s, and says so', (_, answer, said) => {
            for (const exitCode of [1, 0]) {
                const { status, output } = zipAndNotarize(answer, exitCode);

                expect([status, output]).toEqual([1, expect.stringContaining(said)]);
                expect(output).toContain(answer);
            }

            expect(written('output')).toBe('');
        });

        describe('once it is notarized', () => {
            let notarized;

            beforeEach(() => {
                // What the publishing job's Linux has, and an older Mac has not.
                standIn('sha256sum', 'shasum -a 256 "$@"');
                zipAndNotarize(ACCEPTED);
                notarized = hashOfZip();
                mkdirSync(path.join(dir, 'signed'));
                cpSync(path.join(dir, ZIP_NAME), path.join(dir, 'signed', ZIP_NAME));
            });

            const unzip = (hash) =>
                runStep(TEST, 'Unzip it', { env: { ZIP_NAME, NOTARIZED: hash } });
            const publish = (hash) =>
                runStep(PUBLISH, 'Verify it is the zip that was notarized', {
                    env: { ZIP_NAME, NOTARIZED: hash },
                });

            test('is unpacked where the test of the signed binary looks for it, and published', () => {
                const { BSI_BINARY } = job(TEST).steps.at(-1).env;

                expect(unzip(notarized)).toMatchObject({ status: 0 });
                expect(existsSync(path.join(dir, BSI_BINARY))).toBe(true);
                expect(publish(notarized)).toMatchObject({ status: 0 });
            });

            test.each([
                ['when it is another', sha256('another')],
                ['when the signing job named no hash', ''],
            ])('is neither tested nor published %s', (_, hash) => {
                expect(unzip(hash)).toMatchObject({ status: 1 });
                expect(readdirSync(path.join(dir, 'signed'))).toEqual([ZIP_NAME]);
                expect(publish(hash)).toMatchObject({
                    status: 1,
                    output: expect.stringContaining('Refusing to publish'),
                });
            });

            test('is not published when its hash comes from a tool that failed', () => {
                standIn('sha256sum', 'shasum -a 256 "$@"; exit 1');
                expect(publish(notarized)).toMatchObject({ status: 1 });
            });
        });
    });

    test('the source is given the version an insiders build reports, before the test', () => {
        const VERSION = '1.2.3-abc1234';
        const step = 'Give the source the version the binary was built as';
        const names = job(TEST).steps.map(({ name }) => name);
        const { if: condition, env } = stepOf(TEST, step);

        expect([condition, env]).toEqual(['inputs.version', { VERSION: '${{ inputs.version }}' }]);
        writeFileSync(path.join(dir, 'package.json'), '{"name":"x","version":"1.2.3"}');

        expect(runStep(TEST, step, { env: { VERSION } })).toMatchObject({ status: 0 });
        expect(JSON.parse(written('package.json')).version).toBe(VERSION);
        expect(names.indexOf(step)).toBeGreaterThan(names.indexOf('Install dependencies'));
        expect(names.indexOf(step)).toBeLessThan(names.indexOf('Test the signed binary'));
    });
});
