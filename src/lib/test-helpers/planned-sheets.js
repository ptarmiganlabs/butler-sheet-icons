/**
 * Whether the options that leave sheets out, or blur them, pick the right sheets of a real app.
 *
 * Those options go by what Qlik Sense says about a sheet: its place in the app, its title, its status
 * and its tags. The unit tests of the rules have to make all that up, so they cannot tell when Qlik
 * Sense says it in another way than the rules expect. A rule like that matches nothing, and the run
 * says nothing about it: a sheet that somebody asked to have blurred is then readable (issue #909).
 *
 * So the live suites try one option at a time on a real app, as a dry run. A dry run makes the same
 * reads as a real one and decides with the same functions, but starts no browser and changes nothing.
 * {@link findSelectionProblems} compares its answers with facts that were read separately.
 *
 * Only what the app has can be tried. In an app where every sheet is private, `public` and
 * `published` are only seen to match nothing. And the sheets are put in order by the program's own
 * function on both sides, so a wrong order would not show here.
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

import { readCloudAppContext } from '../cloud/cloud-app-context.js';
import { setupEnigmaConnection as setupCloudEnigmaConnection } from '../cloud/cloud-enigma.js';
import { cloudPlanApp } from '../cloud/cloud-plan-app.js';
import QlikSaas from '../cloud/cloud-repo.js';
import { QrsClient } from '../qseow/qrs-client.js';
import { qrsPathWithFilter } from '../qseow/qrs-filter.js';
import { qrsGetList } from '../qseow/qrs-response.js';
import { setupEnigmaConnection as setupQseowEnigmaConnection } from '../qseow/qseow-enigma.js';
import { qseowPlanApp } from '../qseow/qseow-plan-app.js';
import { setupQseowQrsConnection } from '../qseow/qseow-qrs.js';
import { createRunReport } from '../util/run-report.js';
import { readSheetIconState } from './sheet-icon-state.js';

const LOG_PREFIX = 'SHEET SELECTION CHECK';

/** What a dry run can say about a sheet, and what that means for the sheet. */
const MEANING = {
    skip: 'left out',
    blur: 'blurred',
    update: 'given a readable thumbnail',
};

/**
 * @typedef {object} SheetFacts
 * @property {string} id - The sheet's engine object id.
 * @property {string} title - The sheet's title.
 * @property {boolean} shouldHaveIcon - Whether a run without any of the options captures the sheet.
 * @property {'private'|'published'|'public'} status - The sheet's status.
 * @property {'published'} [alsoBlurredBy] - A second status that blurs the sheet. Only for a public
 *     sheet in a Qlik Sense Cloud app that is not published.
 * @property {string[]} [tags] - The names of its tags. Left out in Qlik Sense Cloud, where a sheet
 *     cannot have any.
 */

/**
 * Reads what the options go by from a client-managed Qlik Sense server.
 *
 * Status and tags come from the repository. The program takes the status from the engine.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app to read.
 *
 * @returns {Promise<SheetFacts[]>} One entry per sheet, in the order the program numbers them.
 */
export const readQseowSheetFacts = async (options, appId) => {
    const inRepository = await qrsGetList(
        new QrsClient(setupQseowQrsConnection(options)),
        qrsPathWithFilter('app/object/full', `app.id eq ${appId} and objectType eq 'sheet'`)
    );
    const sheets = await readSheetIconState(setupQseowEnigmaConnection(appId, options), appId, {
        logPrefix: LOG_PREFIX,
        loglevel: options.loglevel,
        connectionLabel: `server ${options.host}`,
    });

    return sheets.map(({ id, title, shouldHaveIcon }) => {
        const { published, approved, tags } = inRepository.find(
            ({ engineObjectId }) => engineObjectId === id
        );
        const shared = approved ? 'public' : 'published';

        return {
            id,
            title,
            shouldHaveIcon,
            status: published ? shared : 'private',
            tags: tags.map(({ name }) => name),
        };
    });
};

/**
 * Reads what the options go by from Qlik Sense Cloud.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app to read.
 *
 * @returns {Promise<SheetFacts[]>} One entry per sheet, in the order the program numbers them.
 */
export const readCloudSheetFacts = async (options, appId) => {
    const saasInstance = new QlikSaas({ url: options.tenanturl, token: options.apikey });
    const { appIsPublished } = await readCloudAppContext(appId, saasInstance);
    const sheets = await readSheetIconState(setupCloudEnigmaConnection(appId, options), appId, {
        logPrefix: LOG_PREFIX,
        loglevel: options.loglevel,
        connectionLabel: `Qlik Sense Cloud tenant ${options.tenanturl}`,
    });

    return sheets.map(({ id, title, shouldHaveIcon, published, approved }) => {
        // `approved` sets the sheets that an app was published with apart from those that its users
        // have added since. An app that is not published has only the first kind, none of them marked.
        const shared = approved || !appIsPublished ? 'public' : 'published';

        return {
            id,
            title,
            shouldHaveIcon,
            status: published ? shared : 'private',
            ...(published && !appIsPublished && { alsoBlurredBy: 'published' }),
        };
    });
};

