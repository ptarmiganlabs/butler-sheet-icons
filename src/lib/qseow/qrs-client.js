/**
 * A small client for the Qlik Sense Repository Service (QRS) API.
 *
 * It does what BSI needs and no more: `GET`, `PUT` and `POST`, straight to the repository service's
 * own port, with the client certificate that is exported from the QMC. What such a call has to look
 * like is described in Qlik's documentation:
 * https://help.qlik.com/en-US/sense-developer/May2025/Subsystems/RepositoryServiceAPI/Content/Sense_RepositoryServiceAPI/RepositoryServiceAPI-Connect-API.htm
 *
 * It uses `node:https` and not axios on purpose. Axios follows redirects and picks up a proxy from
 * the environment, and neither belongs between BSI and the repository service.
 *
 * What an answer means is for `qrs-response.js` to say. This module only tells an answer from a
 * refusal, a lost connection, and a page that somebody else sent.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { text as readText } from 'node:stream/consumers';

import { QseowError } from '../util/errors.js';

/** How much of an answer that isn't JSON is quoted. Enough to recognise a login or error page. */
const QUOTED_ANSWER_LENGTH = 100;

/**
 * Says what went wrong with a connection.
 *
 * A name with several addresses, such as `localhost`, gives one error with an empty message when all
 * of them fail. What happened is then only in the errors inside it.
 *
 * The network error is the `cause`, and its `code` stays there. On the outer error, the code `EPIPE`
 * could be taken for BSI's own output pipe being closed: see `fatal-handlers.js`.
 *
 * @param {'request'|'response'} stage - How far the call had come.
 * @param {Error} err - The network error.
 *
 * @returns {Error} An error with a message that can be logged as it is.
 */
const connectionError = (stage, err) => {
    const errors = err.errors?.length ? err.errors : [err];

    return new Error(`QRS ${stage} error:Error: ${errors.map((e) => e.message).join(', ')}`, {
        cause: errors[0],
    });
};

/**
 * Sends one request and reads the whole answer.
 *
 * @param {object} options - Options for `https.request`.
 * @param {string|Buffer} [body] - What to send.
 *
 * @returns {Promise<{statusCode: number, text: string}>} The answer, whatever its status is.
 *
 * @throws {Error} When the connection fails, before or during the answer.
 */
const send = (options, body) =>
    new Promise((resolve, reject) => {
        const request = https.request(options, (response) => {
            // Decodes the answer as a whole. A character of more than one byte can be split between
            // two chunks, and decoding them one by one would spoil it.
            readText(response).then(
                (text) => resolve({ statusCode: response.statusCode, text }),
                (err) => reject(connectionError('response', err))
            );
        });

        request.on('error', (err) => reject(connectionError('request', err)));
        request.end(body);
    });

/**
 * Reads the JSON in an answer.
 *
 * @param {string} text - The answer.
 * @param {string} path - What was asked for, for the error message.
 *
 * @returns {unknown} The parsed answer, or an empty string when there was nothing in it.
 *
 * @throws {QseowError} When it isn't JSON. It is then somebody else's page, such as the login page of
 *     a proxy on the way, and must not pass for a call that worked.
 */
const parseAnswer = (text, path) => {
    if (text === '') {
        return '';
    }

    try {
        return JSON.parse(text);
    } catch {
        // No `cause`: what the parser says about the first character only repeats this.
        const start = text.slice(0, QUOTED_ANSWER_LENGTH).replaceAll(/\s+/g, ' ').trim();

        throw new QseowError(
            `QRS returned an unusable response for "${path}": expected JSON, got "${start}"`
        );
    }
};

/**
 * Makes calls to the repository service of one Qlik Sense server, as one user.
 */
export class QrsClient {
    #connection;

    #headers;

