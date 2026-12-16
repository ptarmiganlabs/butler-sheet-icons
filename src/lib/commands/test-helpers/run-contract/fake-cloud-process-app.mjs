// Run-contract fake (issue #1090): see register.mjs and fake-app-work.mjs.
import { fakeProcessApp } from './fake-app-work.mjs';

export * from '../../../cloud/process-cloud-app.js?bsi-real';

export const processCloudApp = async (appId, _saasInstance, _options, report = null) =>
    fakeProcessApp(appId, report);