/**
 * Makes a dry run over an app on a client-managed Qlik Sense server.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app.
 *
 * @returns {Promise<Array<object>>} What the run would do with each sheet, as in its report.
 */
export const planQseowSheets = async (options, appId) => {
    const report = createRunReport({ command: 'qseow create-sheet-thumbnails', dryRun: true });
    await qseowPlanApp(appId, options, report);

    return report.apps[0].sheets;
};

/**
 * Makes a dry run over an app in Qlik Sense Cloud.
 *
 * @param {object} options - The run's options.
 * @param {string} appId - The app.
 *
 * @returns {Promise<Array<object>>} What the run would do with each sheet, as in its report.
 */
export const planCloudSheets = async (options, appId) => {
    const report = createRunReport({ command: 'qscloud create-sheet-thumbnails', dryRun: true });
    const saasInstance = new QlikSaas({ url: options.tenanturl, token: options.apikey });
    await cloudPlanApp(appId, saasInstance, options, report);

    return report.apps[0].sheets;
};

/**
 * The options to try on an app, each with a value that the app can answer.
 *
 * @param {SheetFacts[]} sheets - The app's sheets.
 * @param {SheetFacts} sheet - The sheet to pick by its number, title and tag.
 *
 * @returns {Array<{label: string, options: object, action: string, picks: (sheet: SheetFacts) => boolean}>}
 *     Per try: what to call it, the options to add to the run's own, what should happen to the sheets
 *     that they pick, and which ones those are.
 */
const tries = (sheets, sheet) => {
    const number = String(sheets.indexOf(sheet) + 1);
    const byWhat = [
        ['Number', number, (other) => other === sheet],
        ['Title', sheet.title, ({ title }) => title === sheet.title],
        ...['public', 'published', 'private'].map((status) => [
            'Status',
            status,
            (other, verb) =>
                other.status === status || (verb === 'blur' && other.alsoBlurredBy === status),
        ]),
        ...(sheet.tags ?? [])
            .slice(0, 1)
            .map((tag) => ['Tag', tag, ({ tags }) => tags.includes(tag)]),
    ];

    return byWhat.flatMap(([what, value, picks]) => {
        const attempt = (verb, action) => ({
            label: `--${verb}-sheet-${what.toLowerCase()} "${value}"`,
            // An array, as the command line makes of it.
            options: { [`${verb}Sheet${what}`]: [value] },
            action,
            picks: (other) => picks(other, verb),
        });

        // The command line takes no `private` for blurring.
        return value === 'private' && what === 'Status'
            ? [attempt('exclude', 'skip')]
            : [attempt('exclude', 'skip'), attempt('blur', 'blur')];
    });
};

/**
 * Tries the options on an app, one at a time, and lists the sheets for which one of them does not do
 * what it says.
 *
 * @param {SheetFacts[]} sheets - What is known about the app's sheets.
 * @param {(options: object) => Promise<Array<object>>} plan - Makes a dry run over the app, with
 *     these options added to the run's own.
 *
 * @returns {Promise<string[]>} One sentence per problem. Empty when there is none.
 */
export const findSelectionProblems = async (sheets, plan) => {
    const captured = sheets.filter(({ shouldHaveIcon }) => shouldHaveIcon);
    // One with a tag if there is one, so that the same sheet serves for every option.
    const sheet = captured.findLast(({ tags }) => tags?.length > 0) ?? captured.at(-1);
    if (!sheet) {
        return ['The app has no sheet that should get a thumbnail'];
    }

    const problems = [];
    // Said rather than passed over: the two options for tags would go untested without a word.
    if (sheet.tags?.length === 0) {
        problems.push(
            'No sheet has a tag, so the options for tags cannot be tried. In the QMC, put a tag on ' +
                'one of the app objects that are sheets of this app.'
        );
    }

    const none = { label: 'No option', options: {}, action: 'update', picks: () => false };
    for (const { label, options, action, picks } of [none, ...tries(sheets, sheet)]) {
        const planned = await plan(options);

        sheets.forEach((other, index) => {
            const wanted = picks(other) ? action : 'update';
            const expected = other.shouldHaveIcon ? wanted : 'skip';
            const actual = planned.find(({ id }) => id === other.id)?.action;

            if (actual !== expected) {
                problems.push(
                    `${label}: sheet ${index + 1} "${other.title}" should be ${MEANING[expected]}, ` +
                        `but would be ${MEANING[actual] ?? 'forgotten'}`
                );
            }
        });
    }

    return problems;
};
