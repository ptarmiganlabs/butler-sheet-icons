import axios from 'axios';
import FormData from 'form-data';
import { Readable } from 'stream';
import { logger, sleep } from '../../globals.js';
import { redactValue } from '../util/redact-secrets.js';

/** How many times a request is sent again after Qlik Cloud has said there were too many. */
const MAX_RATE_LIMIT_RETRIES = 5;

/** How long to wait before that, in seconds, should Qlik Cloud not say. */
const DEFAULT_RATE_LIMIT_WAIT = 10;

axios.interceptors.response.use(
    async (response) => {
        if (response.headers.location) {
            const redirectConfig = {
                method: 'get',
                responseType: 'arraybuffer',
                url: `${response.config.baseURL}${response.headers.location}`,
                headers: {
                    Authorization: response.config.headers.Authorization,
                },
            };

            const redirectData = await axios(redirectConfig);
            return redirectData;
        }

        return response;
    },
    (e) =>
        // `e.response` is absent whenever the request never reached the server - offline, DNS
        // failure, connection refused, TLS rejection. Reading `.status` off it unguarded turned
        // every such failure into `TypeError: Cannot read properties of undefined (reading
        // 'status')` raised from inside axios, which is the error reported in issue #785.
        //
        // This interceptor is registered on the shared axios instance, so it applied to every
        // HTTP request in the process - including the Chrome version lookup in
        // browser-list-available.js, which is where the report came from rather than from any
        // Qlik Cloud call.
        //
        // `code` and the response *status* are carried through so callers can still classify the
        // failure - getErrorCategory reads `err.code` and `err.response?.status`, and without
        // either it cannot tell "offline" from "the server said no".
        //
        // Only the status, never the response object itself: that carries `config`, and
        // `config.headers.Authorization` is the Qlik Cloud API token. Several callers log errors
        // with `JSON.stringify(err)`, so attaching the whole response would put the token on the
        // path to the log. The winston sanitiser would most likely catch it, but there is no
        // reason to depend on that.
        Promise.reject({
            status: e?.response?.status,
            statusText: e?.response?.statusText,
            message: e?.message ?? String(e),
            code: e?.code,
            response: e?.response ? { status: e.response.status } : undefined,
            // How many seconds to wait before trying again. Qlik Cloud sends it with a 429.
            retryAfter: e?.response?.headers?.['retry-after'],
        })
);

/**
 * Takes a Buffer and returns a Readable Stream
 *
 * The log shows a request as JSON. There the stream is only the size of the file: without `toJSON`
 * it would be the file itself, with every byte written as a number.
 *
 * @param {Buffer} buffer The buffer to stream
 *
 * @returns {Readable} A Readable Stream
 */
function bufferToStream(buffer) {
    const stream = new Readable();
    stream.push(buffer);
    stream.push(null);
    stream.toJSON = () => `[${buffer.length} bytes]`;

    return stream;
}

/**
 * Makes a request to the Qlik Cloud Repository API.
 *
 * @param {object} config - Axios config object.
 * @param {Array} [data] - Accumulated data from previous paginated requests. Defaults to `[]`.
 *
 * @returns {Promise<object|Array>} The response data.
 */
async function makeRequest(config, data = []) {
    let returnData = [...data];

    try {
        logger.debug(`CLOUD Sending request 1 using config: ${JSON.stringify(config)}`);
        const response = await axios(config);
        if (response.status) logger.debug(`CLOUD Got response 1 (status): ${response.status}`);
        if (response.statusText)
            logger.debug(`CLOUD Got response 1 (statusText): ${response.statusText}`);
        if (response.data)
            logger.debug(`CLOUD Got response 1 (data): ${JSON.stringify(response.data, null, 2)}`);
        if (response.headers) {
            // A cookie can hold a session, which is as good as a password for as long as it lasts.
            // `redactValue` hides cookies by the name of their header. It would hide all of the
            // headers if it got them as axios keeps them, in an object of a class: hence the copy.
            const headers = redactValue({ ...response.headers });
            logger.debug(`CLOUD Got response 1 (headers): ${JSON.stringify(headers, null, 2)}`);
        }

        // `response.data` is optional - the debug logging above already treats it as such - so
        // reading `.data` off it unguarded would throw on a response with no body.
        const body = response.data;

        // `Array.isArray`, not a truthiness check: a truthy `body.data` that is not iterable -
        // `{ data: { message: 'unavailable' } }`, which is how some gateways answer 200 - made
        // this spread throw `TypeError: body.data is not iterable` from inside the request
        // helper, before any caller could describe what went wrong. Such a body is not a page of
        // results, so it takes the same route as any other unrecognised response and is reported
        // by saas-response.js instead (issue #935).
        if (Array.isArray(body?.data)) {
            returnData = [...returnData, ...body.data];
        } else {
            returnData = { data: body, status: response.status };
        }

        // Qlik Cloud has been seen to use both `links.next` and `links.Next`, which is why the
        // guard here accepts either. Reading `next.href` unconditionally afterwards meant a
        // response carrying only the capital form threw
        // `TypeError: Cannot read properties of undefined (reading 'href')` - the guard admitted
        // a shape the next line could not handle.
        const nextPageUrl = body?.links?.next?.href || body?.links?.Next?.Href;

        if (nextPageUrl) {
            config.url = nextPageUrl;
            return makeRequest(config, returnData);
        }
    } catch (err) {
        return Promise.reject(err);
    }

    // Original code:
    // await axios(config).then(async (d) => {
    //     if (d.data.data) returnData = [...returnData, ...d.data.data];
    //     if (!d.data.data) returnData = { data: d.data, status: d.status };

    //     if (d.data.links && (d.data.links.next || d.data.links.Next)) {
    //         config.url = d.data.links.next.href ? d.data.links.next.href : d.data.links.Next.Href;
    //         return makeRequest(config, returnData);
    //     }
    // });

    return returnData;
}

