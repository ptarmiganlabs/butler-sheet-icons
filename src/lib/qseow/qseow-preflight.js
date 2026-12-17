import qrsInteract from 'qrs-interact';
import { logger } from '../../globals.js';
import { setupQseowQrsConnection } from './qseow-qrs.js';
import { QseowError } from '../util/errors.js';
import { qrsFilterAnyOf, qrsPathWithFilter, toFilterValueList } from './qrs-filter.js';
import { qrsGetCount, qrsGetList } from './qrs-response.js';

/**
 * Checks a QSEoW run makes once, before the first app is opened (issue #1099).
 *
 * A selector that matches nothing in one app is normal: a tag can apply to some apps and not
 * others. A selector that names something the repository does not have at all is an operator
 * error - a typo, or a tag renamed in the QMC - and it is the same error in every app. Found per
 * app, it would only show after most of the apps had been processed. For `--blur-sheet-tag` that
 * means readable thumbnails of the sheets meant to be hidden, published to the hub where every
 * user of the app can see them. So these checks refuse the run before anything is captured.
 */

/**
 * The options whose tags must exist, each with what a missing tag would have done.
 *
 * Checked and reported one option at a time, never as one combined lookup: the per-app lookups
 * keep the two apart so an exclude tag cannot become a blurred sheet, and a refusal has to say
 * which of the two named the missing tag.
 */
const SHEET_TAG_OPTIONS = [
    {
        key: 'blurSheetTag',
        option: '--blur-sheet-tag',
        consequence: 'the sheets it should blur would get readable thumbnails',
    },
    {
        key: 'excludeSheetTag',
        option: '--exclude-sheet-tag',
        consequence: 'the sheets it should exclude would get thumbnails',
    },
];

/**
 * How many existing tag names a refusal lists. Enough to spot a misspelling among them, without
 * a site with thousands of tags filling the log.
 */
const LISTED_TAG_LIMIT = 25;

/**
 * The names of the tags that exist in the repository, for a refusal message.
 *
 * Only a help for the reader: when the list cannot be read, the refusal stands without it.
 *
 * @param {object} qrsInteractInstance - A configured `qrs-interact` instance.
 *
 * @returns {Promise<string[]|null>} The tag names, sorted, or null when they could not be read.
 */
const readTagNames = async (qrsInteractInstance) => {
    try {
        const tags = await qrsGetList(qrsInteractInstance, 'tag');

        return tags
            .map((tag) => tag?.name)
            .filter((name) => typeof name === 'string')
            .sort((a, b) => a.localeCompare(b, 'en'));
    } catch (err) {
        logger.verbose(`Could not list the repository's tags: ${err?.message ?? err}`);

        return null;
    }
};

/**
 * One log line naming the tags that do exist.
 *
 * @param {string[]|null} names - The existing tag names, or null when they could not be read.
 *
 * @returns {string|null} The line, or null when there is nothing to say.
 */
const describeExistingTags = (names) => {
    if (names === null) {
        return null;
    }

    if (names.length === 0) {
        return 'The Qlik Sense repository has no tags at all.';
    }

    const shown = names.slice(0, LISTED_TAG_LIMIT).map((name) => JSON.stringify(name));
    const more = names.length - shown.length;
    const rest = more > 0 ? `, and ${more} more` : '';

    return `Tags that exist in the Qlik Sense repository (${names.length}): ${shown.join(', ')}${rest}.`;
};

/**
 * The tags each sheet-tag option names, as the per-app lookup will query them.
 *
 * The same value list `getSheetsTaggedWith` builds (`toFilterValueList`), so a value it would
 * query is a value checked here. A blank or whitespace-only tag is kept: the per-app lookup
 * queries it, and it matches nothing.
 *
 * @param {object} options - The run's options bag.
 *
 * @returns {Array<{option: string, consequence: string, tags: string[]}>} One entry per option
 *     that names at least one tag, in a fixed order: blur, then exclude.
 */
export const namedSheetTags = (options) =>
    SHEET_TAG_OPTIONS.map(({ key, option, consequence }) => ({
        option,
        consequence,
        tags: [...new Set(toFilterValueList(options[key]))],
    })).filter((check) => check.tags.length > 0);

