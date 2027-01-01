import { qseowVerifyCertificatesExist } from '../../qseow/qseow-certificates.js';
import { qseowVerifyContentLibraryExists } from '../../qseow/qseow-contentlibrary.js';
import { listAppsByTag, listAllApps } from '../../qseow/qseow-app-lookup.js';
import { resolveAppTags } from '../../qseow/qseow-preflight.js';
import { qseowCreateThumbnails } from '../../qseow/qseow-create-thumbnails.js';
import {
    QSEOW_LOGIN_METHODS,
    QSEOW_LOGON_CREDENTIALS,
    suppliedCredentials,
    describeCredentials,
} from '../../browser/login-credentials.js';
import {
    gate,
    gatedBy,
    inSections,
    openingOn,
    askedUnlessSkipLogin,
    askedOnlyWithChangeAppOwner,
    askedAsGpuQuestion,
    askedAsSheetNames,
    isSupplied,
    appSourceQuestion,
    appPickerQuestion,
    typedAppQuestion,
    groupingRows,
    resolvesToApps,
    markPerRun,
    APP_SOURCE,
    APP_SOURCES,
    SHEET_FILTER_KEYS,
} from '../../interactive/spec-ops.js';
import { labelForApp } from '../../interactive/labels.js';

// Re-exported so a reader following this wizard finds the label and the route
// vocabulary it uses without having to know they are shared with the Cloud twin.
export { labelForApp, APP_SOURCES };

/** Key of the synthetic question gating the sheet exclude/blur filters. */
const FILTERING = '_filtering';

/** Key of the synthetic question gating the long tail of options. */
const ADVANCED = '_advanced';

/**
 * Label one app tag for a picker, with how many apps carry it.
 *
 * @param {string} name - The tag's name.
 * @param {number} count - How many apps carry it.
 *
 * @returns {string} The label to show.
 */
const labelForTag = (name, count) => `${name}  (${count} app${count === 1 ? '' : 's'})`;

/** What the tag route is called wherever it has to be named in a sentence. */
const GROUPING_LABEL = 'a tag';

/** The logon credentials, asked only without --skip-login. */
const QSEOW_LOGON_KEYS = QSEOW_LOGON_CREDENTIALS.map(({ key }) => key);

/** Questions asked before anything else, in this order. */
const CONNECTION_KEYS = [
    'host',
    'certfile',
    'certkeyfile',
    'apiuserdir',
    'apiuserid',
    'skipLogin',
    'loginMethod',
    ...QSEOW_LOGON_KEYS,
];

/**
 * Options that only matter to someone who already knows they need them.
 *
 * Larger than the Cloud set because QSEoW carries the ports, the TLS switches and
 * the virtual proxy prefix as well. All of them have defaults that work against a
 * stock installation, which is what makes gating them safe rather than merely
 * convenient.
 */
const ADVANCED_KEYS = [
    'loglevel',
    'engineport',
    'qrsport',
    'port',
    'qpsport',
    'schemaversion',
    'rejectUnauthorized',
    'secure',
    'prefix',
    'headless',
    'pagewait',
    'imagedir',
    'captureOverviewAfter',
    'changeAppOwner',
    'changeAppOwnerWait',
    'senseVersion',
    'browser',
    'browserVersion',
    'browserPageTimeout',
    'browserCacheDir',
    'browserExecutablePath',
    'browserGpu',
];

/** Which section each question belongs under, in the order the sections run. */
const SECTIONS = [
    ['Connection', CONNECTION_KEYS],
    ['Apps', [APP_SOURCE, 'qliksensetag', 'appid']],
    ['Sheets', ['contentlibrary', 'includesheetpart']],
    ['Sheet filtering', [FILTERING, ...SHEET_FILTER_KEYS]],
    ['Advanced', [ADVANCED, ...ADVANCED_KEYS]],
];

/**
 * Ask how the browser signs in, and no password when the answer needs none (issue #1259).
 *
 * Only asked when the virtual proxy does not sign the browser in by itself: a yes to the
 * `--skip-login` question already decided that, and `skip` is not offered again here.
 *
 * @param {object} spec - Any connection question.
 *
 * @returns {object} The question, reworded or made conditional where it is one of these.
 */
