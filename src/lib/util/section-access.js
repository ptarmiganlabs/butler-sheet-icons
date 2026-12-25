import { logger } from '../../globals.js';

/**
 * The oldest engine known to have the `qHasSectionAccess` property, as the first two parts of its
 * version: of the engine API versions that enigma.js describes, 12.612.0 is the first one with it.
 */
const FIRST_ENGINE = { major: 12, minor: 612 };

/**
 * Whether this engine has the property at all.
 *
 * @param {string} [engineVersion] - The engine's version, e.g. `12.2941.5`.
 *
 * @returns {boolean} True when it does; false for an older engine, and for a version that cannot
 *     be read.
 */
const engineHasProperty = (engineVersion) => {
    const [major, minor] = String(engineVersion).split('.').map(Number);

    return (
        major > FIRST_ENGINE.major || (major === FIRST_ENGINE.major && minor >= FIRST_ENGINE.minor)
    );
};

/**
 * Tells whether an app uses section access, which gives each user their own part of the app's data
 * (issue #1105).
 *
 * A thumbnail is taken as one user and seen by everybody who opens the app, so in such an app it
 * can show data to people who may not see it on the sheet itself. That is for the operator to
 * decide about: the run says which apps it concerns, and processes them like any other.
 *
 * The answer is the engine's own, from the app's properties, and it is about the data in the app:
 * an app whose load script has a `Section Access` part that is not run does not use it. The script
 * is not read. There the part can be in an included file or commented out, and not every account
 * may read the script.
 *
 * The engine leaves the property out when it is false (seen on Qlik Sense May 2026 and November
 * 2026), so a missing one means "no" - but only from an engine that has the property. An older
 * engine leaves it out for every app, and then the answer is not known. Nor is it when the
 * properties cannot be read. "Not known" is never reported as "no".
 *
 * Never throws: nothing that the run does depends on the answer.
 *
 * @param {object} app - The open app, from enigma.js.
 * @param {string} [engineVersion] - The engine's version, from `withEngineSession`.
 *
 * @returns {Promise<boolean|null>} Whether the app uses section access, or null when that is not
 *     known.
 */
export const readSectionAccess = async (app, engineVersion) => {
    try {
        const { qHasSectionAccess } = await app.getAppProperties();

        if (typeof qHasSectionAccess === 'boolean') {
            return qHasSectionAccess;
        }

        if (qHasSectionAccess === undefined && engineHasProperty(engineVersion)) {
            return false;
        }

        logger.verbose(
            `Engine version ${engineVersion} does not say whether an app uses section access`
        );
    } catch (err) {
        // If the session is what broke, the next call to the engine fails and says so.
        logger.verbose(
            `Could not read whether the app uses section access: ${err?.message ?? err}`
        );
    }

    return null;
};
