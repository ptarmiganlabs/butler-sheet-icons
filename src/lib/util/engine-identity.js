import { randomUUID } from 'node:crypto';

import { logger } from '../../globals.js';

let identity;

/**
 * The name of this run's own engine sessions, for the address of every engine connection.
 *
 * Qlik Sense puts a connection that names no session into one that the same user already has for the
 * app, also when whoever made that one has gone. An engine session has an app open either with its
 * data or without it. So when a script had opened the app without data, BSI ended up in the script's
 * session, and was refused with "App already open in different mode" until minutes after the script
 * had finished.
 *
 * With a name of its own, BSI gets a session of its own, whatever other sessions there are. Seen on
 * Qlik Cloud on 2026-12-29. Not yet checked on client-managed Qlik Sense.
 *
 * Made once per process, so that everything a run does with an app happens in the same session: a
 * new one for each connection would leave several behind. Logged once, at debug level, so the run's
 * sessions can be found in the engine's logs.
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