/**
 * Checks that every tag named by `--blur-sheet-tag` and `--exclude-sheet-tag` exists in the
 * Qlik Sense repository, and refuses the run when one does not.
 *
 * Each tag is counted with `tag/count?filter=(name eq '<tag>')`: the same value list and the same
 * `eq` comparison as the per-app lookup of the sheets carrying it (`getSheetsTaggedWith`), so a
 * tag counted here is one that lookup can match, whatever QRS does about case.
 *
 * A tag that exists but is on no sheet of an app is not checked here. That is an ordinary
 * outcome across a set of apps, and the per-app lookup reports it.
 *
 * Fails closed: when QRS cannot answer, the run is refused too, since a tag that cannot be
 * checked is no safer than one that does not exist.
 *
 * @param {object} options - The run's options bag.
 * @param {string|string[]} [options.blurSheetTag] - Tags naming sheets to blur.
 * @param {string|string[]} [options.excludeSheetTag] - Tags naming sheets to exclude.
 * @param {object} [deps] - Injection seam for tests.
 * @param {object} [deps.qrsInteractInstance] - A configured `qrs-interact` instance. Built from
 *     the options when not given.
 *
 * @returns {Promise<Array<{option: string, tags: string[]}>>} The options that named tags, with
 *     their tags, all of which exist. Empty when neither option named one, in which case QRS is
 *     not asked anything.
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
export const verifyQseowSheetTagsExist = async (options, { qrsInteractInstance } = {}) => {
    const checks = namedSheetTags(options);

    if (checks.length === 0) {
        logger.debug('No --blur-sheet-tag or --exclude-sheet-tag supplied, no sheet tags to check');
        return [];
    }

    const qrs = qrsInteractInstance ?? new qrsInteract(setupQseowQrsConnection(options));
    const missing = [];

    for (const check of checks) {
        for (const tag of check.tags) {
            let count;
            try {
                count = await qrsGetCount(
                    qrs,
                    qrsPathWithFilter('tag/count', qrsFilterAnyOf('name', tag))
                );
            } catch (err) {
                throw new QseowError(
                    `Could not check that the tag ${JSON.stringify(tag)} named by ${check.option} exists in the Qlik Sense repository, so the run was not started: ${err?.message ?? err}`,
                    { cause: err }
                );
            }

            if (count > 0) {
                logger.info(
                    `${check.option}: tag ${JSON.stringify(tag)} exists in the Qlik Sense repository`
                );
            } else {
                missing.push({ ...check, tag });
            }
        }
    }

    if (missing.length === 0) {
        return checks.map(({ option, tags }) => ({ option, tags }));
    }

    for (const { option, tag, consequence } of missing) {
        logger.error(
            `${option} names a tag that does not exist in the Qlik Sense repository: ${JSON.stringify(tag)}. Without it ${consequence}, so the run was not started.`
        );
    }

    const existing = describeExistingTags(await readTagNames(qrs));
    if (existing) {
        logger.error(existing);
    }
    // QRS answers as the API user, so a tag its security rules hide counts as missing: the per-app
    // lookup, asked as the same account, could not match it either.
    logger.error(
        'Check the spelling of the tag, or create it in the QMC (Tags) and put it on the sheets (App objects). If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.'
    );

    const named = missing.map(({ option, tag }) => `${option} ${JSON.stringify(tag)}`).join(', ');
    throw new QseowError(
        `${missing.length === 1 ? 'Sheet tag' : 'Sheet tags'} not found in the Qlik Sense repository: ${named}`
    );
};

/**
 * The label of the sheet-tag check's row in the live view.
 */
const SHEET_TAG_STEP = 'sheet tags';

/**
 * Runs the sheet-tag check as a step of a run's pre-flight, with its row in the live view.
 *
 * Does nothing when neither option names a tag, so a run without them shows no row. Otherwise
 * the row is begun, then resolved as done with the checked tags, or as failed before the
 * refusal is passed on, so a refused run never leaves the row animating.
 *
 * @param {object} options - The run's options bag.
 * @param {object|null} live - The run's live view, or null on every other rung and on dry runs.
 * @param {object} [deps] - Injection seam for tests, passed to {@link verifyQseowSheetTagsExist}.
 *
 * @returns {Promise<void>}
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
export const runQseowSheetTagPreflight = async (options, live, deps = {}) => {
    if (namedSheetTags(options).length === 0) {
        return;
    }

    live?.beginStep(SHEET_TAG_STEP);
    let checked;
    try {
        checked = await verifyQseowSheetTagsExist(options, deps);
    } catch (err) {
        live?.stepFailed(SHEET_TAG_STEP);
        throw err;
    }

    if (live) {
        const detail = checked.map(
            ({ option, tags }) => `${option} ${tags.map((tag) => JSON.stringify(tag)).join(', ')}`
        );
        live.stepDone(SHEET_TAG_STEP, detail.join(live.sep));
    }
};
