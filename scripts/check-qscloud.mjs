#!/usr/bin/env node
// Platform: Cross-platform (macOS, Linux, Windows)
// Requires: Node.js

/**
 * Can the live tests run against Qlik Sense Cloud at all?
 *
 * Asked right before those tests, in a step of its own, so that a red run says by the name of the
 * step that failed whose fault it is: this one means that the test environment is broken, the next
 * one that Butler Sheet Icons and Qlik Sense Cloud do not get along (issue #1103). It asks only what
 * the tests rely on, and changes nothing:
 *
 *   - the tenant answers
 *   - it takes the API key
 *   - the test app and the test collection are there
 *
 * It does not sign in with the user name and password. A wrong password shows up in the tests.
 *
 * Nothing of the environment is printed, only the names of its variables: this repository's logs
 * are public.
 *
 * Usage, with the environment variables of the live tests:
 *   node scripts/check-qscloud.mjs
 */

import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { getCloudTenantHost } from '../src/lib/util/env-check.js';

/** How long to wait for one answer. Qlik Sense Cloud gives these in well under a second. */
const TIMEOUT_MS = 30000;

/** How often a question is asked before the answer counts. One hiccup is no broken environment. */
const ATTEMPTS = 3;

/**
 * What went wrong with a request that got no answer, without the address it went to.
 *
 * @param {Error} err - The error from `fetch`, which has the network's own error as its cause.
 *
 * @returns {string} An error code such as `ENOTFOUND`, or the name of the error.
 */
const reasonOf = (err) => err.cause?.code ?? err.code ?? err.name;

/**
 * Asks Qlik Sense Cloud one question, and again if it gave no useful answer.
 *
 * @param {string} url - What to get.
 * @param {string} apiKey - The API key.
 * @param {object} deps - What it needs from outside, so that the tests can stand in for it.
 * @param {Function} deps.fetch - Sends the request.
 * @param {Function} deps.pause - Waits between attempts. Gets the number of the last one.
 *
 * @returns {Promise<{status: number|null, reason: string|null}>} The HTTP status, or why there is
 *     none.
 */
const ask = async (url, apiKey, { fetch, pause }) => {
    let answer;

    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
        try {
            const response = await fetch(url, {
                headers: { Authorization: `Bearer ${apiKey}` },
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            await response.body?.cancel();
            answer = { status: response.status, reason: null };
        } catch (err) {
            answer = { status: null, reason: reasonOf(err) };
        }

        const worthAnotherTry =
            answer.status === null || answer.status === 429 || answer.status >= 500;
        if (!worthAnotherTry) break;
        if (attempt < ATTEMPTS) await pause(attempt);
    }

    return answer;
};

/**
 * Checks what the live tests rely on.
 *
 * @param {object} env - The environment variables of the live tests.
 * @param {object} deps - `fetch` and `pause`, as for `ask`.
 *
 * @returns {Promise<string[]>} What is wrong, a sentence each. Empty when the tests can run.
 */
export const checkQsCloud = async (env, deps) => {
    const missing = ['BSI_CLOUD_TENANT_URL', 'BSI_CLOUD_API_KEY'].filter((name) => !env[name]);
    if (missing.length > 0) {
        return missing.map((name) => `${name} is not set.`);
    }

    let host;
    try {
        host = getCloudTenantHost(env);
    } catch {
        // Its message has the value in it.
        return ['BSI_CLOUD_TENANT_URL is not the address of a tenant.'];
    }

    const base = `https://${host}/api/v1`;
    const get = (path) => ask(`${base}/${path}`, env.BSI_CLOUD_API_KEY, deps);

    const user = await get('users/me');
    if (user.status === null) {
        return [`The tenant does not answer: ${user.reason}.`];
    }
    if (user.status === 401 || user.status === 403) {
        return [
            `The tenant refuses the API key, with status ${user.status}. Either the key has expired, or the tenant has ended.`,
        ];
    }
    if (user.status !== 200) {
        return [`The tenant answers with status ${user.status} when asked who the API key is for.`];
    }

    const problems = [];
    const things = [
        ['BSI_CLOUD_APP_ID', 'app', (id) => `apps/${id}`],
        ['BSI_CLOUD_COLLECTION_ID', 'collection', (id) => `collections/${id}/items`],
    ];
    for (const [variable, thing, pathTo] of things) {
        // The tests can do without either of them, so one that is not set is not a problem here.
        if (!env[variable]) continue;

        const { status, reason } = await get(pathTo(encodeURIComponent(env[variable])));
        if (status !== 200) {
            problems.push(
                `The ${thing} in ${variable} cannot be read: ${status === null ? reason : `status ${status}`}.`
            );
        }
    }

    return problems;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const problems = await checkQsCloud(process.env, {
        fetch,
        pause: (attempt) => new Promise((resolve) => setTimeout(resolve, attempt * 5000)),
    });

    for (const problem of problems) {
        console.log(`::error title=Test environment::${problem}`);
    }
    if (problems.length > 0) {
        console.log('The test environment is broken. The tests against it did not start.');
        process.exitCode = 1;
    } else {
        console.log('Qlik Sense Cloud answers, takes the API key, and has what the tests need.');
    }
}
