import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeEach, describe, expect, jest, test } from '@jest/globals';

/**
 * The one session of a run (issue #1312), against a small stand-in for a Qlik Sense server.
 *
 * What counts is what the server sees: how many sign-ins a run makes, and which sessions are left when
 * it is over. So the server below keeps its sessions, and the browsers are fakes that carry cookies to
 * it. Everything in between is the real code: opening apps, the login form, the session sign-in, the
 * logout and the interrupt registry. Time is faked: sleeping moves the server's clock.
 */

const logged = [];
const record = (level) =>
    jest.fn((...args) => {
        logged.push({ level, text: args.join(' ') });
    });
const logger = {
    error: record('error'),
    warn: record('warn'),
    info: record('info'),
    verbose: record('verbose'),
    debug: record('debug'),
};

/** What to do when the run sleeps a full minute, with how many times it has. */
let onMinute;
const sleep = jest.fn(async (ms) => {
    server.now += ms;
    if (ms >= 60000) {
        server.minutes += 1;
        onMinute?.(server.minutes);
    }
    if (isInterrupted()) {
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    }
});
jest.unstable_mockModule('../../../globals.js', () => ({
    logger,
    sleep,
    bsiExecutablePath: '/opt/bsi',
    getLoggingLevel: () => 'info',
    setLoggingLevel: () => {},
}));

const USER = 'ACME\\svc';
const COOKIE = 'X-Qlik-Session';

/** The server under test, replaced before every test. */
let server;

/**
 * Makes a server without sessions.
 *
 * @returns {object} The server. `sessions` maps an id to `{ user, refused }`.
 */
const newServer = () => ({
    now: 0,
    minutes: 0,
    /** `form` serves a login form; `windows` signs a browser in by itself. */
    auth: 'form',
    windowsUser: 'ACME\\svc',
    sessions: new Map(),
    signIns: 0,
    /** Until when a new session is told that there are too many. */
    fullUntil: 0,
    /** Set to an HTTP status that every page is answered with. */
    status: null,
    /** What the proxy API on 4243 does instead of answering. */
    api: null,
    calls: [],
    browsers: [],
    typed: 0,
});

/**
 * Signs a user in.
 *
 * @param {string} user - `DIRECTORY\userid`.
 * @param {string} [id] - The session id, when the caller chose it.
 *
 * @returns {string} The session id.
 */
const newSession = (user, id = `id-${server.signIns + 1}`) => {
    server.signIns += 1;
    server.sessions.set(id, { user });
    return id;
};

/**
 * A page of a browser that keeps its cookies in `jar`.
 *
 * @param {Map<string, string>} jar - The browser's cookies.
 * @param {object} browser - The browser, which a stop can close.
 *
 * @returns {object} Puppeteer-shaped page.
 */
