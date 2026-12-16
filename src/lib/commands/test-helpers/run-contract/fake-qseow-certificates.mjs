// Run-contract fake (issue #1090): see register.mjs. `BSI_FAKE_CERTS_MISSING=1` fails the check.
export * from '../../../qseow/qseow-certificates.js?bsi-real';

export const qseowVerifyCertificatesExist = async () => process.env.BSI_FAKE_CERTS_MISSING !== '1';
