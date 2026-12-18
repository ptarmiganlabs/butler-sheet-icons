import { logger } from '../../globals.js';
import { listAppsByCollection } from './cloud-apps.js';
import { toAppIdList } from '../util/app-ids.js';
import { CloudError } from '../util/errors.js';
import { isSupplied } from '../util/option-values.js';

/**
 * The apps in the collection `--collectionid` names.
 *
 * Only a missing collection is reworded, to name the option the value came from (issue #1291): the
 * operator may have set it in the environment or a `.env` file, and the id alone does not say
 * where to look. A tenant that failed to answer says nothing about the option, so its error comes
 * through unchanged.
 *
 * @param {object} saasInstance - QlikSaas object.
 * @param {string} collectionId - The value of `--collectionid`.
 *
 * @returns {Promise<Array<{id: string, name: string}>>} The apps in the collection.
 *
 * @throws {CloudError} If the collection does not exist on the tenant.
 * @throws {Error} If the tenant failed to answer, exactly as `listAppsByCollection` threw it.
 */
const appsFromCollectionOption = async (saasInstance, collectionId) => {
    try {
        return await listAppsByCollection(saasInstance, collectionId);
    } catch (err) {
        if (err?.code !== 'COLLECTION_NOT_FOUND') {
            throw err;
        }

        // Starts with the original sentence, so logError() does not repeat it as the cause.
        throw new CloudError(
            `${err.message} on the Qlik Sense Cloud tenant. Check the --collectionid option.`,
            { cause: err }
        );
    }
};

/**
 * Resolves which Cloud apps a command should run over, with the provenance the
 * run report records.
 *
 * `--appid` and `--collectionid` are additive, not alternatives: apps named
 * either way are all processed, and `runOverApps()` dedupes, so an app that is
 * both named and in the collection is still processed once. Shared by
 * create-sheet-thumbnails and remove-sheet-icons, which carried identical
 * copies of this block.
 *
 * A blank `--collectionid` is no collection, as everywhere else a value is tested for having been
 * given - see `isSupplied`. It used to be looked up on the tenant, and refused as a collection
 * that does not exist (issue #1291).
 *
 * @param {object} saasInstance - QlikSaas object.
 * @param {object} options - The command's options bag.
 * @param {string[]} [options.appid] - Apps named directly.
 * @param {string} [options.collectionid] - Collection whose apps are added.
 *
 * @returns {Promise<{appIds: string[], namedAppIds: string[], selectorAppIds: string[], selector: {option: string, value: string}|null}>}
 *     The selection, shaped for `runOverAppsWithReport`.
 *
 * @throws {CloudError} If `--collectionid` names a collection that is not on the tenant.
 * @throws {Error} If the tenant failed to answer when the collection was looked up.
 */
export const resolveCloudAppSelection = async (saasInstance, options) => {
    const namedAppIds = toAppIdList(options.appid);
    const appIds = [...namedAppIds];

    let selectorAppIds = [];
    const useCollection = isSupplied(options.collectionid);
    if (useCollection) {
        const apps = await appsFromCollectionOption(saasInstance, options.collectionid);
        logger.verbose(`Collection '${options.collectionid}' exists`);
        selectorAppIds = apps.map((app) => app.id);
        appIds.push(...selectorAppIds);
    }

    return {
        appIds,
        namedAppIds,
        selectorAppIds,
        selector: useCollection ? { option: 'collectionid', value: options.collectionid } : null,
    };
};
