import { logger } from '../../globals.js';
import { listAppsByCollections } from './cloud-apps.js';
import { toAppIdList } from '../util/app-ids.js';
import { CloudError } from '../util/errors.js';
import { isSupplied, toOptionValueList } from '../util/option-values.js';
import { buildAppSelector } from '../util/run-report.js';

/**
 * The apps in the collections `--collectionid` names.
 *
 * Only a missing collection is reworded, to name the option the value came from (issue #1291): the
 * operator may have set it in the environment or a `.env` file, and the id alone does not say
 * where to look. A tenant that failed to answer says nothing about the option, so its error comes
 * through unchanged.
 *
 * @param {object} saasInstance - QlikSaas object.
 * @param {string[]} collectionIds - The values of `--collectionid`.
 *
 * @returns {Promise<Array<{id: string, apps: Array<{id: string, name: string}>}>>} The collections,
 *     each with its apps.
 *
 * @throws {CloudError} If a collection does not exist on the tenant.
 * @throws {Error} If the tenant failed to answer, exactly as `listAppsByCollections` threw it.
 */
const appsFromCollectionOption = async (saasInstance, collectionIds) => {
    try {
        return await listAppsByCollections(saasInstance, collectionIds);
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
 * both named and in a collection, or in two of them, is still processed once.
 * Shared by create-sheet-thumbnails and remove-sheet-icons, which carried
 * identical copies of this block. The QSEoW twin is `resolveQseowAppSelection`.
 *
 * A blank `--collectionid` is no collection, as everywhere else a value is tested for having been
 * given - see `isSupplied`. It used to be looked up on the tenant, and refused as a collection
 * that does not exist (issue #1291).
 *
 * @param {object} saasInstance - QlikSaas object.
 * @param {object} options - The command's options bag.
 * @param {string[]} [options.appid] - Apps named directly.
 * @param {string|string[]} [options.collectionid] - Collections whose apps are added.
 *
 * @returns {Promise<{appIds: string[], namedAppIds: string[], selectorAppIds: string[], selector: object|null}>}
 *     The selection, shaped for `runOverAppsWithReport`. `selector` is from `buildAppSelector`.
 *
 * @throws {CloudError} If `--collectionid` names a collection that is not on the tenant.
 * @throws {Error} If the tenant failed to answer when the collections were looked up.
 */
export const resolveCloudAppSelection = async (saasInstance, options) => {
    const namedAppIds = toAppIdList(options.appid);
    const collectionIds = [
        ...new Set(toOptionValueList(options.collectionid).filter((id) => isSupplied(id))),
    ];

    const collections =
        collectionIds.length > 0 ? await appsFromCollectionOption(saasInstance, collectionIds) : [];
    for (const { id } of collections) {
        logger.verbose(`Collection '${id}' exists`);
    }

    const matches = collections.map(({ id, apps }) => ({
        value: id,
        appIds: apps.map((app) => app.id),
    }));
    const selectorAppIds = matches.flatMap(({ appIds }) => appIds);

    return {
        appIds: [...namedAppIds, ...selectorAppIds],
        namedAppIds,
        selectorAppIds,
        selector: buildAppSelector('collectionid', matches),
    };
};
