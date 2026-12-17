import qrsInteract from 'qrs-interact';
import { logger } from '../../globals.js';
import { setupQseowQrsConnection } from './qseow-qrs.js';
import { QseowError } from '../util/errors.js';
import { isSupplied } from '../util/option-values.js';
import { qrsFilterAnyOf, qrsPathWithFilter, toFilterValueList } from './qrs-filter.js';
import { qrsGetCount, qrsGetList } from './qrs-response.js';

/**
 * Checks a QSEoW run makes once, before the first app is opened (issues #1099 and #1286).
 *
 * A selector that matches nothing in one app is normal: a tag can apply to some apps and not
 * others. A selector that names something the repository does not have at all is an operator
 * error - a typo, or a tag renamed in the QMC - and it is the same error in every app. Found per
 * app, it would only show after most of the apps had been processed. For `--blur-sheet-tag` that
 * means readable thumbnails of the sheets meant to be hidden, published to the hub where every
 * user of the app can see them. So these checks refuse the run before anything is captured.
 *
 * `--qliksensetag` is the same gap one level up: a tag that does not exist selects no apps, which
 * without `--appid` looks like a tag nobody has put on an app yet, and with `--appid` goes
 * unnoticed while the run processes only the named apps.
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
 * The tags `--qliksensetag` names, as the run selects apps by them.
 *
 * Whether a tag was named at all is `isSupplied`'s call, the one the workers make too before they
 * look apps up by tag, and the one the wizard makes when it passes a blank answer through as
 * "none" ("Leave empty for none"). So a blank or whitespace-only `--qliksensetag` is no tag: it is
 * neither looked up nor checked. When a tag was named, the values are those the app lookup
 * (`listAppsByTag`) queries, so a value it would query is a value checked here.
 *
 * This differs from the sheet tags on purpose, and the two must not be made to match. A blank
 * `--blur-sheet-tag` is kept, checked and refused (see {@link SHEET_TAGS}): blurring is a
 * confidentiality control, so a value that cannot be a tag fails closed rather than letting
 * readable thumbnails through. An app tag protects nothing, it only picks apps, and blank is
 * already its declared "none" (the option's default is `''`). Refusing a blank one would refuse
 * runs the wizard builds, for an outcome - no apps from the tag - that is the same either way.
 *
 * @param {object} options - The run's options bag.
 * @param {string|string[]} [options.qliksensetag] - The tag(s) apps are selected by.
 *
 * @returns {string[]} The tags, each once, in the order given. Empty when none was named.
 */
export const appSelectionTags = (options) =>
    isSupplied(options.qliksensetag) ? [...new Set(toFilterValueList(options.qliksensetag))] : [];

/**
 * The two kinds of tag a run names, and how a check of each is worded and shown.
 *
 * - `options`: the options naming tags of this kind, each with what a missing tag would do.
 * - `values`: the tags one option names, as the lookup they feed will query them.
 * - `noun`: what the refusal calls a tag of this kind.
 * - `carriers`: where in the QMC a tag of this kind is put on something.
 * - `step`: the label of the check's row in the live view.
 * - `nothingToCheck`: the debug line when no option of this kind names a tag.
 */
const SHEET_TAGS = {
    options: SHEET_TAG_OPTIONS,
    // The same value list `getSheetsTaggedWith` builds (`toFilterValueList`), so a value it would
    // query is a value checked here. A blank or whitespace-only tag is kept: the per-app lookup
    // queries it, and it matches nothing, so it is refused. Deliberately unlike a blank app tag,
    // which is no tag at all (see `appSelectionTags`): blurring is a confidentiality control, and
    // fails closed.
    values: (value) => [...new Set(toFilterValueList(value))],
    noun: 'Sheet tag',
    carriers: 'the sheets (App objects)',
    step: 'sheet tags',
    nothingToCheck: 'No --blur-sheet-tag or --exclude-sheet-tag supplied, no sheet tags to check',
};

const APP_TAGS = {
    options: [
        {
            key: 'qliksensetag',
            option: '--qliksensetag',
            consequence: 'the apps it should select would be left out of the run',
        },
    ],
    values: (value) => appSelectionTags({ qliksensetag: value }),
    noun: 'App tag',
    carriers: 'the apps (Apps)',
    step: 'app tag',
    nothingToCheck: 'No --qliksensetag supplied, no app tag to check',
};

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
 * The tags each option of one kind names.
 *
 * @param {object} kind - {@link SHEET_TAGS} or {@link APP_TAGS}.
 * @param {object} options - The run's options bag.
 *
 * @returns {Array<{option: string, consequence: string, tags: string[]}>} One entry per option
 *     that names at least one tag, in the kind's fixed order.
 */
const namedTags = (kind, options) =>
    kind.options
        .map(({ key, option, consequence }) => ({
            option,
            consequence,
            tags: kind.values(options[key]),
        }))
        .filter((check) => check.tags.length > 0);

/**
 * The tags each sheet-tag option names, as the per-app lookup will query them.
 *
 * @param {object} options - The run's options bag.
 *
 * @returns {Array<{option: string, consequence: string, tags: string[]}>} One entry per option
 *     that names at least one tag, in a fixed order: blur, then exclude.
 */
export const namedSheetTags = (options) => namedTags(SHEET_TAGS, options);