/**
 * Makes a request to the Qlik Cloud Repository API, once.
 *
 * @param {object} mainConfig - Configuration object for Qlik Cloud.
 * @param {string} path - Path to make the request to.
 * @param {string} type - HTTP method to use.
 * @param {object|Buffer} data - Data to send with the request.
 * @param {string} [contentType] - Content-Type of the request. Defaults to `application/json`.
 * @param {Buffer} [file] - File to send with the request.
 * @param {string} [fileName] - Name of the file.
 *
 * @returns {Promise<object|Array>} The response data.
 */
const sendRequest = async (
    mainConfig,
    path,
    type,
    data,
    contentType = 'application/json',
    file,
    fileName
) => {
    const config = {
        method: type,
        baseURL: mainConfig.baseURL,
        url: path ? `/api/v${mainConfig.version}/${path}` : `/api/v${mainConfig.version}`,
        headers: {
            Authorization: `Bearer ${mainConfig.token}`,
            'Content-Type': contentType,
        },
        data,
    };

    if (contentType === 'multipart/form-data') {
        // `.includes` rather than the previous `.indexOf(...)` used as a boolean: indexOf returns
        // -1 when the substring is absent, which is truthy, and 0 when it is at the very start,
        // which is falsy. The test was therefore inverted for both edge cases - it ran for paths
        // with no "extensions" in them, and skipped paths beginning with "extensions".
        if (path.toLowerCase().includes('extensions')) {
            const formData = new FormData();
            formData.append('file', bufferToStream(file), {
                contentType: 'application/x-zip-compressed',
                filename: fileName || 'extension.zip',
            });

            config.headers = { ...config.headers, ...formData.getHeaders() };
            config.data = formData;
        }
    }

    if (contentType === 'application/octet-stream') {
        config.data = bufferToStream(data);
    }

    logger.debug(`CLOUD About to make request to Qlik Cloud: ${JSON.stringify(config)}`);
    const response = await makeRequest(config);
    logger.debug(`CLOUD Got response from Qlik Cloud 2: ${JSON.stringify(response)}`);

    if (response.data) return response.data;
    if (type === 'post') return response.status;
    return response;
};

/**
 * Makes a request to the Qlik Cloud Repository API, and makes it again when Qlik Cloud turned it
 * away for being one too many.
 *
 * Qlik Cloud takes 100 uploads and deletes a minute from one user, and answers the rest with a 429
 * that says how long to wait. BSI gets there: a sheet takes two of them, an old image to delete and
 * a new one to upload, at some 0.2 seconds each. That is an app with 50 sheets. In the first run
 * after an upgrade from a version before 6.1.0 it is about 30: those left two images for each sheet.
 *
 * An interrupt ends the wait at once: `sleep` rejects, and so does the request.
 *
 * @param {...unknown} args - As for {@link sendRequest}.
 *
 * @returns {Promise<object|Array>} The response data.
 */
const request = async (...args) => {
    for (let retries = 0; ; retries += 1) {
        try {
            return await sendRequest(...args);
        } catch (err) {
            if (err?.status !== 429 || retries === MAX_RATE_LIMIT_RETRIES) {
                throw err;
            }

            const seconds = Number(err.retryAfter) || DEFAULT_RATE_LIMIT_WAIT;
            logger.info(
                `Qlik Sense Cloud limits how many requests it takes per minute. Waiting ${seconds} seconds before going on.`
            );
            await sleep(seconds * 1000);
        }
    }
};

export default request;
