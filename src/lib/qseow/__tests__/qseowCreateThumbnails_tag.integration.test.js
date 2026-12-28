import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { test, expect } from '@jest/globals';
import 'dotenv/config';
import winston from 'winston';

import { listAppsByTag } from '../qseow-app-lookup.js';
import { qseowCreateThumbnails } from '../qseow-create-thumbnails.js';
import {
    findThumbnailProblems,
    readQseowThumbnails,
} from '../../test-helpers/applied-thumbnails.js';
import { findTagProblems } from '../../test-helpers/tagged-apps.js';
import { collectAppIds } from '../../commands/helpers.js';
import { assertEnv, getTestTimeout } from '../../util/env-check.js';
import { resultExitCode } from '../../util/run-outcome.js';
import { logger } from '../../../globals.js';

/**
 * Picking apps by tag, `--qliksensetag`, against a live QSEoW server (issue #983).
 *
 * The other live suites name the one app they use, so they never run over several apps.
 *
 * This suite reads neither `BSI_APP_ID` nor `BSI_QLIK_SENSE_TAG`. The create suite takes in the apps of
 * that tag as well, and would then sign in once or twice more for each of them. Qlik Sense allows a
 * user five sign-ins in six minutes, and signing out frees none (issue #1312). The other suites use up
 * the five of their user, so this one has a user of its own. It signs in once per tagged app.
 *
 * That user needs no password: the sessions are made with the client certificate. No other live suite
 * signs in that way.
 */

const defaultTestTimeout = getTestTimeout(process.env);

const expectedAppIds = collectAppIds(process.env.BSI_TAG_TEST_APP_IDS ?? '');

const options = {
    loglevel: process.env.BSI_LOG_LEVEL || 'verbose',
    engineport: process.env.BSI_ENGINE_PORT || '4747',
    qrsport: process.env.BSI_QRS_PORT || '4242',
    schemaversion: process.env.BSI_SCHEMA_VERSION || '12.612.0',
    certfile: process.env.BSI_CERT_FILE || '../../cert/client.pem',
    certkeyfile: process.env.BSI_CERT_KEY_FILE || '../../cert/client_key.pem',
    prefix: process.env.BSI_PREFIX || '',
    secure: process.env.BSI_SECURE || 'true',
    headless: process.env.BSI_HEADLESS || 'true',
    pagewait: process.env.BSI_PAGE_WAIT || '3',
    imagedir: process.env.BSI_IMAGE_DIR || 'img',
    contentlibrary: process.env.BSI_CONTENT_LIBRARY,
    host: process.env.BSI_HOST,
    appid: [],
    qliksensetag: process.env.BSI_TAG_TEST_TAG,
    apiuserdir: process.env.BSI_API_USER_DIR || 'Internal',
    apiuserid: process.env.BSI_API_USER_ID || 'sa_api',
    loginMethod: 'session',
    logonuserdir: process.env.BSI_TAG_TEST_LOGON_USER_DIR,
    logonuserid: process.env.BSI_TAG_TEST_LOGON_USER_ID,
    includesheetpart: process.env.BSI_INCLUDE_SHEET_PART || '1',
    senseVersion: process.env.BSI_SENSE_VERSION,
    browser: process.env.BSI_BROWSER || 'chrome',
    // Commander's default, which these options bypass. See the create suite.
    browserVersion: process.env.BSI_BROWSER_VERSION || 'recommended',
    // No sheet is blurred. The create and round trip suites each want to find a readable image of the
    // sheet that they blur, and one of the tagged apps may be theirs.
    blurSheetStatus: [],
    blurSheetTag: '',
    blurSheetNumber: [],
    blurFactor: '10',
    // Off. Left out, it would count as on, and cost a second sign-in per app.
    captureOverviewAfter: 'false',
};

