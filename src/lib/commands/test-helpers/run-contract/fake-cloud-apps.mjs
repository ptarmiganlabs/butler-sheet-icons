// Run-contract fake (issue #1090): see register.mjs. Two collections, no network.
export * from '../../../cloud/cloud-apps.js?bsi-real';

export const listCollections = async () => [
    { id: 'collection-1', name: 'Fake collection one', type: 'public', itemCount: 2 },
    { id: 'collection-2', name: 'Fake collection two', type: 'private', itemCount: 0 },
];
