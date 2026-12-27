import upath from 'upath';
import { logger, bsiExecutablePath } from '../../globals.js';

/**
 * Set up connection to QSEoW QRS.
 *
 * @param {object} options - QSEoW options.
 * @param {string} options.host - Qlik Sense server hostname.
 * @param {number} options.qrsport - QRS port number.
 * @param {string} options.certfile - Path to the certificate file.
 * @param {string} options.certkeyfile - Path to the certificate key file.
 * @param {string} options.apiuserdir - User directory for the API user.
 * @param {string} options.apiuserid - User ID for the API user.
 * @param {boolean|string} [options.rejectUnauthorized] - Whether to refuse a server whose certificate
 *     can't be verified. Off unless the option says `true`, as for the engine.
 * @param {object} [request] - Per-request settings.
 * @param {string} [request.contentType] - The `Content-Type` header. `png` by default, which is
 *     what every caller sent before there was a choice: reads ignore it, and the upload overrides
 *     it per request. A JSON body - the app owner change, issue #1209 - needs
 *     `application/json`, because the client's `Put` sends whatever is configured here.
 *
 * @returns {object} The configuration for a `QrsClient`.
 */
export const setupQseowQrsConnection = (options, { contentType = 'png' } = {}) => {
    logger.debug('Setting up connection to QSEoW QRS...');

    const certFile = upath.isAbsolute(options.certfile)
        ? options.certfile
        : upath.join(bsiExecutablePath, options.certfile);
    const keyFile = upath.isAbsolute(options.certkeyfile)
        ? options.certkeyfile
        : upath.join(bsiExecutablePath, options.certkeyfile);

    // Set up QSEoW repository service configuration
    // Always connect directly to QRS, never through a virtual proxy
    return {
        hostname: options.host,
        portNumber: options.qrsport,
        rejectUnauthorized:
            options.rejectUnauthorized === 'true' || options.rejectUnauthorized === true,
        certificates: {
            certFile,
            keyFile,
        },
        headers: {
            'Content-Type': contentType,
            'X-Qlik-User': `UserDirectory=${options.apiuserdir};UserId=${options.apiuserid}`,
        },
    };
};