    /**
     * Reads the certificate and remembers where to connect. Nothing is sent yet.
     *
     * @param {object} config - The connection, as `setupQseowQrsConnection` builds it.
     * @param {string} config.hostname - The server.
     * @param {number|string} config.portNumber - The port of the repository service.
     * @param {{certFile: string, keyFile: string}} config.certificates - Absolute paths to the client
     *     certificate and its key.
     * @param {boolean} config.rejectUnauthorized - Whether to refuse a server whose certificate can't
     *     be verified.
     * @param {object} config.headers - Headers for every call, `X-Qlik-User` among them.
     *
     * @throws {Error} When the certificate or the key can't be read.
     */
    constructor({ hostname, portNumber, certificates, rejectUnauthorized, headers }) {
        this.#connection = {
            hostname,
            port: portNumber,
            cert: fs.readFileSync(certificates.certFile),
            key: fs.readFileSync(certificates.keyFile),
            rejectUnauthorized,
        };
        this.#headers = headers;
    }

    /**
     * Makes one call.
     *
     * @param {string} method - The HTTP method.
     * @param {string} path - Path below `/qrs`, with or without a slash in front, and with its query
     *     string already encoded: see `qrsPathWithFilter`.
     * @param {Buffer|object} [body] - What to send: a file as it is, anything else as JSON.
     * @param {string} [contentType] - The type of `body`, when it isn't the one in the headers.
     * @param {AbortSignal} [signal] - Ends the call when it is aborted.
     *
     * @returns {Promise<{statusCode: number, body: unknown}>} The answer.
     *
     * @throws {Error} When the server can't be reached, or refuses the call.
     * @throws {QseowError} When the answer isn't JSON.
     */
    async #call(method, path, body, contentType, signal) {
        // Both the query string and a header have to carry the same 16 letters and digits. Which ones
        // is up to the caller.
        const xrfKey = crypto.randomBytes(8).toString('hex');
        const separator = path.includes('?') ? '&' : '?';

        const { statusCode, text } = await send(
            {
                ...this.#connection,
                ...(signal && { signal }),
                method,
                path: `/qrs/${path.replace(/^\//, '')}${separator}xrfkey=${xrfKey}`,
                headers: {
                    ...this.#headers,
                    ...(contentType && { 'Content-Type': contentType }),
                    'X-Qlik-Xrfkey': xrfKey,
                },
            },
            body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body)
        );

        if (statusCode < 200 || statusCode > 299) {
            // The documentation quotes this text, so administrators search for it.
            throw new Error(`Received error code: ${statusCode}::${text}`);
        }

        return { statusCode, body: parseAnswer(text, path) };
    }

    /**
     * Reads something.
     *
     * @param {string} path - Path below `/qrs`, with its query string already encoded.
     * @param {object} [settings] - Settings for this call.
     * @param {AbortSignal} [settings.signal] - Ends the call when it is aborted, for a caller that can
     *     do without the answer. The connection is closed then, so it doesn't keep the program alive.
     *
     * @returns {Promise<{statusCode: number, body: unknown}>} The answer.
     */
    Get(path, { signal } = {}) {
        return this.#call('GET', path, undefined, undefined, signal);
    }

    /**
     * Replaces an entity.
     *
     * @param {string} path - Path of the entity below `/qrs`.
     * @param {object} body - The whole entity, sent as JSON. The headers have to say so: see the
     *     `contentType` of `setupQseowQrsConnection`.
     *
     * @returns {Promise<{statusCode: number, body: unknown}>} The answer.
     */
    Put(path, body) {
        return this.#call('PUT', path, body);
    }

    /**
     * Creates or uploads something.
     *
     * @param {string} path - Path below `/qrs`, with its query string already encoded.
     * @param {Buffer|object} body - The file, or an object to send as JSON.
     * @param {string} [contentType] - The type of `body`, such as `image/png`.
     *
     * @returns {Promise<{statusCode: number, body: unknown}>} The answer.
     */
    Post(path, body, contentType) {
        return this.#call('POST', path, body, contentType);
    }
}
