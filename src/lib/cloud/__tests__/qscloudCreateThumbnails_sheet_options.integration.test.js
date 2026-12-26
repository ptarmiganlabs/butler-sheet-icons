import { test, expect } from '@jest/globals';
import 'dotenv/config';

import { openCloudAppOverviewPage } from '../cloud-app-session.js';
import { resolveCloudAppSelection } from '../cloud-app-selection.js';
import QlikSaas from '../cloud-repo.js';
import { CLOUD_SHEET_PARTS } from '../sheet-parts.js';
import { takeSheetScreenshot } from '../sheet-screenshot.js';
import {
    captureSheetParts,
    findSheetPartProblems,
} from '../../test-helpers/captured-sheet-parts.js';
import {
    findSelectionProblems,
    planCloudSheets,
    readCloudSheetFacts,
} from '../../test-helpers/planned-sheets.js';
import { closeBrowserQuietly, launchBrowserForApp } from '../../browser/browser-launch.js';
import { collectAppIds } from '../../commands/helpers.js';
import { assertEnv, getCloudTenantHost, getTestTimeout } from '../../util/env-check.js';
import { CloudError } from '../../util/errors.js';
import { createAppImageDir } from '../../util/image-dir.js';
import { logger } from '../../../globals.js';

/**
 * The options that say which sheets a run captures, blurs and leaves alone, and which part of a sheet
 * it captures, against a live Qlik Sense Cloud tenant (issue #909).
 *
 * Both depend on Qlik Sense: the first on what it says about a sheet, the second on how it builds its
 * page. The unit tests make both up. Neither test here changes anything in the app: what a run does
 * with a sheet it has decided to blur or leave out is what the create suite looks at.
 */

const defaultTestTimeout = getTestTimeout(process.env);

const options = {
    loglevel: process.env.BSI_LOG_LEVEL || 'verbose',
    tenanturl: getCloudTenantHost(process.env),
    apikey: process.env.BSI_CLOUD_API_KEY,
    logonuserid: process.env.BSI_CLOUD_LOGON_USERID,
    logonpwd: process.env.BSI_CLOUD_LOGON_PWD,
    collectionid: process.env.BSI_CLOUD_COLLECTION_ID,
    headless: process.env.BSI_HEADLESS || 'true',
    pagewait: process.env.BSI_PAGE_WAIT || '10',
    imagedir: process.env.BSI_IMAGE_DIR || 'img',
    schemaversion: process.env.BSI_CLOUD_SCHEMA_VERSION || '12.612.0',
    // Empty when the apps are named by a collection. See the create suite.
    appid: collectAppIds(process.env.BSI_CLOUD_APP_ID ?? ''),
    browser: process.env.BSI_BROWSER || 'chrome',
    // Commander's default, which these options bypass. See the create suite.
    browserVersion: process.env.BSI_BROWSER_VERSION || 'recommended',
    // A blurred copy of every picture is made whether or not a sheet is to be blurred.
    blurFactor: process.env.BSI_BLUR_FACTOR || '10',
};

const environment = {
    mandatory: [
        'BSI_CLOUD_TENANT_URL',
        'BSI_CLOUD_API_KEY',
        'BSI_CLOUD_LOGON_USERID',
        'BSI_CLOUD_LOGON_PWD',
    ],
    xor: [['BSI_CLOUD_APP_ID', 'BSI_CLOUD_COLLECTION_ID']],
    secret: ['BSI_CLOUD_API_KEY', 'BSI_CLOUD_LOGON_PWD'],
    informational: [
        'BSI_LOG_LEVEL',
        'BSI_HEADLESS',
        'BSI_PAGE_WAIT',
        'BSI_IMAGE_DIR',
        'BSI_CLOUD_SCHEMA_VERSION',
        'BSI_BROWSER',
        'BSI_BROWSER_VERSION',
        'BSI_BLUR_FACTOR',
    ],
};

/**
 * Finds out which apps the suite is to use.
 *
 * @returns {Promise<string[]>} Their ids.
 */
const readAppIds = async () => {
    const saasInstance = new QlikSaas({ url: options.tenanturl, token: options.apikey });
    const { appIds } = await resolveCloudAppSelection(saasInstance, options);
    expect(appIds.length).toBeGreaterThan(0);

    return appIds;
};

test(
    'qs cloud create sheet thumbnails, options that leave sheets out or blur them (should succeed)',
    async () => {
        assertEnv(process.env, environment);

        for (const appId of await readAppIds()) {
            const sheets = await readCloudSheetFacts(options, appId);
            const problems = await findSelectionProblems(sheets, (selection) =>
                planCloudSheets({ ...options, ...selection }, appId)
            );

            expect(problems).toEqual([]);
        }
    },
    defaultTestTimeout
);

test(
    'qs cloud create sheet thumbnails, every sheet part (should succeed)',
    async () => {
        assertEnv(process.env, environment);

        const [appId] = await readAppIds();
        const pageTimeout = 90000;
        const sheets = await readCloudSheetFacts(options, appId);
        const index = sheets.findIndex(({ shouldHaveIcon }) => shouldHaveIcon);
        const { id, title } = sheets[index];

        // A folder for each part, so that the pictures are there to look at after a failed run.
        const imageDirFor = (part) => {
            const imagedir = `${options.imagedir}/sheet-part-${part}`;
            createAppImageDir({
                imagedir,
                platform: 'cloud',
                appId,
                logPrefix: 'CLOUD SHEET PARTS',
                ErrorClass: CloudError,
            });
            return imagedir;
        };

        const browser = await launchBrowserForApp(options, {
            appId,
            logPrefix: 'CLOUD APP',
            appLabel: 'Qlik Sense Cloud app',
            ErrorClass: CloudError,
        });
        let captures;

        try {
            const { appUrl } = await openCloudAppOverviewPage(browser, options, appId, {
                imgDir: imageDirFor(CLOUD_SHEET_PARTS[0]),
                pageTimeout,
                loginPagePrefix: 'loginpage',
            });

            captures = await captureSheetParts(
                browser,
                CLOUD_SHEET_PARTS,
                pageTimeout,
                async (page, part) => {
                    const imgDir = imageDirFor(part);
                    const { fileNameShort } = await takeSheetScreenshot(
                        page,
                        appUrl,
                        imgDir,
                        appId,
                        { qInfo: { qId: id }, qMeta: { title } },
                        index + 1,
                        { ...options, includesheetpart: part },
                        logger
                    );
                    return `${imgDir}/cloud/${appId}/${fileNameShort}`;
                }
            );
        } finally {
            await closeBrowserQuietly(browser, 'CLOUD APP');
        }

        expect(findSheetPartProblems(captures)).toEqual([]);
    },
    defaultTestTimeout
);
