import http from 'node:http';
import { test, expect, describe, beforeAll, beforeEach, afterAll } from '@jest/globals';
import 'dotenv/config';

import {
    closeBrowserQuietly,
    launchBrowserForApp,
    resolveBrowserExecutablePath,
} from '../browser-launch.js';
import { formLogin } from '../form-login.js';
import { makeIsolatedCacheDir, removeIsolatedCacheDir } from '../test-helpers/isolated-cache.js';
import { getTestTimeout } from '../../util/env-check.js';
import {
    isInterrupted,
    markInterrupted,
    resetInterruptState,
    runInterruptActions,
} from '../../util/interrupt.js';
import { runOverApps } from '../../util/run-over-apps.js';
import { logger } from '../../../globals.js';

/**
 * Stopping a run while its browser is loading a page (issue #1304).
 *
 * A stop closes the browser under whatever the run was waiting for, and the app is then counted as
 * abandoned or as failed by the wording of the error that comes back. Those wordings are
 * Puppeteer's and Chrome's, not ours, and the unit tests can only repeat the ones already known: a
 * new Puppeteer that words one differently would leave every one of them green while stopped apps
 * were reported as failed again. So the errors here come from a real browser, launched, signed in,
 * stopped and counted by the code a real run uses.
 *
 * It needs no Qlik Sense server. The pages come from a server in this process, which leaves some
 * requests unanswered - and which says when the browser has got to the point where the run should be
 * stopped, so nothing here depends on how fast the machine is.
 */

const TEST_TIMEOUT = 120000;
const PAGE_TIMEOUT = 90000;

const browserCacheDir = makeIsolatedCacheDir();
const browserOptions = {
    browser: 'chrome',
    browserVersion: 'recommended',
    browserCacheDir,
    headless: true,
};

const LOGIN_PAGE =
    '<form action="/no-answer"><input id="user"><input id="pwd" type="password">' +
    '<button id="submit">Log in</button></form>';
// Three, because `networkidle2` counts a page with two requests outstanding as loaded.
const PAGE_WITH_SLOW_PARTS =
    '<img src="/slow-part/1"><img src="/slow-part/2"><img src="/slow-part/3">';

let server;
let baseUrl;
let onReached = () => {};
let slowParts = 0;

beforeAll(
    async () => {
        server = http.createServer((req, res) => {
            const { pathname } = new URL(req.url, 'http://localhost');

            if (pathname === '/login' || pathname === '/loading') {
                res.setHeader('content-type', 'text/html');
                res.end(pathname === '/login' ? LOGIN_PAGE : PAGE_WITH_SLOW_PARTS);
            } else if (pathname === '/no-answer') {
                onReached();
            } else if (pathname.startsWith('/slow-part/')) {
                slowParts += 1;
                if (slowParts === 3) onReached();
            } else if (pathname === '/dropped') {
                req.socket.destroy();
            } else {
                res.statusCode = 404;
                res.end();
            }
        });
        await new Promise((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;

        // Downloads the browser if there is none, with time to do it in. Every launch below then
        // finds it. PUPPETEER_EXECUTABLE_PATH names one that is already on the machine.
        await resolveBrowserExecutablePath(browserOptions);
    },
    getTestTimeout(process.env, 1800000)
);

afterAll(async () => {
    resetInterruptState();
    server.closeAllConnections();
    await new Promise((resolve) => {
        server.close(resolve);
    });
    removeIsolatedCacheDir(browserCacheDir);
});

beforeEach(() => {
    resetInterruptState();
    onReached = () => {};
    slowParts = 0;
});

/**
 * Stops the run the way a signal does: record it, then close the browser.
 *
 * The two calls a signal handler makes, without the process exit that follows them.
 *
 * @returns {void}
 */
const stopRun = () => {
    markInterrupted('SIGTERM');
    runInterruptActions();
};

/**
 * Runs one app through the real app loop, in a browser launched the way a run launches it.
 *
 * @param {(page: object, browser: object) => Promise<unknown>} work - What the app does with it.
 *
 * @returns {Promise<{outcome: object, error: Error|undefined}>} The run's counts, and what the app
 *     failed with.
 */
const runOneApp = async (work) => {
    let error;

    const outcome = await runOverApps(['app-1'], { logPrefix: 'TEST' }, async (appId) => {
        const browser = await launchBrowserForApp(browserOptions, {
            appId,
            logPrefix: 'TEST',
            appLabel: 'test app',
            ErrorClass: Error,
        });
        try {
            await work(await browser.newPage(), browser);
        } catch (err) {
            error = err;
            throw err;
        } finally {
            await closeBrowserQuietly(browser, 'TEST');
        }
    });

    return { outcome, error };
};

describe('an app stopped while its browser is loading a page', () => {
    const load = { waitUntil: 'networkidle2', timeout: PAGE_TIMEOUT };

    test.each([
        [
            'the server has not answered yet',
            async (page) => {
                onReached = stopRun;
                await page.goto(`${baseUrl}/no-answer`, load);
            },
        ],
        [
            'the page has arrived and is still loading its parts',
            async (page) => {
                onReached = stopRun;
                await page.goto(`${baseUrl}/loading`, load);
            },
        ],
        [
            'the sign-in form has just been submitted',
            async (page) => {
                await page.goto(`${baseUrl}/login`, load);
                onReached = stopRun;
                await formLogin(page, {
                    selectors: { username: '#user', password: '#pwd', submit: '#submit' },
                    username: 'someone',
                    password: 'not-a-real-password',
                    pagewait: 0,
                    pageTimeout: PAGE_TIMEOUT,
                    logPrefix: 'TEST',
                    ErrorClass: Error,
                    logger,
                    noFormRemedy: '',
                });
            },
        ],
        [
            'the browser is gone by the time the app uses the page again',
            async (page, browser) => {
                await page.goto(`${baseUrl}/login`, load);
                const gone = new Promise((resolve) => {
                    browser.once('disconnected', resolve);
                });
                stopRun();
                await gone;
                await page.$('#user');
            },
        ],
    ])(
        'counts as interrupted, not failed: %s',
        async (_when, work) => {
            const { outcome, error } = await runOneApp(work);

            // The browser's own error, or this proved nothing: an aborted sleep is recognised by
            // its type, whatever the wording of the rest.
            expect(error).toBeInstanceOf(Error);
            expect(error.name).not.toBe('AbortError');
            expect({ message: error.message, ...outcome }).toMatchObject({
                message: error.message,
                attempted: 1,
                abandoned: 1,
                failed: 0,
                interrupted: true,
            });
        },
        TEST_TIMEOUT
    );

    test(
        'a page that could not be loaded still counts as failed when a stop follows it',
        async () => {
            const { outcome, error } = await runOneApp(async (page) => {
                try {
                    await page.goto(`${baseUrl}/dropped`, load);
                } finally {
                    stopRun();
                }
            });

            expect(isInterrupted()).toBe(true);
            expect(error.message).toContain('net::ERR_EMPTY_RESPONSE');
            expect(outcome).toMatchObject({ abandoned: 0, failed: 1, interrupted: true });
        },
        TEST_TIMEOUT
    );
});