const askedAsLoginMethodQuestion = (spec) => {
    if (spec.key === 'loginMethod') {
        return {
            ...spec,
            message: 'How should the browser sign in?',
            hint: "'form' types a user and password into the login page. 'session' needs no password: it makes a Qlik Sense session for the user with the client certificate, through the proxy service API (port 4243 unless --qpsport says otherwise).",
            choices: QSEOW_LOGIN_METHODS.filter((method) => method !== 'skip'),
            default: spec.default ?? 'form',
            when: (ctx) => ctx.answers.skipLogin !== true,
            // A password already supplied would reach the run, which refuses it with `session`.
            // Said here, where the choice is made - the same rule as the worker's.
            probe: (ctx) => {
                // Only a supplied value can be `skip` - it is not among the choices - and then the
                // skip-login question, which would have checked this, is not asked.
                if (ctx.answers.loginMethod === 'skip') {
                    const supplied = suppliedCredentials(ctx.answers, QSEOW_LOGON_CREDENTIALS);
                    if (supplied.length > 0) {
                        throw new Error(
                            `--login-method skip is set, and ${describeCredentials(supplied)} ${supplied.length === 1 ? 'is' : 'are'} already set as well. The run refuses logon credentials when nothing is typed into a login page. Remove ${supplied.length === 1 ? 'it' : 'them'} - from the command line, the environment and any .env file - and start again.`
                        );
                    }
                    return;
                }

                if (ctx.answers.loginMethod !== 'session' || !isSupplied(ctx.answers.logonpwd)) {
                    return;
                }

                const [, , pwd] = QSEOW_LOGON_CREDENTIALS;
                throw new Error(
                    `${describeCredentials([pwd])} is already set, and the run refuses a password alongside --login-method session. Answer form, or remove it - from the command line, the environment and any .env file - and start again.`
                );
            },
        };
    }

    // A --login-method supplied on the command line or in the environment is not asked about, so
    // the questions before and after it have to read it: `skip` already answers the skip-login
    // question and leaves no logon user to ask for, and any other value refuses a yes to it.
    if (spec.key === 'skipLogin') {
        const { when: asked, probe: checked } = spec;
        return {
            ...spec,
            when: (ctx) => ctx.answers.loginMethod !== 'skip' && (asked ? asked(ctx) : true),
            probe: async (ctx) => {
                await checked?.(ctx);

                const method = ctx.answers.loginMethod;
                if (ctx.answers.skipLogin === true && isSupplied(method) && method !== 'skip') {
                    throw new Error(
                        `--login-method ${method} (BSI_QSEOW_CST_LOGIN_METHOD) is already set, and the run refuses it alongside --skip-login. Answer no, or remove it - from the command line, the environment and any .env file - and start again.`
                    );
                }
            },
        };
    }

    if (QSEOW_LOGON_KEYS.includes(spec.key)) {
        const asked = spec.when;
        const needed =
            spec.key === 'logonpwd'
                ? (method) => method !== 'session' && method !== 'skip'
                : (method) => method !== 'skip';
        return {
            ...spec,
            when: (ctx) => needed(ctx.answers.loginMethod) && (asked ? asked(ctx) : true),
        };
    }

    return spec;
};

