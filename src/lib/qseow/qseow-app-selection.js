import { listAppsByTag } from './qseow-app-lookup.js';
import { toAppIdList } from '../util/app-ids.js';
import { buildAppSelector } from '../util/run-report.js';

/**
 * Resolves which QSEoW apps a command should run over, with the provenance the
 * run report records.
 *
 * `--appid` and `--qliksensetag` are additive, not alternatives: apps named
 * either way are all processed, and `runOverApps()` dedupes, so an app that is
 * both named and tagged, or carries two of the tags, is still processed once.
 * Shared by create-sheet-thumbnails and remove-sheet-icons, which carried
 * copies of this block. The Cloud twin is `resolveCloudAppSelection`.
 *
 * The tags are an argument of their own, and `options.qliksensetag` is not read
 * here. The option may hold several tags as one value, `a,b`, and only the
 * pre-flight has asked the repository whether that is a list or one tag with a
 * comma in its name (issue #1093).
 *
 * Each tag is looked up on its own rather than all in one filter, because the
 * report says what each of them selected.
 *
 * @param {object} options - The command's options bag.
 * @param {string[]} [options.appid] - Apps named directly.
 * @param {string[]} tags - The tags to select apps by, from `runQseowAppTagPreflight`. They exist,
 *     and each is there once.
 *
 * @returns {Promise<{appIds: string[], namedAppIds: string[], selectorAppIds: string[], selector: object|null}>}
 *     The selection, shaped for `runOverAppsWithReport`. `selector` is from `buildAppSelector`.
 *
 * @throws {import('../util/errors.js').QseowError} If QRS did not answer with a list of apps.
 */
export const resolveQseowAppSelection = async (options, tags) => {
    const namedAppIds = toAppIdList(options.appid);

    const matches = [];
    for (const tag of tags) {
        const apps = await listAppsByTag({ ...options, qliksensetag: tag });
        matches.push({ value: tag, appIds: apps.map((app) => app.id) });
    }
    const selectorAppIds = matches.flatMap(({ appIds }) => appIds);

    return {
        appIds: [...namedAppIds, ...selectorAppIds],
        namedAppIds,
        selectorAppIds,
        selector: buildAppSelector('qliksensetag', matches),
    };
};
