// Run-contract fake (issue #1088): see register.mjs. The real detection, against a server of the
// repository build in `BSI_FAKE_BUILD_VERSION`.
import * as real from '../../../qseow/qseow-sense-release.js?bsi-real';

export * from '../../../qseow/qseow-sense-release.js?bsi-real';

const qrsClient = {
    Get: async () => ({
        statusCode: 200,
        body: { buildVersion: process.env.BSI_FAKE_BUILD_VERSION ?? '31.62.0.0' },
    }),
};

export const withQseowSenseRelease = (options) =>
    real.withQseowSenseRelease(options, { qrsClient });
