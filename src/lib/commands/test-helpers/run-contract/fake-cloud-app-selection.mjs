// Run-contract fake (issue #1090): see register.mjs. Only --appid selects; no collection lookup.
import { toAppIdList } from '../../../util/app-ids.js';

export * from '../../../cloud/cloud-app-selection.js?bsi-real';

export const resolveCloudAppSelection = async (_saasInstance, options) => {
    const namedAppIds = toAppIdList(options.appid);

    return { appIds: namedAppIds, namedAppIds, selectorAppIds: [], selector: null };
};
