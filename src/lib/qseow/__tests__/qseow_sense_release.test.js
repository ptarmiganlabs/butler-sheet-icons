import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { jest, describe, test, expect, beforeEach } from '@jest/globals';

const logger = {
    debug: jest.fn(),
    verbose: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
};
jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    bsiExecutablePath: '/opt/butler-sheet-icons',
}));

/** What the selector module knows. A test can take a release away, to see what a wrong table does. */
const known = await import('../qseow-selectors.js');
const versions = [...known.QSEOW_SENSE_VERSIONS];
jest.unstable_mockModule('../qseow-selectors.js', () => ({
    ...known,
    QSEOW_SENSE_VERSIONS: versions,
}));

const {
    SENSE_RELEASE_TIMEOUT_MS,
    describeSenseRelease,
    isSenseReleaseUncertain,
    releaseFromBuildVersion,
    senseReleaseOf,
    withQseowSenseRelease,
} = await import('../qseow-sense-release.js');
const { QseowError } = await import('../../util/errors.js');

/**
 * A client for a server that answers `/qrs/about` with this body.
 *
 * @param {unknown} body - The body.
 *
 * @returns {{Get: Function}} The client.
 */
const answering = (body) => ({ Get: jest.fn(async () => ({ statusCode: 200, body })) });

/**
 * A client for a server of this repository build.
 *
 * @param {unknown} buildVersion - The build.
 *
 * @returns {{Get: Function}} The client.
 */
const serverOf = (buildVersion) => answering({ buildVersion, schemaPath: 'About' });

/**
 * The warnings that were logged.
 *
 * @returns {string} One per line.
 */
const warnings = () => logger.warn.mock.calls.map(([line]) => line).join('\n');

/** A day when 2024-Nov and everything after it is supported. */
const SUMMER_2026 = new Date('2026-07-01T12:00:00Z');

beforeEach(() => {
    jest.clearAllMocks();
    versions.splice(0, versions.length, ...known.QSEOW_SENSE_VERSIONS);
});

describe('releaseFromBuildVersion', () => {
    test.each([
        ['31.67.0.0', '2026-Nov'],
        ['31.67.4.0', '2026-Nov'],
        // Between two known builds: the older release, and not "newer than BSI knows".
        ['31.66.0.0', '2026-May'],
        ['31.63.0.0', '2026-May'],
        ['31.62.0.0', '2026-May'],
        ['31.62.3.0', '2026-May'],
        ['31.61.0.0', '2025-Nov'],
        ['31.56.2.0', '2025-Nov'],
        ['31.55.0.0', '2025-May'],
        ['31.48.0.0', '2025-May'],
        ['31.47.3.0', '2024-Nov'],
        ['31.43.0.0', '2024-May'],
        ['31.39.2.0', '2024-Feb'],
        ['31.36.2.0', '2023-Nov'],
        ['31.34.0.0', '2023-Aug'],
        ['31.11.0.0', 'pre-2022-Nov'],
        ['30.4.0.0', 'pre-2022-Nov'],
        ['12.16.1.0', 'pre-2022-Nov'],
        ['2.2.4.0', 'pre-2022-Nov'],
        [' 31.62.0.0 ', '2026-May'],
    ])('takes build %s for %s, and is sure of it', (build, label) => {
        expect(releaseFromBuildVersion(build)).toEqual({ label });
    });

    test('compares numbers and not text', () => {
        // As text, "31.9" comes after "31.62" and "4.0" after "31.62".
        expect(releaseFromBuildVersion('31.9.0.0')).toEqual({ label: 'pre-2022-Nov' });
        expect(releaseFromBuildVersion('4.0.0.0')).toEqual({ label: 'pre-2022-Nov' });
    });

    test.each(['31.12.0.0', '31.20.5.0', '31.33.0.0'])(
        'names every release that build %s can be, and takes the newest',
        (build) => {
            expect(releaseFromBuildVersion(build)).toEqual({
                label: '2023-May',
                candidates: ['2022-Nov', '2023-Feb', '2023-May'],
            });
        }
    );

    test.each(['31.68.0.0', '31.100.0.0', '32.0.0.0', '100.1'])(
        'takes build %s, newer than all it knows, for the newest release',
        (build) => {
            expect(releaseFromBuildVersion(build)).toEqual({ label: '2026-Nov', newer: true });
        }
    );

    test.each([undefined, null, '', '31', 'May 2026', '31.x.0.0', '31.62.', 31.62, {}, ['31.62']])(
        'finds no release in %p',
        (answer) => {
            expect(releaseFromBuildVersion(answer)).toBeNull();
        }
    );

    test('reaches every release that has selectors, or names it as a candidate', () => {
        // A release that was added to the selectors only would never be detected.
        const reached = new Set();
        for (let minor = 0; minor <= 100; minor += 1) {
            const { label, candidates = [] } = releaseFromBuildVersion(`31.${minor}.0.0`);
            expect(known.getQseowHubSelectors(label)).toBeDefined();
            [label, ...candidates].forEach((name) => reached.add(name));
        }

        expect([...reached].sort()).toEqual([...known.QSEOW_SENSE_VERSIONS].sort());
    });

    test('refuses a release that has no selectors', () => {
        versions.splice(versions.indexOf('2025-Nov'), 1);

        expect(() => releaseFromBuildVersion('31.56.0.0')).toThrow(QseowError);
        expect(() => releaseFromBuildVersion('31.56.0.0')).toThrow(/"2025-Nov"/);
    });
});

