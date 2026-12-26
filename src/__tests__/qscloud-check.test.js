import { describe, expect, jest, test } from '@jest/globals';

import { checkQsCloud } from '../../scripts/check-qscloud.mjs';

// The check that decides whether a red run is about the test environment or about Butler Sheet Icons
// (issue #1103).

const env = {
    BSI_CLOUD_TENANT_URL: 'https://tenant.example.com/',
    BSI_CLOUD_API_KEY: 'made-up',
    BSI_CLOUD_APP_ID: 'app-1',
    BSI_CLOUD_COLLECTION_ID: 'collection-1',
};

const ME = 'https://tenant.example.com/api/v1/users/me';
const APP = 'https://tenant.example.com/api/v1/apps/app-1';
const COLLECTION = 'https://tenant.example.com/api/v1/collections/collection-1/items';

/**
 * Stands in for Qlik Sense Cloud.
 *
 * @param {object} answers - By address: a status, an error to throw, or a list of those, one for
 *     each time it is asked. 200 for any other address.
 *
 * @returns {{fetch: jest.Mock, pause: jest.Mock}} What the check needs from outside.
 */
const tenant = (answers = {}) => {
    const asked = {};
    return {
        fetch: jest.fn(async (url) => {
            asked[url] = (asked[url] ?? 0) + 1;
            const all = [answers[url] ?? 200].flat();
            const answer = all[Math.min(asked[url], all.length) - 1];
            if (answer instanceof Error) throw answer;
            return { status: answer };
        }),
        pause: jest.fn(async () => {}),
    };
};

const offline = new TypeError('fetch failed', {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND tenant.example.com'), {
        code: 'ENOTFOUND',
    }),
});

describe('checkQsCloud', () => {
    test('has nothing to say when all is well, and sends the key with each question', async () => {
        const deps = tenant();
        await expect(checkQsCloud(env, deps)).resolves.toEqual([]);
        expect(deps.fetch.mock.calls.map(([url]) => url)).toEqual([ME, APP, COLLECTION]);
        for (const [, { headers }] of deps.fetch.mock.calls) {
            expect(headers).toEqual({ Authorization: 'Bearer made-up' });
        }
    });

    test.each([401, 403])('an API key that is refused with %i, asked once', async (status) => {
        const deps = tenant({ [ME]: status });
        const [problem, ...more] = await checkQsCloud(env, deps);
        expect(problem).toContain(`refuses the API key, with status ${status}`);
        expect(more).toEqual([]);
        expect(deps.fetch).toHaveBeenCalledTimes(1);
    });

    test('a tenant that does not answer, without its address', async () => {
        const deps = tenant({ [ME]: offline });
        const problems = await checkQsCloud(env, deps);
        expect(problems).toEqual(['The tenant does not answer: ENOTFOUND.']);
        expect(deps.fetch).toHaveBeenCalledTimes(3);
    });

    test('one hiccup is no broken environment', async () => {
        const deps = tenant({ [ME]: [offline, 503, 200], [APP]: [429, 200] });
        await expect(checkQsCloud(env, deps)).resolves.toEqual([]);
        expect(deps.pause.mock.calls).toEqual([[1], [2], [1]]);
    });

    test('a tenant that is down', async () => {
        await expect(checkQsCloud(env, tenant({ [ME]: 503 }))).resolves.toEqual([
            expect.stringContaining('status 503'),
        ]);
    });

    test('an app and a collection that are gone, by the names of their variables', async () => {
        const problems = await checkQsCloud(env, tenant({ [APP]: 404, [COLLECTION]: 403 }));
        expect(problems).toEqual([
            'The app in BSI_CLOUD_APP_ID cannot be read: status 404.',
            'The collection in BSI_CLOUD_COLLECTION_ID cannot be read: status 403.',
        ]);
    });

    test('asks nothing about an app or a collection that the tests were not given', async () => {
        const deps = tenant();
        const few = { ...env, BSI_CLOUD_APP_ID: '', BSI_CLOUD_COLLECTION_ID: undefined };
        await expect(checkQsCloud(few, deps)).resolves.toEqual([]);
        expect(deps.fetch).toHaveBeenCalledTimes(1);
    });

    test('credentials that are missing, and an address that is none', async () => {
        const deps = tenant();
        await expect(checkQsCloud({}, deps)).resolves.toEqual([
            'BSI_CLOUD_TENANT_URL is not set.',
            'BSI_CLOUD_API_KEY is not set.',
        ]);
        const odd = { ...env, BSI_CLOUD_TENANT_URL: 'ftp://not-a-tenant' };
        const [problem] = await checkQsCloud(odd, deps);
        expect(problem).toContain('BSI_CLOUD_TENANT_URL');
        expect(problem).not.toContain('not-a-tenant');
        expect(deps.fetch).not.toHaveBeenCalled();
    });
});
