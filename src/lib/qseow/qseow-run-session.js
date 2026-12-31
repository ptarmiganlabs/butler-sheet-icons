import { logger, sleep } from '../../globals.js';
import { launchBrowserForApp, closeBrowserQuietly } from '../browser/browser-launch.js';
import { QseowError } from '../util/errors.js';
import { describeWithCauses } from '../util/log-error.js';
import { isInterrupted, registerInterruptAction } from '../util/interrupt.js';
import { activeLiveView } from '../util/run-live.js';
import { removeStaleImage } from '../util/image-dir.js';
import { isRefusedForTooManySessions } from '../util/sense-error-dialog.js';
import { getQseowHubSelectors } from './qseow-selectors.js';
import { findQpsSessionCookie } from './qseow-qps-session.js';
import { QSEOW_SESSION_LOGIN_METHOD } from './qseow-session-login.js';
import {
    QSEOW_FALLBACK_LOGOUT_CONSEQUENCE,
    QSEOW_SESSION_END,
    buildQseowLogoutOptions,
    endQseowSessionById,
    qseowLogoutQuietly,
} from './qseow-logout.js';
import {
    ambientAuthHostFor,
    buildQseowAppUrls,
    openQseowAppOverviewPage,
    openQseowAppWithSession,
    qseowPageTimeout,
    readQseowSessionUser,
    signInOnQseowHub,
} from './qseow-app-session.js';

/**
 * The one Qlik Sense session of a `qseow create-sheet-thumbnails` run (issue #1312).
 *
 * Qlik Sense lets a user take five places within about six minutes, and refuses the sixth with "You
 * cannot access Qlik Sense because you have too many sessions active in parallel". Signing out does
 * not give a place back; only time does. A run that signed in for every app, and once more for every
 * overview picture, ran into that at its third app.
 *
 * So a run signs in once. Every app still gets a browser of its own, because a browser that crashes
 * or hangs should cost one app and not the run. What is carried from one browser to the next is the
 * session: the cookies the sign-in left behind, held here and set in each new browser before it opens
 * anything. The session is ended once, when the run is over.
 *
 * Two things can happen to it on the way, both noticed when an app is opened:
 *
 * - **It is gone.** Somebody signed the user out in the hub, or the proxy service restarted. The run
 *   signs in once more, in a clean browser, and goes on.
 * - **It is refused**, because the user has too many sessions. That passes by itself, so the run ends
 *   the refused session, waits a minute and signs in again, for at most
 *   {@link MAX_SESSION_WAIT_MS} in a run.
 *
 * The cookies are the session: anyone holding them is signed in as the user. They stay in the closure
 * below, and neither they nor the session id are ever logged.
 */

/** How long to wait between two sign-ins while Qlik Sense says there are too many sessions. */
export const SESSION_RETRY_MS = 60 * 1000;

/**
 * How long a run waits for a free session, over all of its apps.
 *
 * A place is free again six minutes after it was taken, so seven is enough for the oldest one even if
 * it was taken the moment before this run started.
 */
export const MAX_SESSION_WAIT_MS = 7 * 60 * 1000;

/** How long ending a session may take on an interrupted run, inside the shutdown watchdog. */
const INTERRUPTED_END_TIMEOUT_MS = 5000;

const MINUTE_MS = 60 * 1000;

/**
 * Says how many minutes that is.
 *
 * @param {number} ms - Milliseconds, a whole number of minutes.
 *
 * @returns {string} E.g. `1 minute` or `7 minutes`.
 */
const inMinutes = (ms) => `${ms / MINUTE_MS} minute${ms === MINUTE_MS ? '' : 's'}`;

/**
 * Makes the holder of a run's session. Nothing is opened until an app is.
 *
 * @param {object} options - The run's command options, the same object for the whole run.
 *
 * @returns {{
 *     openApp: (appId: string, params: object) => Promise<object>,
 *     closeApp: (opened: object) => Promise<void>,
 *     readBrowserUser: () => Promise<{userDirectory: string, userId: string}>,
 *     end: () => Promise<void>
 * }} See each function. `end()` belongs in a `finally`: it never throws, and it does nothing when
 *     there is no session.
 */