const newPage = (jar, browser) => {
    let onForm = false;
    let url = '';
    let hear;
    const alive = () => {
        if (browser.closed) throw new Error('Target closed');
    };
    const session = () => server.sessions.get(jar.get(COOKIE));

    return {
        setViewport: async () => {},
        setDefaultTimeout: async () => {},
        createCDPSession: async () => ({
            on: (_event, listener) => {
                hear = listener;
            },
            send: async () => {},
            detach: async () => {},
        }),
        browserContext: () => ({
            cookies: browser.cookies,
            setCookie: browser.setCookie,
        }),
        url: () => url,
        title: async () => 'Qlik Sense',
        goto: jest.fn(async (to) => {
            alive();
            url = to;
            browser.opened.push(to);
            server.onOpen?.(to);
            if ((!session() || server.replaceNext) && server.auth === 'windows') {
                server.replaceNext = false;
                jar.set(COOKIE, newSession(server.windowsUser));
            }
            onForm = !session();
            if (session() && server.german && server.now < server.fullUntil) {
                const payloadData = '{"method":"OnMaxParallelSessionsExceeded"}';
                hear({ response: { payloadData } });
            }
            const status = server.status ?? 200;
            return {
                ok: () => status < 400,
                status: () => status,
                statusText: () => '',
                url: () => to,
            };
        }),
        click: async () => alive(),
        keyboard: {
            type: async () => {
                server.typed += 1;
            },
        },
        waitForNavigation: async () => {
            jar.set(COOKIE, newSession(USER));
            onForm = false;
        },
        screenshot: async ({ path: file }) => {
            alive();
            browser.pictures.push(file);
        },
        $: async () => (onForm ? {} : null),
        $$: async () => [],
        waitForSelector: async () => {
            throw new Error('no hub menu');
        },
        evaluate: async (fn, first, second) => {
            alive();
            if (String(first).includes('alert-dialog-content')) {
                const mine = session();
                if (mine && mine.refused === undefined) {
                    mine.refused = server.now < server.fullUntil;
                }
                return mine?.refused || server.refuseAll
                    ? [
                          'An error occurred',
                          server.german
                              ? 'Zu viele Sitzungen sind gleichzeitig aktiv.'
                              : 'You cannot access Qlik Sense because you have too many sessions active in parallel.',
                      ]
                    : null;
            }
            if (first === '/qps/user' && typeof second === 'string') {
                // The logout that ends all of the user's sessions.
                server.calls.push('DELETE /qps/user');
                server.sessions.clear();
                return 204;
            }
            if (first === '/qps/user') {
                const [userDirectory, userId] = session()?.user.split('\\') ?? [];
                return userId
                    ? { session: 'active', userDirectory, userId }
                    : { session: 'inactive' };
            }
            return '';
        },
    };
};

jest.unstable_mockModule('../../browser/browser-launch.js', () => ({
    launchBrowserForApp: jest.fn(async (options, { appId, ambientAuthHost }) => {
        if (isInterrupted()) throw new Error('launched on a stopped run');
        const jar = new Map();
        const browser = {
            appId,
            ambientAuthHost,
            closed: false,
            opened: [],
            pictures: [],
            cookies: async () => {
                if (browser.closed) throw new Error('Target closed');
                return [...jar].map(([name, value]) => ({ name, value }));
            },
            setCookie: async (...cookies) => {
                cookies.forEach(({ name, value }) => jar.set(name, value));
            },
            newPage: async () => newPage(jar, browser),
        };
        registerInterruptAction(() => {
            browser.closed = true;
        });
        server.browsers.push(browser);
        return browser;
    }),
    closeBrowserQuietly: jest.fn(async (browser) => {
        if (browser) browser.closed = true;
    }),
}));

// The proxy API on 4243.
jest.unstable_mockModule('axios', () => ({
    default: jest.fn(async ({ method, url, data }) => {
        const { pathname } = new URL(url);
        server.calls.push(`${method.toUpperCase()} ${pathname}`);
        if (server.api) return server.api(method);
        if (method === 'post') {
            newSession(`${data.UserDirectory}\\${data.UserId}`, data.SessionId);
            return { status: 201, data: {} };
        }
        const id = decodeURIComponent(pathname.split('/').pop());
        return server.sessions.delete(id)
            ? { status: 200, data: {} }
            : { status: 404, data: 'No such session' };
    }),
}));
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: class {
        /**
         * Answers the lookup of the virtual proxy.
         *
         * @returns {Promise<object>} One proxy.
         */
        async Get() {
            return {
                statusCode: 200,
                body: [{ prefix: '', authenticationMethod: 0, sessionCookieHeaderName: COOKIE }],
            };
        }
    },
}));

const {
    isInterrupted,
    markInterrupted,
    registerInterruptAction,
    resetInterruptState,
    runInterruptActions,
} = await import('../../util/interrupt.js');
const { createQseowRunSession, MAX_SESSION_WAIT_MS } = await import('../qseow-run-session.js');
const { captureQseowOverviewAfter } = await import('../qseow-app-session.js');
const { resetQpsSessionApiState } = await import('../qseow-logout.js');
const { withTemporaryAppOwner } = await import('../../util/temporary-app-owner.js');
const { isAbortArtifact } = await import('../../util/abort-artifact.js');
const { QseowError } = await import('../../util/errors.js');

