import { test, expect } from '@jest/globals';
import 'dotenv/config';

import { openQseowAppOverviewPage } from '../qseow-app-session.js';
import { buildQseowLogoutOptions, qseowLogoutQuietly } from '../qseow-logout.js';
import { getQseowHubSelectors } from '../qseow-selectors.js';
import { QSEOW_SHEET_PARTS } from '../sheet-parts.js';
import { captureSheetImage } from '../sheet-screenshot.js';
import {
    captureSheetParts,
    findSheetPartProblems,
} from '../../test-helpers/captured-sheet-parts.js';
import {
    findSelectionProblems,
    planQseowSheets,
    readQseowSheetFacts,
} from '../../test-helpers/planned-sheets.js';
import { closeBrowserQuietly, launchBrowserForApp } from '../../browser/browser-launch.js';
import { collectAppIds } from '../../commands/helpers.js';
import { assertEnv, getTestTimeout } from '../../util/env-check.js';
import { QseowError } from '../../util/errors.js';
import { createAppImageDir } from '../../util/image-dir.js';
import { logger } from '../../../globals.js';

/**
 * The options that say which sheets a run captures, blurs and leaves alone, and which part of a sheet
 * it captures, against a live QSEoW server (issue #909).
 *
 * Both depend on Qlik Sense: the first on what it says about a sheet, the second on how it builds its
 * page. The unit tests make both up. Neither test here changes anything in the app: what a run does
 * with a sheet it has decided to blur or leave out is what the create suite looks at.
 */

const defaultTestTimeout = getTestTimeout(process.env);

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
    host: process.env.BSI_HOST,
    appid: collectAppIds(process.env.BSI_APP_ID || 'a3e0f5d2-000a-464f-998d-33d333b175d7'),
    apiuserdir: process.env.BSI_API_USER_DIR || 'Internal',
    apiuserid: process.env.BSI_API_USER_ID || 'sa_api',
    logonuserdir: process.env.BSI_LOGON_USER_DIR,
    logonuserid: process.env.BSI_LOGON_USER_ID,
    logonpwd: process.env.BSI_LOGON_PWD,
    senseVersion: process.env.BSI_SENSE_VERSION,
    browser: process.env.BSI_BROWSER || 'chrome',
    // Commander's default, which these options bypass. See the create suite.
    browserVersion: process.env.BSI_BROWSER_VERSION || 'recommended',
};

const environment = {
    mandatory: [
        'BSI_HOST',
        'BSI_LOGON_USER_DIR',
        'BSI_LOGON_USER_ID',
        'BSI_LOGON_PWD',
        'BSI_CERT_FILE',
        'BSI_CERT_KEY_FILE',
        'BSI_SENSE_VERSION',
    ],
    secret: ['BSI_LOGON_PWD'],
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
        'BSI_APP_ID',
        'BSI_BROWSER',
        'BSI_BROWSER_VERSION',
    ],
};

test(
    'qseow create sheet thumbnails, options that leave sheets out or blur them (should succeed)',
    async () => {
        assertEnv(process.env, environment);

        for (const appId of options.appid) {
            const sheets = await readQseowSheetFacts(options, appId);
            const problems = await findSelectionProblems(sheets, (selection) =>
                planQseowSheets({ ...options, ...selection }, appId)
            );

            expect(problems).toEqual([]);
        }
    },
    defaultTestTimeout
);

/**
 * Signs in once. Qlik Sense allows a user five sign-ins in six minutes, and signing out frees none, so
 * the live suites have to share them (issue #1312).
 */
test(
    'qseow create sheet thumbnails, every sheet part (should succeed)',
    async () => {
        assertEnv(process.env, environment);

        const [appId] = options.appid;
        const pageTimeout = 90000;
        const sheets = await readQseowSheetFacts(options, appId);
        const index = sheets.findIndex(({ shouldHaveIcon }) => shouldHaveIcon);
        const { id, title } = sheets[index];

        // A folder for each part, so that the pictures are there to look at after a failed run.
        const imageDirFor = (part) => {
            const imagedir = `${options.imagedir}/sheet-part-${part}`;
            createAppImageDir({
                imagedir,
                platform: 'qseow',
                appId,
                logPrefix: 'QSEOW SHEET PARTS',
                ErrorClass: QseowError,
            });
            return imagedir;
        };

        const browser = await launchBrowserForApp(options, {
            appId,
            logPrefix: 'QSEOW',
            appLabel: 'QSEoW app',
            ErrorClass: QseowError,
        });
        let session;
        let captures;

        try {
            session = await openQseowAppOverviewPage(browser, options, appId, {
                imgDir: imageDirFor(QSEOW_SHEET_PARTS[0]),
                pageTimeout,
                loginPagePrefix: 'loginpage',
            });

            captures = await captureSheetParts(
                browser,
                QSEOW_SHEET_PARTS,
                pageTimeout,
                async (page, part) => {
                    const { fileName } = await captureSheetImage(
                        page,
                        session.appUrl,
                        imageDirFor(part),
                        appId,
                        { qInfo: { qId: id }, qMeta: { title } },
                        index + 1,
                        { ...options, includesheetpart: part },
                        logger,
                        pageTimeout
                    );
                    return fileName;
                }
            );
        } finally {
            const { userMenuButton, legacyLogoutButton } = getQseowHubSelectors(
                options.senseVersion
            );
            await qseowLogoutQuietly(
                session?.page,
                buildQseowLogoutOptions(options, { hubUrl: session?.hubUrl, pageTimeout }),
                userMenuButton,
                legacyLogoutButton
            );
            await closeBrowserQuietly(browser, 'QSEOW');
        }

        expect(findSheetPartProblems(captures)).toEqual([]);
    },
    defaultTestTimeout
);