export default {
    commandPath: 'qseow create-sheet-thumbnails',
    label: 'Create sheet thumbnails (Qlik Sense Enterprise on Windows)',

    /**
     * Reshape the derived questions into a conversation.
     *
     * The QSEoW twin of the Cloud wizard, and deliberately the same shape: two
     * gates, an app picker, and probes that report a bad answer where it was
     * given. Both are built from the same helpers in `spec-ops.js`, so the two
     * conversations cannot drift apart in structure - only in the parts that are
     * genuinely different between the platforms.
     *
     * What differs is what can be wrong first. QSEoW authenticates with
     * **certificate files on disk**, so the first thing that can be wrong is a
     * path - and `qseowVerifyCertificatesExist()` says so at the certificate
     * prompt rather than after the credentials, the app selection and everything
     * else have been answered. The content library is checked the same way,
     * because a missing one aborts the run after every screenshot has already
     * been taken.
     *
     * This command declares 42 options, the most in the CLI, which is what makes
     * the gating matter more here than anywhere else: both gates declined, it
     * asks 15 questions.
     *
     * @param {import('../../interactive/option-introspect.js').QuestionSpec[]} specs - Derived questions.
     * @param {object} [context] - What the command line and environment already supplied.
     * @param {object} [context.answers] - Those values, keyed by option name. Used as the starting
     *     point for the app and tag questions, which are asked again rather than skipped.
     * @param {object} [context.refused] - Supplied values that could not be used, keyed the same way.
     *     A question with one is asked whatever its gate says.
     *
     * @returns {Array} The questions to actually ask.
     */
    refine(specs, { answers = {}, refused = {} } = {}) {
        const byKey = Object.fromEntries(specs.map((spec) => [spec.key, spec]));

        const connection = CONNECTION_KEYS.map((key) => byKey[key])
            .filter(Boolean)
            .map((spec) =>
                spec.key === 'certkeyfile'
                    ? {
                          ...spec,
                          needs: ['certfile'],
                          // Both paths, because the helper checks both and this
                          // question only carries the probe by virtue of being
                          // the second of the pair - it cannot run until the key
                          // file is known. Reporting only `--certkeyfile` as
                          // checked hid the fact that `--certfile` had been
                          // verified just as thoroughly.
                          checks: ['certfile', 'certkeyfile'],
                          probe: async (ctx) => {
                              const ok = await qseowVerifyCertificatesExist(ctx.answers);

                              if (!ok) {
                                  // The helper logs which file is missing; this
                                  // is what the prompt itself shows.
                                  throw new Error(
                                      'Certificate file(s) not found. Check --certfile and --certkeyfile.'
                                  );
                              }
                          },
                      }
                    : spec
            )
            .map((spec) =>
                spec.key === 'skipLogin'
                    ? {
                          ...spec,
                          // The option's description reads as an instruction; the
                          // question has to be one the operator can answer.
                          message:
                              'Does the virtual proxy sign the browser in by itself, with no login page?',
                          hint: 'Usually Windows authentication, as the Windows account running Butler Sheet Icons. If so, no logon user or password is asked for.',
                          // A yes hides the logon questions, but a logon value already supplied -
                          // on the command line, or left in .env from earlier form-login runs - is
                          // not a question and would still reach the run, which refuses it after
                          // every other answer has been given. Said here instead, where the
                          // decision is made. The same rule as the worker's, from the same helper.
                          probe: (ctx) => {
                              if (ctx.answers.skipLogin !== true) {
                                  return;
                              }

                              const supplied = suppliedCredentials(
                                  ctx.answers,
                                  QSEOW_LOGON_CREDENTIALS
                              );

                              if (supplied.length > 0) {
                                  throw new Error(
                                      `${describeCredentials(supplied)} ${supplied.length === 1 ? 'is' : 'are'} already set, and the run refuses logon credentials alongside --skip-login. Answer no, or remove ${supplied.length === 1 ? 'it' : 'them'} - from the command line, the environment and any .env file - and start again.`
                                  );
                              }
                          },
                      }
                    : askedUnlessSkipLogin(spec, QSEOW_LOGON_KEYS)
            )
            .map(askedAsLoginMethodQuestion);

        const appSource = appSourceQuestion({
            needs: ['logonpwd'],
            groupingKey: 'qliksensetag',
            groupingChoice: 'Update every app carrying a tag',
        });

        // A tag is not an alternative to naming apps, it is a second way of
        // naming them: the run covers everything --appid names *and* everything
        // carrying one of the tags. So a tag that is already set changes what
        // the run does no matter which route is taken here, and hiding it behind
        // the tag route would let it add apps the operator was never shown.
        const tag = {
            ...openingOn(
                {
                    ...byKey.qliksensetag,
                    type: 'checkbox',
                    message: 'Which tags?',
                    hint: 'Every app carrying one of them is updated, on top of any apps named below. Tick none to use no tag.',
                },
                answers.qliksensetag
            ),
            needs: [APP_SOURCE],
            // Asked on the tag route because that is how apps are being chosen
            // there - and on every other route when a tag was already supplied,
            // because it still applies there and the banner has just promised it
            // would be asked about rather than skipped. Clearing it is how an
            // operator says "not this time".
            when: (ctx) =>
                ctx.answers[APP_SOURCE] === APP_SOURCES.GROUPED || isSupplied(answers.qliksensetag),
            choices: async (ctx) => {
                // From the apps rather than from the repository's list of tags: that one also has
                // the tags of sheets, tasks and everything else, and those select no app.
                const counts = new Map();
                for (const name of (await listAllApps(ctx.answers)).flatMap((app) => app.tags)) {
                    counts.set(name, (counts.get(name) ?? 0) + 1);
                }

                // Read by the run's own rule, so that `BSI_..._TAG=Sales,Finance` ticks two rows,
                // or one if there is a tag with that name.
                const { tags, missing } = await resolveAppTags({
                    ...ctx.answers,
                    qliksensetag: answers.qliksensetag,
                });

                return groupingRows({
                    rows: [...counts]
                        .sort(([a], [b]) => a.localeCompare(b, 'en'))
                        .map(([name, count]) => ({ name: labelForTag(name, count), value: name })),
                    supplied: [...tags, ...missing],
                    whenNotListed: (value) =>
                        missing.includes(value)
                            ? 'supplied, but there is no such tag on the server'
                            : 'supplied, but no app carries the tag',
                    write: ctx.write,
                });
            },
            probe: resolvesToApps({
                groupingKey: 'qliksensetag',
                resolve: async (ctx, values) => {
                    const { tags, missing } = await resolveAppTags({
                        ...ctx.answers,
                        qliksensetag: values,
                    });

                    // Only typed text can name one. The run would refuse it, so it is asked about
                    // again here.
                    if (missing.length > 0) {
                        throw new Error(
                            missing
                                .map((tag) => `There is no tag '${tag}' on the server.`)
                                .join(' ')
                        );
                    }

                    const matches = [];
                    for (const tag of tags) {
                        matches.push({
                            value: tag,
                            apps: await listAppsByTag({ ...ctx.answers, qliksensetag: tag }),
                        });
                    }

                    return matches;
                },
                whenEmpty: (value) => `No apps on the server carry the tag '${value}'.`,
                whenFound: (count, value) =>
                    `${count} app(s) carry the tag '${value}' and will be updated.`,
            }),
            // The typed text is kept as one value. Whether it is one tag or a list is for the check
            // above and for the run to find out, and they ask the server.
            fallback: {
                type: 'list',
                message: 'Tag(s), separated by commas (no list to pick from)',
                split: (text) => (isSupplied(text) ? [text.trim()] : []),
            },
        };

        const app = appPickerQuestion({
            spec: byKey.appid,
            supplied: answers.appid,
            groupingKey: 'qliksensetag',
            groupingLabel: GROUPING_LABEL,
            listApps: (ctx) => listAllApps(ctx.answers),
            label: labelForApp,
        });

        // The derived question unchanged, for anyone who already knows the id.
        const typedApp = typedAppQuestion({
            spec: byKey.appid,
            supplied: answers.appid,
            groupingKey: 'qliksensetag',
            groupingLabel: GROUPING_LABEL,
        });

        const contentLibrary = {
            ...byKey.contentlibrary,
            // What the probe actually reads, and therefore what can be at fault
            // when it fails. `setupQseowQrsConnection` builds the QRS connection
            // from exactly these, so when the library is supplied in a `.env`
            // file and the check fails, these are the other values worth
            // pointing at - a wrong host fails this check just as surely as a
            // deleted library does.
            //
            // `qrsport` is read too, but it is deliberately absent: it lives in
            // the Advanced section, which is asked *after* this question, so
            // declaring it here would fail `assertNeedsAreSatisfiable` - the
            // ordering graph correctly reporting issue #1047, where this check
            // reaches QRS with `qrsport` undefined rather than with whatever the
            // operator is about to set. Add it here as part of fixing that.
            needs: ['host', 'certfile', 'certkeyfile', 'apiuserdir', 'apiuserid'],
            probe: async (ctx) => {
                const exists = await qseowVerifyContentLibraryExists(ctx.answers);

                if (!exists) {
                    throw new Error(
                        `Content library '${ctx.answers.contentlibrary}' does not exist on ${ctx.answers.host}.`
                    );
                }
            },
        };

        const rest = specs
            .filter(
                (spec) =>
                    !CONNECTION_KEYS.includes(spec.key) &&
                    !['appid', 'qliksensetag', 'contentlibrary'].includes(spec.key)
            )
            // Both gates get what was already supplied, not just the filters.
            // A gate that does not know cannot show a supplied value, and a
            // per-run option inside a gated block would then be announced as
            // asked about and never asked - the exact defect this wizard was
            // rewritten to remove, re-armed by nothing more than moving a key
            // into PER_RUN_KEYS.
            .map(gatedBy(ADVANCED, ADVANCED_KEYS, { ...answers, ...refused }))
            .map(gatedBy(FILTERING, SHEET_FILTER_KEYS, { ...answers, ...refused }))
            .map(askedAsSheetNames)
            .map(askedAsGpuQuestion)
            // After the gates, never before: gatedBy replaces a question's `when`.
            .map(askedOnlyWithChangeAppOwner);

        // markPerRun last, over everything: PER_RUN_KEYS in spec-ops.js is the
        // one statement of which options describe this run rather than this
        // environment, and applying it here means no question can be left out
        // of the classification by being built somewhere else in this file.
        return inSections(
            [
                ...connection,
                appSource,
                tag,
                app,
                typedApp,
                contentLibrary,
                gate({ key: FILTERING, message: 'Exclude or blur any sheets?' }),
                gate({
                    key: ADVANCED,
                    message:
                        'Configure advanced options (ports, TLS, virtual proxy, schema version, browser)?',
                }),
                ...rest,
            ].map(markPerRun),
            SECTIONS
        );
    },

    /**
     * Run the command with the options the wizard produced.
     *
     * @param {object} options - Commander-shaped options bag.
     *
     * @returns {Promise<boolean>} Whether the run succeeded.
     */
    run: (options) => qseowCreateThumbnails(options),
};
