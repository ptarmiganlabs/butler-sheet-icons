// Run-contract fake (issue #1090): see register.mjs. Plan facts unknown, as when QRS will not say.
export * from '../../../qseow/qseow-tagged-sheets.js?bsi-real';

export const readQseowPlanFacts = async () => ({
    publishedAppCount: null,
    excludeTagSheetCount: null,
    blurTagSheetCount: null,
});
