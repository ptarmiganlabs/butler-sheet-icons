import { test, expect } from '@jest/globals';
import 'dotenv/config';

import { senseReleaseOf, withQseowSenseRelease } from '../qseow-sense-release.js';
import { assertEnv, getTestTimeout } from '../../util/env-check.js';

/**
 * The release a real server is taken for is the one it runs (issue #1088).
 *
 * One read from the repository service. It signs nobody in and writes nothing.
 *
 * When this fails after the server was upgraded, `BSI_SENSE_VERSION` names the old release, or the
 * new one has no row in the table in `qseow-sense-release.js` yet.
 */
test(
    'qseow: the release read from the server is the one it runs',
    async () => {
        assertEnv(process.env, {
            mandatory: ['BSI_HOST', 'BSI_CERT_FILE', 'BSI_CERT_KEY_FILE', 'BSI_SENSE_VERSION'],
            informational: ['BSI_QRS_PORT', 'BSI_API_USER_DIR', 'BSI_API_USER_ID'],
        });

        const run = await withQseowSenseRelease({
            host: process.env.BSI_HOST,
            qrsport: process.env.BSI_QRS_PORT || '4242',
            certfile: process.env.BSI_CERT_FILE,
            certkeyfile: process.env.BSI_CERT_KEY_FILE,
            apiuserdir: process.env.BSI_API_USER_DIR || 'Internal',
            apiuserid: process.env.BSI_API_USER_ID || 'sa_api',
            senseVersion: 'auto',
        });

        expect(senseReleaseOf(run)).toEqual({
            label: process.env.BSI_SENSE_VERSION,
            source: 'detected',
            buildVersion: expect.stringMatching(/^\d+\.\d+\./),
        });
    },
    getTestTimeout(process.env)
);
