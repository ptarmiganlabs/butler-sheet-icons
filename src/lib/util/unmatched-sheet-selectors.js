import { toOptionValueList } from './option-values.js';

/**
 * Finds the sheet numbers and titles an operator gave that match no sheet (issue #1280).
 *
 * In one app that is normal: "blur sheet 5" over a tag of apps, where some have three sheets. In
 * every app of a run it is most often a typing mistake or a sheet that was renamed, and for blur
 * that means a sheet was published readable. So the log says it for each app, and the run's
 * summary and the JSON report say it for the run. Nothing is refused and no exit code changes.
 */

/**
 * The options that name sheets by number or title, in the order they are reported.
 *
 * Blur first: a sheet that was not blurred can be read by everyone who sees the app, while a sheet
 * that was not excluded only got a thumbnail. The tag options are left out because a tag that does
 * not exist stops the run before its first app (issue #1099), and the status options because their
 * values come from a fixed list, so a wrong one never gets this far.
 */
const SHEET_SELECTOR_OPTIONS = [
    { option: 'blur-sheet-number', key: 'blurSheetNumber', kind: 'number' },
    { option: 'blur-sheet-title', key: 'blurSheetTitle', kind: 'title' },
    { option: 'exclude-sheet-number', key: 'excludeSheetNumber', kind: 'number' },
    { option: 'exclude-sheet-title', key: 'excludeSheetTitle', kind: 'title' },
];

/**
 * Lists the given sheet numbers and titles that match no sheet in one app.
 *
 * A value matches when a sheet has that number or title, whatever happens to that sheet. The
 * decisions cannot answer this: they stop at the first rule that fits, and an excluded sheet is
 * never asked about blurring, so a correct title could look like a mistake.
 *
 * The sheets need not be sorted. They are numbered from 1 without gaps, so a number matches when
 * the app has that many sheets, whichever sheet it turns out to be.
 *
 * @param {object[]} sheets - All sheets of the app, from `getSheetList`.
 * @param {object} options - The command's options bag.
 *
 * @returns {Array<{option: string, value: string}>} One entry per value that matches nothing, with
 *     the option's long name without dashes, as in the JSON report's `selection.selector`.
 */
export const findUnmatchedSheetSelectors = (sheets, options) => {
    // Compared exactly as `determineSheetBlurStatus` and `determineSheetExcludeStatus` compare.
    const known = {
        number: new Set(sheets.map((_sheet, index) => String(index + 1))),
        title: new Set(sheets.map((sheet) => sheet?.qMeta?.title)),
    };

    return SHEET_SELECTOR_OPTIONS.flatMap(({ option, key, kind }) =>
        [...new Set(toOptionValueList(options[key]))]
            .filter((value) => !known[kind].has(value))
            .map((value) => ({ option, value }))
    );
};

/**
 * Lists the values that matched no sheet in any app of the run.
 *
 * Only apps whose sheets were listed count. An app that could not be opened, or that a stopped run
 * never reached, may well have the sheet, so the number of apps looked at comes back too.
 *
 * @param {object[]} apps - The run report's app entries.
 *
 * @returns {{appsChecked: number, selectors: Array<{option: string, value: string}>|null}} The
 *     values, or null when no app's sheets were checked and there is nothing to say.
 */
export const unmatchedInEveryApp = (apps) => {
    const lists = apps.map((app) => app.unmatchedSheetSelectors).filter(Array.isArray);

    if (lists.length === 0) {
        return { appsChecked: 0, selectors: null };
    }

    const [first, ...others] = lists;
    const isIn = (list, { option, value }) =>
        list.some((other) => other.option === option && other.value === value);

    return {
        appsChecked: lists.length,
        selectors: first.filter((selector) => others.every((list) => isIn(list, selector))),
    };
};
