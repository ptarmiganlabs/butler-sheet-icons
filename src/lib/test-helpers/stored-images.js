/**
 * Reads the images that are stored for an app's sheets, for the live suites.
 *
 * Which image a sheet shows is only half of what a run leaves behind. The suites compare the stored
 * images with the ones the run left on disk: see `applied-thumbnails.js`.
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

import https from 'node:https';

import axios from 'axios';

import { QrsClient } from '../qseow/qrs-client.js';
import { qrsFilterValue, qrsPathWithFilter } from '../qseow/qrs-filter.js';
import { qrsGetList } from '../qseow/qrs-response.js';
import { buildQseowAppUrls } from '../qseow/qseow-app-session.js';
import { createQpsSession, deleteQpsSession } from '../qseow/qseow-qps-session.js';
import { setupQseowQrsConnection } from '../qseow/qseow-qrs.js';
import { resolveQpsSessionCookieName } from '../qseow/qseow-session-login.js';

/**
 * The sheets of an app that a run blurred because of their number, with that number.
 *
 * A sheet without an icon is left out: the run did not capture it, so it has no image to look at.
 *
 * @param {Array<object>} state - The app's sheets, from `readSheetIconState`. In rank order, which
 *     is what BSI numbers sheets by.
 * @param {string|string[]} blurSheetNumber - The run's `--blur-sheet-number`. Asked the same way as
 *     the run asks it.
 *
 * @returns {Array<{id: string, title: string, iconUrl: string, number: number}>} The sheets.
 */
export const sheetsBlurredByNumber = (state, blurSheetNumber) =>
    state
        .map((sheet, index) => ({ ...sheet, number: index + 1 }))
        .filter((sheet) => sheet.iconUrl && blurSheetNumber.includes(sheet.number.toString()));

/**
 * When each of an app's images in a content library was uploaded.
 *
 * These dates are the only sign of an upload that can be relied on. An image keeps its name from run
 * to run, so a sheet is given the address it had, and Qlik Sense then leaves the dates of the sheet
 * and the app as they were.
 *
 * @param {object} options - The run's options: the server, the certificate and the API user.
 * @param {string} appId - The app whose images to list.
 *
 * @returns {Promise<Map<string, string>>} The date of every image, by the image's name.
 */
export const readLibraryImageDates = async (options, appId) => {
    const start = `/content/${options.contentlibrary}/thumbnail-${appId}-`;
    const files = await qrsGetList(
        new QrsClient(setupQseowQrsConnection(options)),
        qrsPathWithFilter(
            'staticcontentreference/full',
            `logicalPath so '${qrsFilterValue(start)}'`
        )
    );

    return new Map(
        files.map(({ logicalPath, modifiedDate }) => [logicalPath.split('/').pop(), modifiedDate])
    );
};

/**
 * Downloads images from a content library of a client-managed Qlik Sense server.
 *
 * QRS lists the files of a library but does not hand them out: only the proxy does, to somebody who
 * is signed in. So this makes a session for the API user and ends that one session afterwards. It
 * does not use the logon user, who has few sign-ins to spend (issue #1312).
 *
 * @param {object} options - The run's options: the server, the certificate, the API user and the
 *     virtual proxy.
 * @param {string[]} names - Names of the images in `options.contentlibrary`.
 *
 * @returns {Promise<Buffer[]>} The images, in the order of `names`.
 *
 * @throws {Error} When there is no session to be had, or an image is not there.
 */
export const readLibraryImages = async (options, names) => {
    const target = {
        host: options.host,
        qpsport: options.qpsport,
        prefix: options.prefix,
        certfile: options.certfile,
        certkeyfile: options.certkeyfile,
        // Off unless the run asks for it, as in the program.
        rejectUnauthorized:
            options.rejectUnauthorized === true || options.rejectUnauthorized === 'true',
    };
    const cookieName = await resolveQpsSessionCookieName(options);
    const { status, sessionId } = await createQpsSession({
        ...target,
        userDirectory: options.apiuserdir,
        userId: options.apiuserid,
    });
    if (status < 200 || status > 299) {
        throw new Error(`The proxy API answered ${status} to a session for the API user`);
    }

    try {
        const base = buildQseowAppUrls(options, '').hubUrl.replace(/\/hub$/, '');
        const httpsAgent = new https.Agent({ rejectUnauthorized: target.rejectUnauthorized });
        const images = [];

        for (const name of names) {
            const { data } = await axios({
                url: `${base}/content/${encodeURIComponent(options.contentlibrary)}/${name}`,
                headers: { Cookie: `${cookieName}=${sessionId}` },
                httpsAgent,
                responseType: 'arraybuffer',
                // A proxy that does not know the session sends the browser to a login page.
                maxRedirects: 0,
            });
            images.push(data);
        }

        return images;
    } finally {
        await deleteQpsSession({ ...target, sessionId });
    }
};

/**
 * Downloads an image from an app's media library in Qlik Sense Cloud.
 *
 * @param {object} options - The run's options: the tenant and the API key.
 * @param {string} iconUrl - Address of the image, as a sheet has it: a path on the tenant.
 *
 * @returns {Promise<Buffer>} The image.
 *
 * @throws {Error} When the image is not there.
 */
export const readCloudImage = async (options, iconUrl) => {
    const response = await fetch(new URL(iconUrl, `https://${options.tenanturl}`), {
        headers: { Authorization: `Bearer ${options.apikey}` },
    });
    if (!response.ok) {
        throw new Error(`Qlik Sense Cloud answered ${response.status} to a request for ${iconUrl}`);
    }

    return Buffer.from(await response.arrayBuffer());
};
