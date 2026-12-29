/**
 * Finds out which Qlik Sense release a client-managed server runs (issue #1088).
 *
 * The hub's markup differs between releases, and one of the ways a run signs out depends on it: see
 * `qseow-selectors.js`. The release used to be whatever `--sense-version` said. Now the server is
 * asked, and the option is there to overrule the answer.
 *
 * **Qlik Cloud has no counterpart, on purpose.** It has no releases - every tenant is updated
 * continuously - and nothing in `src/lib/cloud` depends on one. Don't mirror this module there.
 */

import { logger } from '../../globals.js';
import { QseowError } from '../util/errors.js';
import { setupQseowQrsConnection } from './qseow-qrs.js';
import { QrsClient } from './qrs-client.js';
import {
    AUTO_QSEOW_SENSE_VERSION,
    DEFAULT_QSEOW_SENSE_VERSION,
    OLDEST_QSEOW_SENSE_VERSION,
    QSEOW_SENSE_SUPPORT_ENDS,
    QSEOW_SENSE_VERSIONS,
} from './qseow-selectors.js';

/** How long the server gets to say what it is. It normally takes a fraction of a second. */
export const SENSE_RELEASE_TIMEOUT_MS = 5000;

/** How much of a refusal or an unreadable answer is quoted. */
const QUOTED_LENGTH = 200;

/** Where the release a run uses came from. */
export const SENSE_RELEASE_SOURCES = Object.freeze({
    /** Somebody named it, with the option or its environment variable. */
    GIVEN: 'given',
    /** The server said it. */
    DETECTED: 'detected',
    /** The server could not be asked, or gave no usable answer. */
    ASSUMED: 'assumed',
});

/**
 * The first repository build of each release, newest first.
 *
 * `GET /qrs/about` gives the build of the repository service, such as `31.62.3.0`. That is neither
 * the name of the release nor its product version (14.x, 15.x), and Qlik publishes no list. The
 * first two numbers say which release it is. The third one changes with patches, and `buildDate` is
 * no help: a patch of an old release has a new date. A build between two rows belongs to the older.
 *
 * To add a release: ask a server that runs it for `/qrs/about`, and put the first two numbers of
 * `buildVersion` in a row at the top. The label has to be in `QSEOW_SENSE_SUPPORT_ENDS` too, with
 * the end of its support, and in the selector map, which takes a look at the user menu in the hub of
 * the new release.
 *
 * Rows without a remark come from a server, or an answer, whose release was known. The others:
 *
 * - "by date": the build is known, and its build date fits this release. The releases from
 *   2023-May to 2024-Nov have the same selectors, so a mistake there only changes what the log
 *   says: the name of the release, and the date its support ended.
 * - "by elimination": no build is known, but only this release came between its neighbours.
 *
 * `candidates` lists the releases a row can't tell apart. Its label is the newest of them.
 */
const FIRST_BUILDS = Object.freeze([
    { build: [31, 67], label: '2026-Nov' },
    { build: [31, 62], label: '2026-May' },
    { build: [31, 56], label: '2025-Nov' },
    { build: [31, 48], label: '2025-May' }, // By elimination.
    { build: [31, 47], label: '2024-Nov' },
    { build: [31, 43], label: '2024-May' },
    { build: [31, 39], label: '2024-Feb' }, // By date.
    { build: [31, 36], label: '2023-Nov' }, // By date.
    { build: [31, 34], label: '2023-Aug' },
    // No build is known for these three. 31.11 was built months before the first of them.
    { build: [31, 12], label: '2023-May', candidates: ['2022-Nov', '2023-Feb', '2023-May'] },
    { build: [0, 0], label: 'pre-2022-Nov' },
]);

/**
 * @typedef {object} SenseRelease
 * @property {string} label - A release label, as `--sense-version` takes it.
 * @property {string} source - One of {@link SENSE_RELEASE_SOURCES}.
 * @property {string} [buildVersion] - The repository build the server reported.
 * @property {boolean} [newer] - The build is newer than every release BSI knows.
 * @property {string[]} [candidates] - The releases the build can be, when it can be several.
 */

/**
 * Where a run's options carry the release that was settled for it. A symbol, so that it follows a
 * copy of the options without looking like an option: it is in no log line and no command line.
 */
const SENSE_RELEASE = Symbol('sense release');

/**
 * Compares two builds by their first two numbers.
 *
 * @param {number[]} a - One build.
 * @param {number[]} b - Another.
 *
 * @returns {number} Below zero when `a` is older, above when it is newer, zero when they are the same.
 */
const compareBuilds = (a, b) => a[0] - b[0] || a[1] - b[1];

/**
 * Turns the build of a repository service into a release.
 *
 * @param {unknown} buildVersion - What the server gave as its `buildVersion`.
 *
 * @returns {{label: string, newer?: boolean, candidates?: string[]}|null} The release, or `null` when
 *     this is no build version.
 *
 * @throws {QseowError} When the table gives a label that `--sense-version` doesn't know. No selectors
 *     exist for it, and that has to show here and not as `undefined` in the logout.
 */