const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-run-session-test-'));
const certfile = path.join(certDir, 'client.pem');
const certkeyfile = path.join(certDir, 'client_key.pem');
fs.writeFileSync(certfile, 'test certificate');
fs.writeFileSync(certkeyfile, 'test key');

afterAll(() => {
    fs.rmSync(certDir, { recursive: true, force: true });
});

const FORM = {
    host: 'sense.example.com',
    secure: 'true',
    prefix: '',
    pagewait: 0,
    certfile,
    certkeyfile,
    logonuserdir: 'ACME',
    logonuserid: 'svc',
    logonpwd: 'secret',
    senseVersion: '2026-May',
};
const SKIP = { ...FORM, skipLogin: true, logonuserdir: undefined, logonuserid: undefined };
const SESSION = { ...FORM, loginMethod: 'session', logonpwd: undefined };

/** The three login methods, and how the server signs a browser in for each. */
const METHODS = [
    ['form', FORM, 'form'],
    ['skip', SKIP, 'windows'],
    ['session', SESSION, 'form'],
];

const OPEN = { imgDir: './img', loginPagePrefix: 'loginpage' };

/**
 * Stops the run the way the signal handler does.
 *
 * @returns {void}
 */
const stopRun = () => {
    markInterrupted('SIGINT');
    runInterruptActions();
};

/**
 * Opens an app and closes it again, as a run does.
 *
 * @param {object} run - The run session.
 * @param {string} appId - The app.
 *
 * @returns {Promise<object>} What `openApp` returned.
 */
const visit = async (run, appId) => {
    const opened = await run.openApp(appId, OPEN);
    await run.closeApp(opened);
    return opened;
};

