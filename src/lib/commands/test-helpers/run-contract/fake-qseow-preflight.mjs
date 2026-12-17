// Run-contract fake (issue #1286): see register.mjs. The real tag checks, against a repository
// holding every tag but those `BSI_FAKE_MISSING_TAGS` lists (names without a quote).
import * as real from '../../../qseow/qseow-preflight.js?bsi-real';

export * from '../../../qseow/qseow-preflight.js?bsi-real';

const qrsInteractInstance = {
    Get: async (url) => {
        const missing = (process.env.BSI_FAKE_MISSING_TAGS ?? '').split(',');
        const tag = /\(name eq '(.*)'\)$/.exec(decodeURIComponent(url))?.[1];

        return {
            statusCode: 200,
            body: url === 'tag' ? [] : { value: missing.includes(tag) ? 0 : 1 },
        };
    },
};

export const runQseowAppTagPreflight = (options, live) =>
    real.runQseowAppTagPreflight(options, live, { qrsInteractInstance });

export const runQseowSheetTagPreflight = (options, live) =>
    real.runQseowSheetTagPreflight(options, live, { qrsInteractInstance });