export const createQseowRunSession = (options) => {
    const pageTimeout = qseowPageTimeout(options);
    const madeByBsi = options.loginMethod === QSEOW_SESSION_LOGIN_METHOD;

    /** The session the next app is opened with, or null when the next app has to sign in. */
    let current = null;

    /** Sessions the proxy put another one in the place of, still to be ended. */
    const superseded = [];

    let waitedMs = 0;

    /**
     * Launches a browser for one page of the run.
     *
     * @param {string} appId - App the browser is for, or what else it is for.
     * @param {object} [how] - What differs from a browser an app is opened in.
     * @param {string} [how.appLabel] - What to call it in an error message.
     * @param {boolean} [how.maySignIn] - Whether the browser may answer Windows authentication.
     *
     * @returns {Promise<object>} The browser.
     */
    const launch = (appId, { appLabel = 'QSEoW app', maySignIn = true } = {}) =>
        launchBrowserForApp(options, {
            appId,
            logPrefix: 'QSEOW',
            appLabel,
            ErrorClass: QseowError,
            ambientAuthHost: maySignIn ? ambientAuthHostFor(options) : undefined,
        });

    /**
     * Ends a session by its id, and leaves it alone when that is not possible.
     *
     * @param {string} id - The session id.
     * @param {string} [consequence] - See `endQseowSessionById`.
     *
     * @returns {Promise<boolean>} `true` when the session is known to be gone.
     */
    const endById = async (id, consequence) =>
        (await endQseowSessionById(options, id, {
            consequence,
            ...(isInterrupted() ? { timeoutMs: INTERRUPTED_END_TIMEOUT_MS } : {}),
        })) !== QSEOW_SESSION_END.FAILED;

    /**
     * Puts a signed-in session in this run's hands.
     *
     * From here on a stop ends it at once, from Node: by the time the run has unwound, the shutdown
     * watchdog may have ended the process, and the browser is closed already.
     *
     * @param {object[]} cookies - The browser's cookies.
     * @param {object} facts - What is known about the session.
     * @param {object} [facts.qpsSession] - With `--login-method session`, its handle, which registers
     *     for a stop itself.
     * @param {string} [facts.user] - `DIRECTORY\userid` it belongs to, when the proxy said so.
     * @param {string} [facts.signedInAs] - Who that is, for the live view.
     * @param {string} [facts.notice] - What to log about the sign-in, once an app is open.
     * @param {boolean} [facts.announced] - Whether both have been said already.
     *
     * @returns {object} The session. Its `end(consequence)` ends it by its id, once, never throws, and
     *     resolves `true` when it is known to be gone.
     */
    const hold = (cookies, { qpsSession, announced = false, ...facts }) => {
        const cookieName = qpsSession?.cookieName;
        const id = sessionIdIn(cookies, cookieName);
        let ending = null;
        let unregister = () => {};

        const end = (consequence) => {
            if (!ending) {
                unregister();
                if (qpsSession) {
                    ending = qpsSession.end();
                } else if (id) {
                    ending = endById(id, consequence);
                } else {
                    logger.verbose(
                        `QSEOW: Could not tell which browser cookie holds this run's Qlik Sense session, so it cannot be ended by its id.`
                    );
                    ending = Promise.resolve(false);
                }
            }
            return ending;
        };

        if (!qpsSession) {
            unregister = registerInterruptAction(() => end());
        }

        return { cookies, cookieName, id, announced, end, ...facts };
    };

    /**
     * Finds the session id in a browser's cookies.
     *
     * @param {object[]} cookies - The cookies.
     * @param {string} [cookieName] - The session cookie's name, when BSI set it itself.
     *
     * @returns {string|undefined} The id, or undefined when no cookie can be told to hold it.
     */
    const sessionIdIn = (cookies, cookieName) =>
        (cookieName
            ? cookies.find((cookie) => cookie.name === cookieName)
            : findQpsSessionCookie(cookies, options.prefix)
        )?.value;

    /**
     * Lets go of the current session, so that the next app signs in, and ends it by its id.
     *
     * Only by its id. The other ways to sign out end every session the user has, and this is the middle
     * of a run.
     *
     * @returns {Promise<void>} Resolves when it has been ended or left alone.
     */
    const dropCurrent = async () => {
        const dropped = current;
        current = null;
        await dropped?.end();
    };

    /**
     * Ends a session that a browser has, but this run does not hold: one from a sign-in that failed
     * half-way, or one the proxy made for an app the run opened with another session.
     *
     * @param {object} browser - The browser, still open.
     *
     * @returns {Promise<void>} Always resolves.
     */
    const endStraySession = async (browser) => {
        try {
            const id = sessionIdIn(await browser.cookies());
            if (id && id !== current?.id) {
                await endById(id);
            }
        } catch (err) {
            // Most often a browser that a stop has closed already.
            logger.verbose(
                `QSEOW: Could not look for a Qlik Sense session to end: ${describeWithCauses(err)}`
            );
        }
    };

    /**
     * Keeps up with the cookies of a browser that opened an app with the current session.
     *
     * A proxy using Windows authentication gives the browser a new session, without a word, when it
     * does not know the one it carries. That one is then the run's, and the one to end.
     *
     * @param {object} browser - The browser.
     *
     * @returns {Promise<void>} Always resolves.
     */
    const followSession = async (browser) => {
        let cookies;
        try {
            cookies = await browser.cookies();
        } catch (err) {
            logger.debug(`QSEOW: Could not read the browser's cookies: ${describeWithCauses(err)}`);
            return;
        }

        const id = sessionIdIn(cookies, current.cookieName);
        if (!id) {
            return;
        }
        if (id === current.id) {
            current.cookies = cookies;
            return;
        }

        logger.verbose(
            'QSEOW: The virtual proxy gave the browser a new Qlik Sense session. The rest of the run uses that one.'
        );
        const { user, signedInAs, notice, announced } = current;
        superseded.push(current);
        current = hold(cookies, { user, signedInAs, notice, announced });
    };

    /**
     * Opens an app with the session the run has.
     *
     * @param {string} appId - Qlik Sense app id.
     * @param {object} params - Where a picture goes if the app cannot be opened.
     * @param {string} params.imgDir - Root image directory.
     * @param {string} params.loginPagePrefix - See `openApp`.
     *
     * @returns {Promise<object|null>} The opened app, or null when the session was gone. It has been let
     *     go of by then.
     */
    const openWithCurrentSession = async (appId, { imgDir, loginPagePrefix }) => {
        const browser = await launch(appId);
        activeLiveView()?.appPhase('opening');

        let opened;
        try {
            opened = await openQseowAppWithSession(browser, options, appId, {
                imgDir,
                loginPagePrefix,
                pageTimeout,
                cookies: current.cookies,
                expectedUser: current.user,
            });
            if (opened.goneBecause) {
                // A stop ends the session at once, so on a stopped run it is gone because of that.
                // `sleep` rejects then, which says so.
                await sleep(0);
            }
        } catch (err) {
            await closeBrowserQuietly(browser, 'QSEOW');
            throw err;
        }

        if (!opened.goneBecause) {
            await followSession(browser);
            return { browser, ...opened };
        }

        logger.info(
            `QSEOW: This run's Qlik Sense session can no longer be used: ${opened.goneBecause}. Signing in again.`
        );
        await endStraySession(browser);
        // Ended although it is taken to be gone: that can be a wrong guess.
        await dropCurrent();
        await closeBrowserQuietly(browser, 'QSEOW');

        return null;
    };

    /**
     * Finds out what to say about a sign-in, by login method.
     *
     * With `--skip-login` the identity is Windows authentication's choice, not an option's, and section
     * access means it decides what the thumbnails show - so it is read from the proxy and stated.
     *
     * @param {object} opened - What `openQseowAppOverviewPage` returned.
     *
     * @returns {Promise<{user?: string, signedInAs: string, notice?: string}>} See `hold`.
     */
    const describeSignIn = async (opened) => {
        const { page, qpsUserPath, loginSkipped, qpsSession, sessionUser } = opened;

        if (qpsSession) {
            return {
                user: sessionUser,
                signedInAs: `${sessionUser} (session)`,
                notice: `Signed the browser in as ${sessionUser} through a Qlik Sense proxy session (--login-method session)`,
            };
        }

        return loginSkipped
            ? describeSkippedLogin(await readQseowSessionUser(page, qpsUserPath))
            : { signedInAs: `${options.logonuserdir}\\${options.logonuserid}` };
    };

    /**
     * What to say when the virtual proxy signed the browser in by itself.
     *
     * `--login-method skip` sets the same `skipLogin`, and nothing downstream can tell which was given,
     * so both are named - as the run card does.
     *
     * @param {string|null} user - `DIRECTORY\userid`, when the proxy said.
     *
     * @returns {{user?: string, signedInAs: string, notice: string}} See `hold`.
     */
    const describeSkippedLogin = (user) => ({
        user: user ?? undefined,
        signedInAs: user ? `${user} (login skipped)` : 'Windows authentication (login skipped)',
        notice:
            'Login skipped (--skip-login or --login-method skip): the virtual proxy signed the browser in' +
            (user ? ` as ${user}` : ''),
    });

    /**
     * Signs in while opening an app, and keeps the session for the rest of the run.
     *
     * @param {string} appId - Qlik Sense app id.
     * @param {object} params - Where the login screenshots go.
     * @param {string} params.imgDir - Root image directory.
     * @param {string} params.loginPagePrefix - Basename stem for them.
     *
     * @returns {Promise<object>} The opened app.
     */
    const signIn = async (appId, { imgDir, loginPagePrefix }) => {
        const browser = await launch(appId);

        // The live `signed in` row (issue #1075) is bound to the real login below: it begins here and
        // resolves only once the post-login navigation has settled and Qlik Sense has let the browser
        // in.
        activeLiveView()?.beginStep('signed in');
        activeLiveView()?.appPhase('signin');

        try {
            const opened = await openQseowAppOverviewPage(browser, options, appId, {
                imgDir,
                pageTimeout,
                loginPagePrefix,
            });
            const { page, appUrl, hubUrl, qpsUserPath, qpsSession } = opened;

            try {
                const facts = await describeSignIn(opened);
                current = hold(await browser.cookies(), { qpsSession, ...facts });
            } catch (err) {
                await qpsSession?.end();
                throw err;
            }

            return { browser, page, appUrl, hubUrl, qpsUserPath };
        } catch (err) {
            // A session BSI made has been ended by now, by the code that made it.
            if (!madeByBsi) {
                await endStraySession(browser);
            }
            await closeBrowserQuietly(browser, 'QSEOW');
            throw err;
        }
    };

    /**
     * Says who the run is signed in as, once per sign-in.
     *
     * @returns {void}
     */
    const announceSignIn = () => {
        if (current.announced) {
            return;
        }
        current.announced = true;

        if (current.notice) {
            logger.info(current.notice);
        }
        activeLiveView()?.stepDone('signed in', current.signedInAs);
    };

    /**
     * Waits a while for one of the user's sessions to count no longer.
     *
     * @returns {Promise<void>} Resolves when it is time to try again.
     *
     * @throws {Error} An `AbortError` as soon as the run is stopped.
     */
    const waitForFreeSession = async () => {
        const seconds = SESSION_RETRY_MS / 1000;
        logger.warn(
            waitedMs === 0
                ? `QSEOW: Qlik Sense refused to open the app: this user has too many sessions active in parallel. Qlik Sense allows five sign-ins within about six minutes. Trying again in ${seconds} seconds, for up to ${inMinutes(MAX_SESSION_WAIT_MS)} in all.`
                : `QSEOW: Still too many sessions active in parallel. Trying again in ${seconds} seconds. This run has waited ${inMinutes(waitedMs)} of at most ${inMinutes(MAX_SESSION_WAIT_MS)}.`
        );

        await sleep(SESSION_RETRY_MS);
        waitedMs += SESSION_RETRY_MS;
    };

    /**
     * Opens an app, signed in, in a browser of its own.
     *
     * With the run's session when there is one, else by signing in. When Qlik Sense says that the user
     * has too many sessions, it waits and tries again. If that does not help, the app is handed over as
     * it is, with the message on the page: the caller takes its picture of it and fails the app with
     * what Qlik Sense wrote, as for any other error dialog.
     *
     * @param {string} appId - Qlik Sense app id.
     * @param {object} params - How to open it.
     * @param {string} params.imgDir - Root image directory.
     * @param {string} params.loginPagePrefix - Basename stem for the login screenshots, which are only
     *     taken where a sign-in happens. It also tells whether the app is opened for its sheets or for
     *     the overview afterwards, which have a picture each when that fails.
     * @param {boolean} [params.waitForSession] - Whether the app is worth waiting for a free session.
     *
     * @returns {Promise<{browser: object, page: object, appUrl: string, hubUrl: string, qpsUserPath: string, refused: boolean}>}
     *     The opened app, for the caller to hand to `closeApp` on every way out.
     */
    const openApp = async (appId, { imgDir, loginPagePrefix, waitForSession = true }) => {
        // An earlier run may have signed in here. Its screenshots would read as this run's.
        for (const n of [1, 2]) {
            removeStaleImage(`${imgDir}/qseow/${appId}/${loginPagePrefix}-${n}.png`);
        }

        const waitedBefore = waitedMs;

        for (;;) {
            const opened =
                (current && (await openWithCurrentSession(appId, { imgDir, loginPagePrefix }))) ??
                (await signIn(appId, { imgDir, loginPagePrefix }));

            opened.refused = await isRefusedForTooManySessions(opened.page, logger);

            if (!opened.refused || !waitForSession || waitedMs >= MAX_SESSION_WAIT_MS) {
                if (opened.refused && waitForSession) {
                    logger.warn(
                        `QSEOW: Still too many sessions active in parallel. This run has waited ${inMinutes(MAX_SESSION_WAIT_MS)} and does not wait any longer.`
                    );
                } else if (!opened.refused && waitedMs > waitedBefore) {
                    logger.info(
                        `QSEOW: Qlik Sense let the browser in after a wait of ${inMinutes(waitedMs - waitedBefore)}.`
                    );
                }
                announceSignIn();
                return opened;
            }

            await closeApp(opened);
            await waitForFreeSession();
        }
    };

    /**
     * Closes an app's browser. The session stays, for the next app - unless Qlik Sense refused it.
     *
     * The proxy can have replaced the session between two sheets as well as when the app was opened, so
     * the browser's cookies are read once more while it is still there.
     *
     * @param {object} opened - What `openApp` returned.
     *
     * @returns {Promise<void>} Always resolves.
     */
    const closeApp = async (opened) => {
        if (opened.refused) {
            await dropCurrent();
        } else {
            await followSession(opened.browser);
        }
        await closeBrowserQuietly(opened.browser, 'QSEOW');
    };

    /**
     * Signs in before the first app, to learn which account the virtual proxy signs the browser in as.
     * See `signInOnQseowHub`. The apps are then opened with the same session.
     *
     * @returns {Promise<{userDirectory: string, userId: string}>} The account.
     *
     * @throws {QseowError} When the browser cannot sign in, or the proxy does not say who it signed in.
     */
    const readBrowserUser = async () => {
        // Checked before a browser is opened: there would be no selectors to sign out with.
        if (!getQseowHubSelectors(options.senseVersion)) {
            throw new QseowError(`Invalid QSEoW Sense version specified: ${options.senseVersion}`);
        }

        const browser = await launch('to learn who the browser signs in as', {
            appLabel: '--change-app-owner',
        });

        try {
            const user = await signInOnQseowHub(browser, options);
            current = hold(
                await browser.cookies(),
                describeSkippedLogin(`${user.userDirectory}\\${user.userId}`)
            );
            return user;
        } catch (err) {
            await endStraySession(browser);
            throw err;
        } finally {
            await closeBrowserQuietly(browser, 'QSEOW');
        }
    };

    /**
     * Signs out through a browser, when the session could not be ended by its id: the logout of
     * `qseow-logout.js`, which also ends the user's other sessions on this virtual proxy.
     *
     * @param {object[]} cookies - The session's cookies.
     *
     * @returns {Promise<void>} Always resolves.
     */
    const signOutThroughBrowser = async (cookies) => {
        let browser;
        try {
            // No Windows authentication: a browser whose session is gone already should not sign in
            // again just to sign out.
            browser = await launch('to sign out', {
                appLabel: 'the end of the run',
                maySignIn: false,
            });
            await browser.setCookie(...cookies);

            const { hubUrl } = buildQseowAppUrls(options, '');
            const { userMenuButton, legacyLogoutButton } = getQseowHubSelectors(
                options.senseVersion
            );
            const page = await browser.newPage();
            await page.setDefaultTimeout(pageTimeout);
            await page.goto(hubUrl, { waitUntil: 'networkidle2', timeout: pageTimeout });

            await qseowLogoutQuietly(
                page,
                buildQseowLogoutOptions(options, { hubUrl, pageTimeout }),
                userMenuButton,
                legacyLogoutButton
            );
        } catch (err) {
            if (isInterrupted()) {
                logger.verbose(
                    `QSEOW: Logout skipped because the run was interrupted: ${describeWithCauses(err)}`
                );
            } else {
                logger.warn(
                    `QSEOW: Could not log the browser session out. It will stay active on the server until Qlik Sense times it out. What the run did to the apps is not affected. ${describeWithCauses(err)}`
                );
            }
        } finally {
            await closeBrowserQuietly(browser, 'QSEOW');
        }
    };

    /**
     * Ends the run's session. Once: a second call finds nothing to do.
     *
     * @returns {Promise<void>} Always resolves.
     */
    const end = async () => {
        const last = current;
        current = null;

        await Promise.all(superseded.splice(0).map((session) => session.end()));

        if (!last) {
            return;
        }

        const ended = await last.end(
            // On a stopped run nothing comes after this, so there is no consequence to state.
            isInterrupted() ? undefined : QSEOW_FALLBACK_LOGOUT_CONSEQUENCE
        );

        // A session BSI made says itself why it could not be ended, and is never ended another way.
        if (ended || madeByBsi) {
            return;
        }

        if (isInterrupted()) {
            logger.info(
                `QSEOW: The run was interrupted before the browser session could be logged out. Qlik Sense will release it when it times out.`
            );
            return;
        }

        await signOutThroughBrowser(last.cookies);
    };

    return { openApp, closeApp, readBrowserUser, end };
};