const environment = {
    mandatory: [
        'BSI_HOST',
        'BSI_CONTENT_LIBRARY',
        'BSI_CERT_FILE',
        'BSI_CERT_KEY_FILE',
        'BSI_SENSE_VERSION',
        'BSI_TAG_TEST_TAG',
        'BSI_TAG_TEST_APP_IDS',
        'BSI_TAG_TEST_LOGON_USER_DIR',
        'BSI_TAG_TEST_LOGON_USER_ID',
    ],
    informational: [
        'BSI_LOG_LEVEL',
        'BSI_ENGINE_PORT',
        'BSI_QRS_PORT',
        'BSI_SCHEMA_VERSION',
        'BSI_PREFIX',
        'BSI_SECURE',
        'BSI_HEADLESS',
        'BSI_PAGE_WAIT',
        'BSI_IMAGE_DIR',
        'BSI_API_USER_DIR',
        'BSI_API_USER_ID',
        'BSI_INCLUDE_SHEET_PART',
        'BSI_BROWSER',
        'BSI_BROWSER_VERSION',
    ],
};

/**
 * Compares the apps that a run would select by the tag with those that should carry it.
 *
 * @returns {Promise<string[]>} One sentence per problem. Empty when there is none.
 */
const tagProblems = async () =>
    findTagProblems(options.qliksensetag, expectedAppIds, await listAppsByTag(options));

test(
    'qseow create sheet thumbnails, a tag alone selects every app that carries it (should succeed)',
    async () => {
        assertEnv(process.env, environment);

        expect(await tagProblems()).toEqual([]);

        const data = await qseowCreateThumbnails({ ...options, dryRun: true });

        expect(data).toMatchObject({
            selected: expectedAppIds.length,
            attempted: expectedAppIds.length,
            succeeded: expectedAppIds.length,
            failed: 0,
        });
        expect(resultExitCode(data)).toBe(0);
    },
    defaultTestTimeout
);

/**
 * One real run for everything that only a real run can show, because each app in it costs a sign-in:
 *
 * - Every app that carries the tag gets its thumbnails.
 * - `--appid` and `--qliksensetag` add up. The first app of the run comes only from `--appid`, and one
 *   of the tagged apps only from the tag.
 * - An app named both ways is processed once. Twice would make one app more selected.
 * - One app that fails does not stop the others. It does not exist, so it fails before a browser is
 *   started, and costs no sign-in.
 */
test(
    'qseow create sheet thumbnails, every tagged app gets them although another app fails',
    async () => {
        assertEnv(process.env, environment);

        // Asked again, because the test above does not stop this one when it fails. Past this line,
        // the thumbnails of every app that carries the tag are replaced.
        expect(await tagProblems()).toEqual([]);

        const before = new Map();
        for (const appId of expectedAppIds) {
            before.set(appId, await readQseowThumbnails(options, appId));
        }

        const missingAppId = randomUUID();
        const capturedErrors = [];
        const capture = new winston.transports.Stream({
            level: 'error',
            stream: new Writable({
                write(chunk, _encoding, callback) {
                    capturedErrors.push(String(chunk));
                    callback();
                },
            }),
        });
        logger.add(capture);

        let data;
        try {
            data = await qseowCreateThumbnails({
                ...options,
                // First, so that there is something left to stop.
                appid: [missingAppId, expectedAppIds[0]],
            });
        } finally {
            logger.remove(capture);
        }

        // The tagged apps, each once, and the app that does not exist.
        const selected = expectedAppIds.length + 1;

        // Together, so that a failure shows the counts and the reason side by side. The one app that
        // failed is the one that does not exist: only the count at the end of the run does not name it.
        const otherErrors = capturedErrors.filter((line) => !line.includes(missingAppId));
        expect({ ...data, otherErrors }).toMatchObject({
            selected,
            attempted: selected,
            succeeded: expectedAppIds.length,
            partial: 0,
            failed: 1,
            otherErrors: [expect.stringContaining(`Failed to process 1 of ${selected} app(s)`)],
        });

        // 2, not 0, is the right exit code: some apps were processed, and one was not. A run in which
        // every app succeeds ends with 0 in the test above, without writing, and in the create suite.
        expect(resultExitCode(data)).toBe(2);

        const problems = [];
        for (const [appId, thumbnailsBefore] of before) {
            const thumbnails = await readQseowThumbnails(options, appId);
            for (const problem of await findThumbnailProblems(thumbnailsBefore, thumbnails)) {
                problems.push(`App ${appId}: ${problem}`);
            }
        }
        expect(problems).toEqual([]);
    },
    defaultTestTimeout
);