/**
 * Checks that every tag the options of one kind name exists in the Qlik Sense repository, and
 * refuses the run when one does not.
 *
 * Each tag is counted with `tag/count?filter=(name eq '<tag>')`: the same `eq` comparison, and
 * the same quoting, as the lookup the tag feeds, so a tag counted here is one that lookup can
 * match, whatever QRS does about case.
 *
 * A tag that exists but is on nothing the run reaches is not checked here. That is an ordinary
 * outcome, and the lookup that uses the tag reports it.
 *
 * Fails closed: when QRS cannot answer, the run is refused too, since a tag that cannot be
 * checked is no safer than one that does not exist.
 *
 * QRS answers as the API user, so a tag its security rules hide counts as missing: the lookup
 * that uses the tag, asked as the same account, could not match it either.
 *
 * @param {object} kind - {@link SHEET_TAGS} or {@link APP_TAGS}.
 * @param {object} options - The run's options bag.
 * @param {object} [deps] - Injection seam for tests.
 * @param {object} [deps.qrsInteractInstance] - A configured `qrs-interact` instance. Built from
 *     the options when not given.
 *
 * @returns {Promise<Array<{option: string, tags: string[]}>>} The options that named tags, with
 *     their tags, all of which exist. Empty when no option of the kind named one, in which case
 *     QRS is not asked anything.
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
const verifyTagsExist = async (kind, options, { qrsInteractInstance } = {}) => {
    const checks = namedTags(kind, options);

    if (checks.length === 0) {
        logger.debug(kind.nothingToCheck);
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
    logger.error(
        `Check the spelling of the tag, or create it in the QMC (Tags) and put it on ${kind.carriers}. If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.`
    );

    const named = missing.map(({ option, tag }) => `${option} ${JSON.stringify(tag)}`).join(', ');
    const noun = missing.length === 1 ? kind.noun : kind.noun + 's';
    throw new QseowError(`${noun} not found in the Qlik Sense repository: ${named}`);
};

/**
 * Checks that every tag named by `--blur-sheet-tag` and `--exclude-sheet-tag` exists in the
 * Qlik Sense repository, and refuses the run when one does not (issue #1099).
 *
 * The value list and the `eq` comparison are those of the per-app lookup of the sheets carrying
 * a tag (`getSheetsTaggedWith`). A tag that exists but is on no sheet of an app proceeds: the
 * per-app lookup reports it.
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
export const verifyQseowSheetTagsExist = (options, deps) =>
    verifyTagsExist(SHEET_TAGS, options, deps);

/**
 * Checks that every tag named by `--qliksensetag` exists in the Qlik Sense repository, and
 * refuses the run when one does not (issue #1286).
 *
 * The comparison is that of the app lookup (`listAppsByTag`, `tags.name eq '<tag>'`). A tag that
 * exists but is on no app proceeds: without `--appid` the run then stops with "No apps to
 * process", and with it the named apps are processed.
 *
 * @param {object} options - The run's options bag.
 * @param {string|string[]} [options.qliksensetag] - The tag(s) apps are selected by.
 * @param {object} [deps] - Injection seam for tests.
 * @param {object} [deps.qrsInteractInstance] - A configured `qrs-interact` instance. Built from
 *     the options when not given.
 *
 * @returns {Promise<Array<{option: string, tags: string[]}>>} `--qliksensetag` with its tags, all
 *     of which exist. Empty when it named none, in which case QRS is not asked anything.
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
export const verifyQseowAppTagsExist = (options, deps) => verifyTagsExist(APP_TAGS, options, deps);

/**
 * Runs the tag check of one kind as a step of a run's pre-flight, with its row in the live view.
 *
 * Does nothing when no option of the kind names a tag, so a run without them shows no row.
 * Otherwise the row is begun, then resolved as done with the checked tags, or as failed before
 * the refusal is passed on, so a refused run never leaves the row animating.
 *
 * @param {object} kind - {@link SHEET_TAGS} or {@link APP_TAGS}.
 * @param {object} options - The run's options bag.
 * @param {object|null} live - The run's live view, or null on every other rung and on dry runs.
 * @param {object} [deps] - Injection seam for tests, passed to {@link verifyTagsExist}.
 *
 * @returns {Promise<void>}
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
const runTagPreflight = async (kind, options, live, deps = {}) => {
    if (namedTags(kind, options).length === 0) {
        return;
    }

    live?.beginStep(kind.step);
    let checked;
    try {
        checked = await verifyTagsExist(kind, options, deps);
    } catch (err) {
        live?.stepFailed(kind.step);
        throw err;
    }

    if (live) {
        const detail = checked.map(
            ({ option, tags }) => `${option} ${tags.map((tag) => JSON.stringify(tag)).join(', ')}`
        );
        live.stepDone(kind.step, detail.join(live.sep));
    }
};

/**
 * Runs the sheet-tag check (`--blur-sheet-tag`, `--exclude-sheet-tag`) as a step of a run's
 * pre-flight, with its row, `sheet tags`, in the live view.
 *
 * @param {object} options - The run's options bag.
 * @param {object|null} live - The run's live view, or null on every other rung and on dry runs.
 * @param {object} [deps] - Injection seam for tests, passed to {@link verifyQseowSheetTagsExist}.
 *
 * @returns {Promise<void>}
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
export const runQseowSheetTagPreflight = (options, live, deps) =>
    runTagPreflight(SHEET_TAGS, options, live, deps);

/**
 * Runs the app-tag check (`--qliksensetag`) as a step of a run's pre-flight, with its row,
 * `app tag`, in the live view. Called before the app list is read.
 *
 * @param {object} options - The run's options bag.
 * @param {object|null} live - The run's live view, or null when the run has none.
 * @param {object} [deps] - Injection seam for tests, passed to {@link verifyQseowAppTagsExist}.
 *
 * @returns {Promise<void>}
 *
 * @throws {QseowError} When a tag does not exist, or QRS could not answer.
 */
export const runQseowAppTagPreflight = (options, live, deps) =>
    runTagPreflight(APP_TAGS, options, live, deps);