export const releaseFromBuildVersion = (buildVersion) => {
    const numbers = /^(\d+)\.(\d+)(?:\.\d+)*$/.exec(
        typeof buildVersion === 'string' ? buildVersion.trim() : ''
    );
    if (!numbers) {
        return null;
    }

    const build = [Number(numbers[1]), Number(numbers[2])];
    const row = FIRST_BUILDS.find((first) => compareBuilds(first.build, build) <= 0);

    if (!QSEOW_SENSE_VERSIONS.includes(row.label)) {
        throw new QseowError(
            `Repository build ${buildVersion} was taken for Qlik Sense "${row.label}", which is not a release Butler Sheet Icons knows. This is a mistake in Butler Sheet Icons.`
        );
    }

    return {
        label: row.label,
        ...(compareBuilds(build, FIRST_BUILDS[0].build) > 0 && { newer: true }),
        ...(row.candidates && { candidates: row.candidates }),
    };
};

/**
 * Shortens what a server or a network error said, so that it fits in one log line.
 *
 * @param {unknown} said - The text.
 *
 * @returns {string} One line.
 */
const quoted = (said) => {
    const line = String(said).replaceAll(/\s+/g, ' ').trim();

    return line.length > QUOTED_LENGTH ? `${line.slice(0, QUOTED_LENGTH)}...` : line;
};

/**
 * Asks the repository service for its build version. Never throws.
 *
 * @param {object} options - Command options.
 * @param {object} [qrsClient] - The client to use. Made from the options when left out.
 *
 * @returns {Promise<{buildVersion?: unknown, problem?: string}>} The answer, or why there is none.
 */
const readBuildVersion = async (options, qrsClient) => {
    const signal = AbortSignal.timeout(SENSE_RELEASE_TIMEOUT_MS);

    try {
        const client = qrsClient ?? new QrsClient(setupQseowQrsConnection(options));
        const { body } = await client.Get('about', { signal });

        return { buildVersion: body?.buildVersion };
    } catch (err) {
        return {
            problem: signal.aborted
                ? `no answer within ${SENSE_RELEASE_TIMEOUT_MS / 1000} seconds`
                : quoted(err?.message ?? err),
        };
    }
};

/**
 * Finds out the release from the server, and falls back to the newest one BSI knows.
 *
 * @param {object} options - Command options.
 * @param {object} [qrsClient] - The client to use.
 *
 * @returns {Promise<SenseRelease>} The release.
 */
const detectSenseRelease = async (options, qrsClient) => {
    const { buildVersion, problem } = await readBuildVersion(options, qrsClient);
    // Outside the `try` above: a mistake in the table must not pass for a server that can't be asked.
    const found = problem ? null : releaseFromBuildVersion(buildVersion);

    if (!found) {
        const reason =
            problem ??
            (buildVersion === undefined
                ? 'its answer has no build version'
                : `"${quoted(buildVersion)}" is not a build version`);
        logger.warn(
            `QSEOW: Could not find out which Qlik Sense release the server runs: ${reason}. The run goes on as if it were ${DEFAULT_QSEOW_SENSE_VERSION}. To name the release yourself, use --sense-version.`
        );

        return { label: DEFAULT_QSEOW_SENSE_VERSION, source: SENSE_RELEASE_SOURCES.ASSUMED };
    }

    return { ...found, source: SENSE_RELEASE_SOURCES.DETECTED, buildVersion };
};

/**
 * The day the support of a release ended.
 *
 * @param {string} label - The release.
 * @param {Date} now - The time to look from.
 *
 * @returns {string|null} The last day it was supported, or `null` while it still is.
 */
const supportEndedOn = (label, now) => {
    const lastDay = QSEOW_SENSE_SUPPORT_ENDS[label];

    // Both are `YYYY-MM-DD`, so the order of the text is the order of the days.
    return lastDay && now.toISOString().slice(0, 10) > lastDay ? lastDay : null;
};

/**
 * What an administrator should know about the release that was settled. One warning at most: a build
 * that fits several old releases gets one text about both things.
 *
 * @param {SenseRelease} release - The release.
 * @param {Date} now - The time to look from.
 *
 * @returns {string|null} The warning, or `null` when there is nothing to say.
 */
