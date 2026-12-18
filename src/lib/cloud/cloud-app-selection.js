import { logger } from '../../globals.js';
import { listAppsByCollection } from './cloud-apps.js';
import { toAppIdList } from '../util/app-ids.js';
import { isSupplied } from '../util/option-values.js';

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
 */
export const resolveCloudAppSelection = async (saasInstance, options) => {
    const namedAppIds = toAppIdList(options.appid);
    const appIds = [...namedAppIds];

    let selectorAppIds = [];
    const useCollection = isSupplied(options.collectionid);
    if (useCollection) {
        const apps = await listAppsByCollection(saasInstance, options.collectionid);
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
