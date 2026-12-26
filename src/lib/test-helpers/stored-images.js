/**
 * What the live create suites need to see that a blurred sheet cannot be read in Qlik Sense.
 *
 * Which image a sheet shows is only half of it. Until 6.1.0, BSI also stored the readable image of
 * every blurred sheet, next to the blurred one it showed. Nothing about the sheet gave that away:
 * only a look at what is stored does. So the suites compare the stored images with the ones the run
 * left on disk.
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

import https from 'node:https';

import axios from 'axios';

import { buildQseowAppUrls } from '../qseow/qseow-app-session.js';
import { createQpsSession, deleteQpsSession } from '../qseow/qseow-qps-session.js';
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
 * The names under which a Qlik Sense Cloud app has a readable image of a sheet.
 *
 * `thumbnail-1.png` for sheet 1, or the same with a number added: Qlik Cloud refuses an upload to a
 * name that is taken, so BSI picks another one then.
 *
 * @param {string[]} names - Names of the images in the app's media library.
 * @param {number} sheetNumber - The sheet's number.
 *
 * @returns {string[]} The names of the readable images. Empty when there is none.
 */
export const readableCloudImages = (names, sheetNumber) => {
    const readable = new RegExp(String.raw`^thumbnail-${sheetNumber}(-\d+)?\.png$`);
    return names.filter((name) => readable.test(name));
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
