// Run-contract fake (issue #1090): see register.mjs. `BSI_FAKE_TAGGED_APPS` lists the tag's apps.
export * from '../../../qseow/qseow-app-lookup.js?bsi-real';

export const listAppsByTag = async () =>
    (process.env.BSI_FAKE_TAGGED_APPS ?? '')
        .split(',')
        .filter(Boolean)
        .map((id) => ({ id, name: `Fake app ${id}` }));