const lines = (level) => logged.filter((line) => line.level === level).map(({ text }) => text);
const deletesById = () => server.calls.filter((call) => /^DELETE .*\/session\//.test(call));

beforeEach(() => {
    server = newServer();
    onMinute = undefined;
    logged.length = 0;
    jest.clearAllMocks();
    resetInterruptState();
    resetQpsSessionApiState();
});

describe.each(METHODS)(
    'one sign-in for the whole run, with login method %s',
    (_name, options, auth) => {
        beforeEach(() => {
            server.auth = auth;
        });

        test('three apps and their overview pictures: one sign-in, one session ended, none left', async () => {
            const run = createQseowRunSession(options);

            for (const appId of ['app-1', 'app-2', 'app-3']) {
                await visit(run, appId);
                await captureQseowOverviewAfter(appId, { imgDir: './img', runSession: run });
            }
            expect(server.sessions.size).toBe(1);
            await run.end();

            expect(server.signIns).toBe(1);
            expect(server.browsers).toHaveLength(6);
            expect(server.browsers.every((browser) => browser.closed)).toBe(true);
            expect(deletesById()).toHaveLength(1);
            expect(server.calls).not.toContain('DELETE /qps/user');
            expect(server.sessions.size).toBe(0);
            // Login pictures only for the app the sign-in happened at.
            const pictures = server.browsers.flatMap((browser) => browser.pictures);
            expect(pictures.filter((file) => file.includes('loginpage-'))).toEqual(
                expect.arrayContaining(['./img/qseow/app-1/loginpage-1.png'])
            );
            expect(pictures.some((file) => /app-[23]\/loginpage/.test(file))).toBe(false);
            expect(pictures.filter((file) => file.endsWith('overview-after.png'))).toHaveLength(3);
        });

        test('ending the run twice ends the session once', async () => {
            const run = createQseowRunSession(options);
            await visit(run, 'app-1');

            await run.end();
            await run.end();

            expect(deletesById()).toHaveLength(1);
        });

        test('an app that fails does not cost the next one a sign-in', async () => {
            const run = createQseowRunSession(options);
            await visit(run, 'app-1');

            server.status = 500;
            await expect(run.openApp('app-2', OPEN)).rejects.toThrow('HTTP 500');
            server.status = null;
            await visit(run, 'app-3');
            await run.end();

            expect(server.signIns).toBe(1);
            expect(server.browsers.every((browser) => browser.closed)).toBe(true);
            expect(server.sessions.size).toBe(0);
        });

        test('a stop ends the session at once, by its id, and nothing else', async () => {
            const run = createQseowRunSession(options);
            await run.openApp('app-1', OPEN);
            server.sessions.set('their-own', { user: USER });

            stopRun();
            // Before the run has unwound to its `finally`, which the watchdog may not let it reach.
            await new Promise((resolve) => {
                setImmediate(resolve);
            });
            expect([...server.sessions.keys()]).toEqual(['their-own']);
            await run.end();

            expect(deletesById()).toHaveLength(1);
            expect(server.browsers).toHaveLength(1);
            expect(lines('info').join('\n')).not.toContain('interrupted before');
        });

        test('never logs the session id', async () => {
            const run = createQseowRunSession(options);
            const opened = await run.openApp('app-1', OPEN);
            const [id] = server.sessions.keys();
            await run.closeApp(opened);
            server.sessions.clear();
            await visit(run, 'app-2');
            await run.end();

            expect(JSON.stringify(opened)).not.toContain(id);
            expect(logged.some(({ text }) => text.includes(id))).toBe(false);
        });
    }
);

describe('an app that cannot be opened with the session of the run (issue #1034)', () => {
    let imgDir;
    let run;
    const failedPictures = () =>
        server.browsers
            .flatMap((browser) => browser.pictures)
            .filter((file) => file.endsWith('-failed.png'));
    const said = () => lines('warn').filter((line) => line.includes('could not be opened'));
    const tooSlow = (to) => {
        if (to.endsWith('/app-2')) {
            throw Object.assign(new Error('Navigation timeout of 90000 ms exceeded'), {
                name: 'TimeoutError',
            });
        }
    };

    beforeEach(async () => {
        imgDir = fs.mkdtempSync(path.join(certDir, 'img-'));
        run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
    });

    test.each([
        [
            'loads too slowly',
            () => {
                server.onOpen = tooSlow;
            },
            '--browser-page-timeout sets the limit.',
            '(title "Qlik Sense")',
        ],
        [
            'answers HTTP 500',
            () => {
                server.status = 500;
            },
            'ended on HTTP 500',
            '(title "Qlik Sense", HTTP 500)',
        ],
    ])('one that %s: one line and one picture', async (_label, breakIt, message, facts) => {
        breakIt();
        const picture = `${imgDir}/qseow/app-2/overview-before-failed.png`;

        await expect(
            run.openApp('app-2', { imgDir, loginPagePrefix: 'loginpage' })
        ).rejects.toThrow(message);

        expect(said()).toEqual([
            `QSEOW APP: When the app could not be opened, the browser was on https://sense.example.com/sense/app/app-2 ${facts}. Saved a picture of it: ${picture}`,
        ]);
        expect(failedPictures()).toEqual([picture]);
        expect(server.signIns).toBe(1);
    });

    test('a session that is gone is not a failure: no line and no picture', async () => {
        server.sessions.clear();

        await run.closeApp(await run.openApp('app-2', { imgDir, loginPagePrefix: 'loginpage' }));

        expect(server.signIns).toBe(2);
        expect(said()).toEqual([]);
        expect(failedPictures()).toEqual([]);
    });

    test('the overview afterwards has a picture of its own, and leaves the first alone', async () => {
        const dir = `${imgDir}/qseow/app-2`;
        const before = `${dir}/overview-before-failed.png`;
        const after = `${dir}/overview-after-failed.png`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(before, 'an earlier run');
        fs.writeFileSync(after, 'an earlier run');

        // Opened for its sheets: both are from an earlier run, also if this one gets no further.
        await run.closeApp(await run.openApp('app-2', { imgDir, loginPagePrefix: 'loginpage' }));
        expect(fs.readdirSync(dir)).toEqual([]);

        fs.writeFileSync(before, 'this run');
        server.onOpen = tooSlow;
        await expect(
            captureQseowOverviewAfter('app-2', { imgDir, runSession: run })
        ).rejects.toThrow('Navigation timeout');

        expect(failedPictures()).toEqual([after]);
        expect(fs.readFileSync(before, 'utf8')).toBe('this run');
    });
});

describe('nothing to end', () => {
    test('a run that opened no app does nothing at the end', async () => {
        await createQseowRunSession(FORM).end();

        expect(server.browsers).toHaveLength(0);
        expect(server.calls).toEqual([]);
        expect(logged).toEqual([]);
    });

    test('a sign-in that fails half-way ends the session it may have made, by its id', async () => {
        const run = createQseowRunSession(SKIP);
        server.auth = 'windows';
        server.status = 500;

        await expect(run.openApp('app-1', OPEN)).rejects.toThrow('HTTP 500');

        expect(server.signIns).toBe(1);
        expect(server.sessions.size).toBe(0);
        expect(server.calls).not.toContain('DELETE /qps/user');

        // And the next app tries again.
        server.status = null;
        await visit(run, 'app-2');
        expect(server.signIns).toBe(2);
    });
});

describe('who the run is signed in as', () => {
    test('is said once per run, not once per app', async () => {
        server.auth = 'windows';
        const run = createQseowRunSession(SKIP);
        await visit(run, 'app-1');
        await visit(run, 'app-2');

        const said = lines('info').filter((line) => line.startsWith('Login skipped'));
        expect(said).toEqual([
            'Login skipped (--skip-login or --login-method skip): the virtual proxy signed the browser in as ACME\\svc',
        ]);
    });
});

describe('a session that is gone when the next app is opened', () => {
    test.each(METHODS.slice(0, 1).concat(METHODS.slice(2)))(
        'with login method %s, the run signs in once more and goes on with that',
        async (_name, options, auth) => {
            server.auth = auth;
            const run = createQseowRunSession(options);
            await visit(run, 'app-1');
            server.sessions.clear();

            await visit(run, 'app-2');
            await visit(run, 'app-3');
            await run.end();

            expect(server.signIns).toBe(2);
            expect(server.sessions.size).toBe(0);
            expect(
                lines('info').filter((line) => line.includes('can no longer be used'))
            ).toHaveLength(1);
        }
    );

    test('with skip, the session Windows authentication put in its place is taken over', async () => {
        server.auth = 'windows';
        const run = createQseowRunSession(SKIP);
        await visit(run, 'app-1');
        server.sessions.clear();

        await visit(run, 'app-2');
        await visit(run, 'app-3');
        await run.end();

        expect(server.signIns).toBe(2);
        expect(server.sessions.size).toBe(0);
    });

    test('a session the proxy replaced while it was still there is ended with the run', async () => {
        server.auth = 'windows';
        const run = createQseowRunSession(SKIP);
        await visit(run, 'app-1');
        const [first] = server.sessions.keys();
        server.replaceNext = true;

        await visit(run, 'app-2');
        const second = [...server.sessions.keys()].at(-1);
        await visit(run, 'app-3');
        expect(server.sessions.size).toBe(2);
        await run.end();

        expect(server.signIns).toBe(2);
        expect(deletesById().sort()).toEqual([
            `DELETE /qps/session/${first}`,
            `DELETE /qps/session/${second}`,
        ]);
        expect(server.sessions.size).toBe(0);
    });

    test('a session the proxy replaces between two sheets is the one the run goes on with', async () => {
        server.auth = 'windows';
        const run = createQseowRunSession(SKIP);
        const opened = await run.openApp('app-1', OPEN);
        server.sessions.clear();
        await opened.page.goto(`${opened.appUrl}/sheet/2`);
        await run.closeApp(opened);

        await visit(run, 'app-2');
        await run.end();

        expect(server.signIns).toBe(2);
        expect(server.sessions.size).toBe(0);
    });

    test('with session, a proxy that signs in another user instead does not get to keep it', async () => {
        const run = createQseowRunSession(SESSION);
        await visit(run, 'app-1');
        server.sessions.clear();
        server.auth = 'windows';
        server.windowsUser = 'CORP\\machine';

        await visit(run, 'app-2');

        // The other user's session is ended, and the run is the logon user again.
        expect([...server.sessions.values()].map(({ user }) => user)).toEqual([USER]);
        await run.end();
        expect(server.sessions.size).toBe(0);
    });

    test('a wrong guess: a session that was only turned away is ended before it is replaced', async () => {
        const run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
        const [first] = server.sessions.keys();
        server.status = 403;
        server.onOpen = () => {
            // Turned away once.
            if (server.browsers.length > 2) server.status = null;
        };

        await visit(run, 'app-2');

        expect(server.signIns).toBe(2);
        expect(server.sessions.has(first)).toBe(false);
        expect(server.calls).toEqual([`DELETE /qps/session/${first}`]);
    });

    test('is left alone, with a verbose line, when it cannot be ended by its id', async () => {
        const run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
        server.status = 403;
        server.onOpen = () => {
            if (server.browsers.length > 2) server.status = null;
        };
        server.api = () => ({ status: 500, data: 'no' });

        await visit(run, 'app-2');

        expect(server.calls).not.toContain('DELETE /qps/user');
        expect(lines('verbose').join('\n')).toContain('left for Qlik Sense to time out');
        expect(lines('warn')).toEqual([]);
    });

    test.each([
        ['the login form', () => {}],
        [
            'Windows authentication',
            () => {
                throw new Error('net::ERR_INVALID_AUTH_CREDENTIALS at the proxy');
            },
        ],
    ])('a stop while an app is opened does not start another sign-in (%s)', async (_name, then) => {
        const run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
        server.onOpen = () => {
            markInterrupted('SIGINT');
            server.sessions.clear();
            then();
        };

        const err = await run.openApp('app-2', OPEN).catch((e) => e);

        expect(isAbortArtifact(err)).toBe(true);
        expect(server.signIns).toBe(1);
        expect(lines('info').join('\n')).not.toContain('Signing in again');
    });
});

describe('too many sessions', () => {
    const minutes = (n) => n * 60000;

    test.each(METHODS)(
        'with login method %s, a refused sign-in is ended, tried again, and succeeds later',
        async (_name, options, auth) => {
            server.auth = auth;
            server.fullUntil = minutes(3);
            const run = createQseowRunSession(options);

            const opened = await visit(run, 'app-1');
            await visit(run, 'app-2');
            await run.end();

            expect(opened.refused).toBe(false);
            expect(server.minutes).toBe(3);
            expect(server.signIns).toBe(4);
            expect(server.sessions.size).toBe(0);
            // Refused sessions are only ever ended by their id.
            expect(deletesById()).toHaveLength(4);
            expect(server.calls).not.toContain('DELETE /qps/user');
            const [first, ...later] = lines('warn');
            expect(first).toContain('too many sessions active in parallel');
            expect(first).toContain('Trying again in 60 seconds, for up to 7 minutes in all');
            expect(later).toHaveLength(2);
            expect(lines('info').join('\n')).toContain('after a wait of 3 minutes');
        }
    );

    test('is recognised when Qlik Sense says it in another language', async () => {
        server.german = true;
        server.auth = 'windows';
        server.fullUntil = minutes(2);
        const run = createQseowRunSession(SKIP);

        const opened = await visit(run, 'app-1');
        await run.end();

        expect(opened.refused).toBe(false);
        expect(server.minutes).toBe(2);
        expect(server.signIns).toBe(3);
    });

    test('a session that is refused only at a later app is replaced the same way', async () => {
        // --change-app-owner with skip signs in on the hub, where nothing is refused. The first
        // app is then the first place that is.
        server.auth = 'windows';
        server.fullUntil = minutes(1);
        const run = createQseowRunSession(SKIP);
        await expect(run.readBrowserUser()).resolves.toEqual({
            userDirectory: 'ACME',
            userId: 'svc',
        });
        const [first] = server.sessions.keys();

        const opened = await visit(run, 'app-1');

        expect(opened.refused).toBe(false);
        expect(server.minutes).toBe(1);
        expect(server.signIns).toBe(2);
        expect(server.sessions.has(first)).toBe(false);
    });

    test('gives up after seven minutes, hands the app over as it is, and tries later apps once', async () => {
        server.fullUntil = Infinity;
        const run = createQseowRunSession(FORM);

        const first = await visit(run, 'app-1');

        expect(first.refused).toBe(true);
        expect(server.minutes * 60000).toBe(MAX_SESSION_WAIT_MS);
        expect(server.signIns).toBe(8);
        expect(lines('warn').at(-1)).toContain('does not wait any longer');
        // The refused session is not kept for the next app.
        expect(server.sessions.size).toBe(0);

        const second = await visit(run, 'app-2');

        expect(second.refused).toBe(true);
        expect(server.minutes).toBe(7);
        expect(server.signIns).toBe(9);

        server.fullUntil = 0;
        expect((await visit(run, 'app-3')).refused).toBe(false);
        await run.end();
        expect(server.sessions.size).toBe(0);
    });

    test('is not waited for by the overview picture, and does not cost the next app its session', async () => {
        const run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
        server.refuseAll = true;

        await expect(
            captureQseowOverviewAfter('app-1', { imgDir: './img', runSession: run })
        ).rejects.toThrow('too many sessions active in parallel');

        expect(server.minutes).toBe(0);
        expect(server.sessions.size).toBe(0);
        server.refuseAll = false;
        expect((await visit(run, 'app-2')).refused).toBe(false);
    });

    test('any other error dialog is not waited for', async () => {
        const run = createQseowRunSession(FORM);
        const opened = await run.openApp('app-1', OPEN);

        expect(opened.refused).toBe(false);
        expect(server.minutes).toBe(0);
    });

    test('a stop works during the wait, and gives the app back to its owner', async () => {
        server.fullUntil = Infinity;
        const run = createQseowRunSession(FORM);
        const anna = { id: 'anna', label: 'ACME\\anna' };
        const svc = { id: 'svc', label: USER };
        let owner = anna;
        const owners = {
            inspect: async () => ({ appName: 'Sales', owner, keepReason: null }),
            currentOwnerId: async () => owner.id,
            change: async (_appId, to) => {
                owner = to;
            },
            manualFix: () => 'fix it by hand',
        };
        const ownerDuringWait = [];
        onMinute = (n) => {
            ownerDuringWait.push(owner.id);
            if (n === 2) stopRun();
        };

        const err = await withTemporaryAppOwner(
            {
                appId: 'app-1',
                owners,
                target: svc,
                waitSeconds: 0,
                report: null,
                logPrefix: 'TEST',
                ErrorClass: QseowError,
            },
            () => visit(run, 'app-1')
        ).catch((e) => e);
        await run.end();

        expect(isAbortArtifact(err)).toBe(true);
        expect(ownerDuringWait).toEqual(['svc', 'svc']);
        expect(owner).toBe(anna);
        expect(server.minutes).toBe(2);
        expect(server.sessions.size).toBe(0);
    });
});

describe('when the session cannot be ended by its id', () => {
    const refusingConnections = () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    };

    test.each(METHODS.slice(0, 2))(
        'with login method %s, one more browser signs out with the cookies, without signing in',
        async (_name, options, auth) => {
            server.auth = auth;
            const run = createQseowRunSession(options);
            await visit(run, 'app-1');
            await visit(run, 'app-2');
            server.api = refusingConnections;

            await run.end();

            expect(server.signIns).toBe(1);
            expect(server.browsers).toHaveLength(3);
            const last = server.browsers.at(-1);
            expect(last.opened).toEqual(['https://sense.example.com/hub']);
            expect(last.ambientAuthHost).toBeUndefined();
            expect(last.closed).toBe(true);
            expect(server.calls.at(-1)).toBe('DELETE /qps/user');
            expect(server.sessions.size).toBe(0);
            expect(lines('info').join('\n')).toContain(
                'signs the logon user out of their other Qlik Sense sessions'
            );
        }
    );

    test.each([
        ['an HTTP 500', () => ({ status: 500, data: 'Internal error' })],
        ['a network error', refusingConnections],
    ])('a session BSI made is left there, with a warning, on %s', async (_label, api) => {
        const run = createQseowRunSession(SESSION);
        await visit(run, 'app-1');
        server.sessions.set('their-own', { user: USER });
        server.api = api;

        await run.end();

        expect(server.browsers).toHaveLength(1);
        expect(server.calls).not.toContain('DELETE /qps/user');
        expect(server.sessions.has('their-own')).toBe(true);
        expect(lines('warn').join('\n')).toContain('It stays until Qlik Sense times it out');
    });

    test('on a stopped run it is left there: one line, and no browser', async () => {
        const run = createQseowRunSession(FORM);
        await run.openApp('app-1', OPEN);
        server.api = refusingConnections;

        stopRun();
        await run.end();

        expect(server.browsers).toHaveLength(1);
        expect(lines('info').at(-1)).toContain('Qlik Sense will release it when it times out');
        expect(lines('warn')).toEqual([]);
    });

    test('a browser that cannot be used for it is a warning, and nothing worse', async () => {
        const run = createQseowRunSession(FORM);
        await visit(run, 'app-1');
        server.api = refusingConnections;
        server.onOpen = () => {
            throw new Error('net::ERR_CONNECTION_REFUSED');
        };

        await expect(run.end()).resolves.toBeUndefined();

        expect(lines('warn').join('\n')).toContain('Could not log the browser session out');
        expect(server.browsers.at(-1).closed).toBe(true);
    });
});

