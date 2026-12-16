// Run-contract fake (issue #1090): see register.mjs. `BSI_FAKE_NO_CONTENT_LIBRARY=1` fails it.
export * from '../../../qseow/qseow-contentlibrary.js?bsi-real';

export const qseowVerifyContentLibraryExists = async () =>
    process.env.BSI_FAKE_NO_CONTENT_LIBRARY !== '1';
