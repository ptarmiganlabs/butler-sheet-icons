// Run-contract fake (issue #1090): see register.mjs and fake-app-work.mjs.
import { fakePlanApp } from './fake-app-work.mjs';

export * from '../../../qseow/qseow-plan-app.js?bsi-real';

export const qseowPlanApp = async (appId, _options, report) => fakePlanApp(appId, report);