describe('readBrowserUser, for --change-app-owner with --skip-login', () => {
    beforeEach(() => {
        server.auth = 'windows';
    });

    test('is the sign-in of the run: the apps use the session it made', async () => {
        const run = createQseowRunSession(SKIP);

        await run.readBrowserUser();
        await visit(run, 'app-1');
        await visit(run, 'app-2');
        await run.end();

        expect(server.signIns).toBe(1);
        expect(server.sessions.size).toBe(0);
        // Windows authentication is offered to the Sense host only, here as for an app.
        expect(server.browsers[0].ambientAuthHost).toBe('sense.example.com');
        expect(lines('info').filter((line) => line.startsWith('Login skipped'))).toHaveLength(1);
    });

    test('ends the session when the proxy does not say who signed in', async () => {
        server.windowsUser = 'NOBODY';
        const run = createQseowRunSession(SKIP);

        await expect(run.readBrowserUser()).rejects.toThrow('cannot tell which account');

        expect(server.sessions.size).toBe(0);
        expect(server.browsers[0].closed).toBe(true);
    });

    test.each(['auto', '2030-Nov', undefined])(
        'refuses %p before it opens a browser: there are no selectors to sign out with',
        async (senseVersion) => {
            await expect(
                createQseowRunSession({ ...SKIP, senseVersion }).readBrowserUser()
            ).rejects.toThrow(`Invalid QSEoW Sense version specified: ${senseVersion}`);
            expect(server.browsers).toHaveLength(0);
        }
    );
});

test('removes login pictures an earlier run left in an app folder', async () => {
    const folder = path.join(certDir, 'qseow', 'app-2');
    fs.mkdirSync(folder, { recursive: true });
    for (const name of ['loginpage-1.png', 'loginpage-2.png', 'overview-before.png']) {
        fs.writeFileSync(path.join(folder, name), 'from an earlier run');
    }
    const run = createQseowRunSession(FORM);
    await visit(run, 'app-1');

    await run.openApp('app-2', { ...OPEN, imgDir: certDir });

    expect(fs.readdirSync(folder)).toEqual(['overview-before.png']);
});
