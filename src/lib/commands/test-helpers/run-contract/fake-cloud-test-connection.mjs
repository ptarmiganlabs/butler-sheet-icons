// Run-contract fake (issue #1090): see register.mjs. The tenant always answers.
export * from '../../../cloud/cloud-test-connection.js?bsi-real';

export const qscloudTestConnection = async () => ({ name: 'fake user' });
