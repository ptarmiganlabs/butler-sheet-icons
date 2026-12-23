import { redactSensitivePatterns } from './redact-secrets.js';

/**
 * The two sentences Commander has for a value it refuses, with the value captured. The wizard prints
 * the same two, see `mandatory-relaxation.js`.
 */
const REFUSED_VALUE =
    /^error: option '[^']*' (?:argument|value) '(.*?)'(?: from env '[^']*')? is invalid\./s;

/**
 * Whether a refused value may have a user name and a password in it, as in `user:password@host`.
 *
 * The `@` can be missing: a shell cuts a value short at a `&` or a space that is not in quotes, and
 * what is left is `https://user:pass`. So a colon counts as well, unless it belongs to `https://` or
 * has a port number after it.
 *
 * @param {string} value - The refused value.
 *
 * @returns {boolean} `true` when it should not be repeated.
 */
const mayHoldCredentials = (value) => value.includes('@') || /:(?!\/\/|\d+(?:[/?#]|$))/.test(value);

/**
 * An unknown option with a value in it: after a `=`, or straight after the name of an option that
 * takes a secret, which is what a forgotten space gives.
 */
const UNKNOWN_OPTION_WITH_VALUE =
    /^(error: unknown option '(?:--(?:apikey|logonpwd)=?|[^'=]*=)).+'/s;

/** Words that belong to no option. Commander lists them at the end of the sentence. */
const STRAY_WORDS = /^(error: too many arguments[^:]* but got \d+): .*\./s;

/**
 * Keeps secrets out of the error Commander prints when it refuses a command line.
 *
 * Commander repeats what was typed, and that ends up in CI logs, job histories and support tickets.
 * It helps when a port is mistyped, but it printed passwords too (issue #1267):
 *
 * - **A refused value** is left out if it may have a user name and a password in it, which is what
 *   the parser of `--host` and `--tenanturl` refuses. All of it goes, not only what is ahead of the
 *   `@`: a password can have an `@` in it as well, so there is no telling where it ends. It goes
 *   from the whole text, because a parser can repeat the value in its own message.
 * - **An unknown option** keeps its name and loses its value, as in `--apikye=...`.
 * - **Stray words** are counted but not listed. They are usually the rest of a value with a space in
 *   it that has no quotes around it, and that value can be a password.
 *
 * Everything else goes through {@link redactSensitivePatterns}, as every log line does.
 *
 * This recognises Commander's sentences by their wording. The tests get them from Commander itself,
 * so they fail if a new version of it words them differently.
 *
 * @param {string} text - What Commander is about to print.
 *
 * @returns {string} What to print instead.
 */
export const redactRefusal = (text) => {
    const refused = REFUSED_VALUE.exec(text)?.[1] ?? '';
    const cleaned = mayHoldCredentials(refused) ? text.replaceAll(refused, '[REDACTED]') : text;

    return redactSensitivePatterns(
        cleaned
            .replace(UNKNOWN_OPTION_WITH_VALUE, "$1[REDACTED]'")
            .replace(STRAY_WORDS, '$1. A value with a space in it needs quotes around it.')
    );
};
