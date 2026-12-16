// Run-contract fake (issue #1090): see register.mjs and fake-app-work.mjs.
import { fakeProcessApp } from './fake-app-work.mjs';

export * from '../../../qseow/qseow-process-app.js?bsi-real';

export const qseowProcessApp = async (appId, _options, report = null) =>
    fakeProcessApp(appId, report);