const releaseWarning = ({ label, source, buildVersion, newer, candidates }, now) => {
    // The warning about it has been given, with the reason. BSI only guesses the release then, and
    // for a newer server too, so neither is the place to say that support has ended.
    if (source === SENSE_RELEASE_SOURCES.ASSUMED) {
        return null;
    }
    if (newer) {
        return `The server's repository build ${buildVersion} is newer than the Qlik Sense releases this version of Butler Sheet Icons knows. The run goes on as if it were ${label}, the newest one it knows.`;
    }

    const endedOn = supportEndedOn(label, now);
    const rule = 'Butler Sheet Icons supports a Qlik Sense release for 24 months, as Qlik does';
    const upgrade = 'upgrade Qlik Sense to a release that is still supported';

    if (candidates) {
        const several = `The server's repository build ${buildVersion} can be one of several Qlik Sense releases: ${candidates.join(', ')}. The run goes on as if it were ${label}. To name the release yourself, use --sense-version.`;

        // The label is the newest of them, so when its support has ended, theirs has too.
        return endedOn
            ? `${several} All of them are past their support. ${rule}, and for the newest of them that ended on ${endedOn}. A coming major version of Butler Sheet Icons will not accept these releases. To be ready for that, ${upgrade}.`
            : several;
    }
    if (!endedOn) {
        return null;
    }

    const isOldest = label === OLDEST_QSEOW_SENSE_VERSION;
    const name = `Qlik Sense ${label}${isOldest ? ' (any release before November 2022)' : ''}`;
    const support = `which is past its support. ${rule}, and for ${isOldest ? 'the last of those' : 'this one'} that ended on ${endedOn}. The run goes on, but a coming major version of Butler Sheet Icons will not accept this release.`;

    // The server isn't asked when somebody named the release, so it can be a newer one by now: a
    // name left in a script after an upgrade. That comes before the advice to upgrade.
    return source === SENSE_RELEASE_SOURCES.GIVEN
        ? `--sense-version or BSI_QSEOW_CST_SENSE_VERSION names ${name}, ${support} If the server runs a newer release, leave out the option and the variable, and Butler Sheet Icons asks the server. If it doesn't, ${upgrade}.`
        : `The server runs ${name}, ${support} To be ready for that, ${upgrade}.`;
};

/**
 * Settles which Qlik Sense release a run is made for: the one that was named, else the one the
 * server says, else the newest one BSI knows.
 *
 * The options that were passed in are left as they are. A second run with the same object would
 * otherwise take what the first one found for something the user asked for.
 *
 * This is also where a run says that the support of its release has ended, so it says it once.
 *
 * @param {object} options - Command options. `senseVersion` is a release label, or `auto` or nothing
 *     to ask the server.
 * @param {object} [context] - Context.
 * @param {object} [context.qrsClient] - The client to use. For tests.
 * @param {Date} [context.now] - The time of the run. For tests.
 *
 * @returns {Promise<object>} A copy of the options for this run, where `senseVersion` is a release.
 *
 * @throws {QseowError} Only for a mistake in the table of builds.
 */
export const withQseowSenseRelease = async (options, { qrsClient, now = new Date() } = {}) => {
    const asked = options.senseVersion ?? AUTO_QSEOW_SENSE_VERSION;
    const release =
        asked === AUTO_QSEOW_SENSE_VERSION
            ? await detectSenseRelease(options, qrsClient)
            : { label: asked, source: SENSE_RELEASE_SOURCES.GIVEN };

    const warning = releaseWarning(release, now);
    if (warning) {
        logger.warn(`QSEOW: ${warning}`);
    }

    logger.verbose(`QSEOW: Qlik Sense release ${release.label}, ${describeSenseRelease(release)}`);

    return { ...options, senseVersion: release.label, [SENSE_RELEASE]: release };
};

/**
 * The release a run is made for.
 *
 * @param {object} options - The options from {@link withQseowSenseRelease}, or a copy of them.
 *
 * @returns {SenseRelease} The release. For options that never went through there, what they name.
 */
export const senseReleaseOf = (options) =>
    options[SENSE_RELEASE] ?? {
        label: options.senseVersion,
        source: SENSE_RELEASE_SOURCES.GIVEN,
    };

/**
 * Says where a release came from.
 *
 * @param {SenseRelease} release - The release.
 *
 * @returns {string} A phrase to put after the label.
 */
export const describeSenseRelease = ({ source, buildVersion, newer, candidates }) => {
    if (source === SENSE_RELEASE_SOURCES.GIVEN) {
        return 'given with --sense-version or BSI_QSEOW_CST_SENSE_VERSION';
    }
    if (source === SENSE_RELEASE_SOURCES.ASSUMED) {
        return 'assumed, as the server did not say';
    }

    const build = `repository build ${buildVersion}`;
    if (newer) {
        return `the newest known, for the newer ${build}`;
    }

    return candidates
        ? `the newest of ${candidates.length} that fit ${build}`
        : `detected from ${build}`;
};

/**
 * Whether naming the release with `--sense-version` could help: BSI isn't sure of it.
 *
 * @param {SenseRelease} release - The release.
 *
 * @returns {boolean} `true` for a release that is assumed, newer than BSI knows, or one of several.
 */
export const isSenseReleaseUncertain = ({ source, newer, candidates }) =>
    source === SENSE_RELEASE_SOURCES.ASSUMED || newer === true || candidates !== undefined;