describe('withQseowSenseRelease', () => {
    test.each([undefined, 'auto'])('asks the server when senseVersion is %p', async (asked) => {
        const qrsClient = serverOf('31.47.3.0');
        const run = await withQseowSenseRelease(
            { senseVersion: asked, host: 'x' },
            { qrsClient, now: SUMMER_2026 }
        );

        expect(qrsClient.Get).toHaveBeenCalledTimes(1);
        expect(qrsClient.Get).toHaveBeenCalledWith('about', { signal: expect.any(AbortSignal) });
        expect(run).toMatchObject({ senseVersion: '2024-Nov', host: 'x' });
        expect(senseReleaseOf(run)).toEqual({
            label: '2024-Nov',
            source: 'detected',
            buildVersion: '31.47.3.0',
        });
        expect(logger.verbose).toHaveBeenCalledWith(
            'QSEOW: Qlik Sense release 2024-Nov, detected from repository build 31.47.3.0'
        );
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('uses a release that was named, and does not ask', async () => {
        const qrsClient = serverOf('31.62.0.0');
        const run = await withQseowSenseRelease(
            { senseVersion: '2024-Nov' },
            { qrsClient, now: SUMMER_2026 }
        );

        expect(qrsClient.Get).not.toHaveBeenCalled();
        expect(run.senseVersion).toBe('2024-Nov');
        expect(senseReleaseOf(run)).toEqual({ label: '2024-Nov', source: 'given' });
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('leaves the options it was given alone, so that the next run asks again', async () => {
        const options = { senseVersion: 'auto' };

        const first = await withQseowSenseRelease(options, { qrsClient: serverOf('31.47.0.0') });
        const second = await withQseowSenseRelease(options, { qrsClient: serverOf('31.62.0.0') });

        expect(options).toEqual({ senseVersion: 'auto' });
        expect(Object.getOwnPropertySymbols(options)).toEqual([]);
        expect(first.senseVersion).toBe('2024-Nov');
        expect(second.senseVersion).toBe('2026-May');
        expect(senseReleaseOf(second).source).toBe('detected');
    });

    test('says so when the server is newer than BSI', async () => {
        const run = await withQseowSenseRelease({}, { qrsClient: serverOf('31.99.0.0') });

        expect(run.senseVersion).toBe('2026-Nov');
        expect(warnings()).toContain('repository build 31.99.0.0 is newer than');
        expect(warnings()).toContain('as if it were 2026-Nov');
    });

    test('names the releases when it can be one of several', async () => {
        const run = await withQseowSenseRelease({}, { qrsClient: serverOf('31.20.0.0') });

        expect(run.senseVersion).toBe('2023-May');
        expect(warnings()).toContain('2022-Nov, 2023-Feb, 2023-May');
        expect(warnings()).toContain('--sense-version');
    });

    test.each([
        ['a lost connection', new Error('QRS request error:Error: connect ECONNREFUSED'), /ECONN/],
        ['a refusal', new Error(`Received error code: 403::<html>\n${'x'.repeat(5000)}`), /403::/],
        ['something that is no error', 'gone', /: gone\./],
    ])('goes on after %s', async (_name, thrown, reason) => {
        const qrsClient = { Get: jest.fn().mockRejectedValue(thrown) };
        const run = await withQseowSenseRelease({ senseVersion: 'auto' }, { qrsClient });

        expect(run.senseVersion).toBe(known.DEFAULT_QSEOW_SENSE_VERSION);
        expect(senseReleaseOf(run)).toEqual({ label: '2026-Nov', source: 'assumed' });
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(warnings()).toMatch(reason);
        expect(warnings()).not.toContain('\n');
        expect(warnings().length).toBeLessThan(500);
    });

    test.each([
        ['nothing', '', 'its answer has no build version'],
        ['null', null, 'its answer has no build version'],
        ['another object', { message: 'no' }, 'its answer has no build version'],
        ['a build that is none', { buildVersion: 'n/a' }, '"n/a" is not a build version'],
    ])('goes on when the server answers with %s', async (_name, body, reason) => {
        const run = await withQseowSenseRelease({}, { qrsClient: answering(body) });

        expect(run.senseVersion).toBe('2026-Nov');
        expect(senseReleaseOf(run).source).toBe('assumed');
        expect(warnings()).toContain(reason);
    });

    test('goes on when the certificate cannot be read', async () => {
        const run = await withQseowSenseRelease({
            certfile: '/no/such/client.pem',
            certkeyfile: '/no/such/client_key.pem',
        });

        expect(run.senseVersion).toBe('2026-Nov');
        expect(warnings()).toContain('ENOENT');
    });

    test('stops waiting for a server that does not answer', async () => {
        const controller = new AbortController();
        const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
        const qrsClient = {
            Get: (_path, { signal }) =>
                new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(new Error('aborted')));
                }),
        };

        const pending = withQseowSenseRelease({}, { qrsClient });
        controller.abort();
        const run = await pending;
        const asked = timeout.mock.calls;
        timeout.mockRestore();

        expect(asked).toEqual([[SENSE_RELEASE_TIMEOUT_MS]]);
        expect(run.senseVersion).toBe('2026-Nov');
        expect(warnings()).toContain('no answer within 5 seconds');
    });

    test('does not take a mistake in the table for a server that cannot be asked', async () => {
        versions.splice(versions.indexOf('2026-May'), 1);

        await expect(
            withQseowSenseRelease({}, { qrsClient: serverOf('31.62.0.0') })
        ).rejects.toThrow(QseowError);
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

describe('a release past its support (issue #1089)', () => {
    /** Long after the support of every release in the table. */
    const MUCH_LATER = new Date('2040-01-01T00:00:00Z');

    test('a detected one: what, why, until when, and what to do', async () => {
        const run = await withQseowSenseRelease(
            {},
            { qrsClient: serverOf('31.36.2.0'), now: new Date('2026-12-29T12:00:00Z') }
        );

        expect(run.senseVersion).toBe('2023-Nov');
        expect(logger.warn.mock.calls).toEqual([
            [
                'QSEOW: The server runs Qlik Sense 2023-Nov, which is past its support. Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does, and for this one that ended on 2025-11-14. The run goes on, but a coming major version of Butler Sheet Icons will not accept this release. To be ready for that, upgrade Qlik Sense to a release that is still supported.',
            ],
        ]);
    });

    test('a named one: the server may be newer, and that comes before the upgrade', async () => {
        const qrsClient = serverOf('31.62.0.0');
        const run = await withQseowSenseRelease(
            { senseVersion: '2023-Nov' },
            { qrsClient, now: new Date('2026-12-29T12:00:00Z') }
        );

        expect(run.senseVersion).toBe('2023-Nov');
        expect(qrsClient.Get).not.toHaveBeenCalled();
        expect(logger.warn.mock.calls).toEqual([
            [
                "QSEOW: --sense-version or BSI_QSEOW_CST_SENSE_VERSION names Qlik Sense 2023-Nov, which is past its support. Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does, and for this one that ended on 2025-11-14. The run goes on, but a coming major version of Butler Sheet Icons will not accept this release. If the server runs a newer release, leave out the option and the variable, and Butler Sheet Icons asks the server. If it doesn't, upgrade Qlik Sense to a release that is still supported.",
            ],
        ]);
    });

    test.each([
        ['detected', {}],
        ['named', { senseVersion: 'pre-2022-Nov' }],
    ])('the label for many old releases, %s, says what it covers', async (_name, options) => {
        const context = { qrsClient: serverOf('30.4.0.0'), now: MUCH_LATER };
        await withQseowSenseRelease(options, context);

        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(warnings()).toContain('Qlik Sense pre-2022-Nov (any release before November 2022),');
        expect(warnings()).toContain('for the last of those that ended on 2024-08-23.');
    });

    // Every release, so that a date that is missing or mistyped shows here.
    test.each(Object.entries(known.QSEOW_SENSE_SUPPORT_ENDS))(
        '%s is supported through %s, and not the day after (UTC)',
        async (senseVersion, lastDay) => {
            const now = new Date(`${lastDay}T23:59:59.999Z`);
            await withQseowSenseRelease({ senseVersion }, { now });
            expect(logger.warn).not.toHaveBeenCalled();

            await withQseowSenseRelease({ senseVersion }, { now: new Date(now.getTime() + 1) });
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(warnings()).toContain(`that ended on ${lastDay}.`);
        }
    );

    test.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
        'the day is the same for a computer in %s',
        async (zone) => {
            // In a process of its own: the time zone of this one can't be changed from a test.
            const code = `
                import { withQseowSenseRelease } from ${JSON.stringify(new URL('../qseow-sense-release.js', import.meta.url).href)};
                for (const now of ['2026-11-26T23:59:59.999Z', '2026-11-27T00:00:00.000Z']) {
                    console.log(new Date(now).getDate());
                    await withQseowSenseRelease({ senseVersion: '2024-Nov' }, { now: new Date(now) });
                }`;
            const { stdout } = await promisify(execFile)(
                process.execPath,
                ['--input-type=module', '--eval', code],
                { env: { ...process.env, TZ: zone, NODE_OPTIONS: '' } }
            );

            // The local day is the same at both times, and only the second one is past the support.
            const day = zone === 'Pacific/Kiritimati' ? '27' : '26';
            expect(stdout.trim().split(/\r?\n/)).toEqual([
                day,
                day,
                expect.stringContaining('Qlik Sense 2024-Nov, which is past its support'),
            ]);
        },
        30_000
    );

    test('one warning, not two, for a build that fits several old releases', async () => {
        await withQseowSenseRelease({}, { qrsClient: serverOf('31.20.0.0'), now: MUCH_LATER });

        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(warnings()).toContain('can be one of several Qlik Sense releases');
        expect(warnings()).toContain('All of them are past their support.');
        expect(warnings()).toContain('for the newest of them that ended on 2025-05-16.');
    });

    test('says nothing about support while the newest of several still has it', async () => {
        // The first two of the three have lost theirs.
        const now = new Date('2025-05-16T12:00:00Z');
        await withQseowSenseRelease({}, { qrsClient: serverOf('31.20.0.0'), now });

        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(warnings()).toContain('can be one of several Qlik Sense releases');
        expect(warnings()).not.toContain('support');
    });

    test.each([
        ['newer than BSI knows', '31.99.0.0', 'is newer than'],
        ['that will not say what it is', undefined, 'Could not find out'],
    ])(
        'does not say it of a release that is a guess: a server %s',
        async (_name, build, expected) => {
            await withQseowSenseRelease({}, { qrsClient: serverOf(build), now: MUCH_LATER });

            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(warnings()).toContain(expected);
            expect(warnings()).not.toContain('support');
        }
    );

    test('looks at the clock of the computer when no time is given', async () => {
        // Past its support whenever this runs.
        await withQseowSenseRelease({ senseVersion: '2022-Nov' });

        expect(warnings()).toContain('that ended on 2024-11-08.');
    });
});

describe('what is said about a release', () => {
    test('a copy of the options keeps it, and the log of the options does not show it', async () => {
        const run = await withQseowSenseRelease({}, { qrsClient: serverOf('31.62.0.0') });

        expect(senseReleaseOf({ ...run, other: 1 })).toEqual(senseReleaseOf(run));
        expect(JSON.stringify(run)).toBe('{"senseVersion":"2026-May"}');
    });

    test('options that never went through the detection name their own release', () => {
        expect(senseReleaseOf({ senseVersion: '2024-May' })).toEqual({
            label: '2024-May',
            source: 'given',
        });
    });

    test.each([
        [{ source: 'given' }, 'given with --sense-version', false],
        [{ source: 'detected', buildVersion: '31.62.3.0' }, 'detected from repository', false],
        [{ source: 'assumed' }, 'assumed', true],
        [{ source: 'detected', buildVersion: '32.1', newer: true }, 'the newest known', true],
        [{ source: 'detected', buildVersion: '31.2', candidates: ['a', 'b'] }, 'of 2 that', true],
    ])('%j', (release, text, uncertain) => {
        expect(describeSenseRelease(release)).toContain(text);
        expect(isSenseReleaseUncertain(release)).toBe(uncertain);
    });
});
