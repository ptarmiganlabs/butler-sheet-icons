import { randomUUID } from 'node:crypto';

import { logger } from '../../globals.js';

let identity;

/**
 * The name of this run's own engine sessions, for the address of every engine connection.
 *
 * Qlik Sense puts a connection that names no session into one that the same user already has for the
 * app. An engine session has an app open either with its data or without it. So when a script had the
 * app open without data, BSI ended up in the script's session, and was refused with "App already open
 * in different mode". On Qlik Cloud that went on until minutes after the script had finished.
 *
 * With a name of its own, BSI gets a session of its own, whatever other sessions there are. Checked
 * on Qlik Cloud on 2026-12-29, and on client-managed Qlik Sense May 2026 and November 2026 the day
 * after.
 *
 * Made once per process, so that a run's connections to an app can share a session: on Qlik Cloud,
 * where a session outlives its connection, a new name for each one would leave several behind.
 * Logged once, at debug level, so the run's sessions can be found in the engine's logs.
 *
 * @returns {string} The name, the same one for the whole run.
 */
export const engineIdentity = () => {
    if (!identity) {
        identity = `bsi-${randomUUID()}`;
        logger.debug(`Engine sessions of this run have the identity ${identity}`);
    }

    return identity;
};
