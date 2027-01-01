import dotenv from 'dotenv';
import { BSI_SECRET_KEYS } from '../util/redact-secrets.js';
import { toOptionValueList } from '../util/option-values.js';
import { collectNames } from '../commands/helpers.js';
import { valueFromVariable } from './option-introspect.js';
import { emissionsFor } from './to-cli-options.js';

const SECRET_KEYS = new Set(BSI_SECRET_KEYS.map((key) => key.toLowerCase()));

/** Written in place of a secret's value when secrets are not being saved. */
export const SECRET_PLACEHOLDER = '<set this yourself>';

/**
 * Quote a value so `dotenv` reads back exactly what went in.
 *
 * Writing values bare is silently lossy, which is worse than noisily broken.
 * Checked against the `dotenv` this repo depends on: `PWD=pass#word` parses as
 * `pass`, because everything from an unquoted `#` is a comment; leading and
 * trailing spaces are stripped; and a value containing a newline splits into a
 * second, bogus `KEY=VALUE` line. A `#` in a password is entirely ordinary, and
 * the resulting failure - authentication rejected on the next run - points
 * nowhere near the saved file.
 *
 * The two quoting styles are not interchangeable, which is the part worth
 * knowing. **Single quotes are fully literal**: `#`, spaces, double quotes and
 * backslashes all survive untouched, and only a single quote cannot appear.
 * **Double quotes** expand `\n` and `\r` but leave backslashes otherwise alone,
 * so they are the only way to carry a newline - and cannot contain a double
 * quote, since `\"` is *not* unescaped.
 *
 * A value containing a newline, a single quote and a double quote therefore
 * cannot be represented at all. That returns undefined so the caller can say so
 * rather than write something that will be read back wrong.
 *
 * @param {unknown} raw - The value to quote.
 *
 * @returns {string|undefined} The quoted value, or undefined when `dotenv` cannot carry it.
 */
export const quoteEnvValue = (raw) => {
    const value = String(raw);

    if (/[\r\n]/.test(value)) {
        // Only double quotes carry a newline, and they cannot carry a `"`.
        return value.includes('"')
            ? undefined
            : `"${value.replaceAll('\r', String.raw`\r`).replaceAll('\n', String.raw`\n`)}"`;
    }

    if (!value.includes("'")) {
        return `'${value}'`;
    }

    return value.includes('"') ? undefined : `"${value}"`;
};

/**
 * Whether a question's answer belongs in a saved `.env`.
 *
 * @param {import('./option-introspect.js').QuestionSpec} spec - The question.
 *
 * @returns {boolean} True when it maps to an option with an environment variable.
 */
const savable = (spec) => Boolean(spec.option?.envVar);

/**
 * Whether a question holds a credential.
 *
 * @param {import('./option-introspect.js').QuestionSpec} spec - The question.
 *
 * @returns {boolean} True for a secret.
 */
const isSecret = (spec) => spec.secret || SECRET_KEYS.has(spec.key.toLowerCase());

/** Why an answer could not be saved, as the end of a sentence about its option or variable. */
const REASONS = Object.freeze({
    severalValues: 'it has several values, and the variable can hold only one',
    commaInValue: 'one of its values has a comma in it, and the variable separates them by commas',
    characters: 'its value has characters that a .env file cannot hold',
});

/**
 * Render a `NAME=value` line that `dotenv` reads back as exactly this value.
 *
 * Read back rather than trusted: in double quotes, which a value with a single quote in it needs,
 * the two characters `\n` come back as a line break.
 *
 * @param {string} name - The environment variable.
 * @param {unknown} value - The value to write.
 *
 * @returns {string|undefined} The line, or undefined when there is no way to write the value.
 */
const lineFor = (name, value) => {
    const line = `${name}=${quoteEnvValue(value)}`;

    return dotenv.parse(Buffer.from(line))[name] === String(value) ? line : undefined;
};

/**
 * Whether the next run reads these values from one variable that holds them with commas between.
 *
 * Asked of the option itself, so that an option can't be forgotten here: some split their variable,
 * some take the whole text as one value, and some refuse it (issue #1355). An app tag is the
 * exception. Its option keeps the text whole, and the run splits it after asking the server.
 *
 * @param {import('commander').Option} option - The option.
 * @param {string[]} values - The values.
 *
 * @returns {boolean} True when they come back as they are.
 */
const readsBack = (option, values) => {
    if (option.parseArg === collectNames) {
        return values.every((value) => !value.includes(',') && value === value.trim());
    }

    let read;
    try {
        read = toOptionValueList(valueFromVariable(option, values.join(','))).map(String);
    } catch {
        return false;
    }

    return read.length === values.length && read.every((value, index) => value === values[index]);
};

/**
 * @typedef {object} EnvEntry
 * @property {string} name - The environment variable.
 * @property {string} flag - The option it belongs to, such as `--blur-sheet-title`.
 * @property {boolean} secret - Whether the value is a credential.
 * @property {boolean} blurs - Whether the option says which sheets to blur.
 * @property {string} [line] - The line to write: the assignment, or a comment when there is none.
 *     Absent for an answer that was emptied: the variable then goes from the file.
 * @property {string} [unsaved] - Why the value could not be written.
 * @property {boolean} [placeholder] - Set when the line only says that a credential is to be filled
 *     in. It must not replace a credential that a file has already.
 */

/**
 * What an entry says about its setting, whatever happens to the value.
 *
 * @param {import('./option-introspect.js').QuestionSpec} spec - The question.
 *
 * @returns {EnvEntry} The entry, with no line in it yet.
 */
const settingOf = (spec) => ({
    name: spec.option.envVar,
    flag: spec.option.long,
    secret: isSecret(spec),
    blurs: /^blurSheet/.test(spec.key),
});

/**
 * Work out the entry for one answer.
 *
 * A comment is one line, as `merge-env-file.js` has to find it again.
 *
 * @param {import('./option-introspect.js').QuestionSpec} spec - The question.
 * @param {unknown} answer - The answer, a list or a single value.
 *
 * @returns {EnvEntry} The entry.
 */
const entryFor = (spec, answer) => {
    const setting = settingOf(spec);
    const { name, flag } = setting;
    const values = Array.isArray(answer) ? answer.map(String) : [String(answer)];

    let reason;
    if (values.length > 1 && !readsBack(spec.option, values)) {
        reason = spec.option.parseArg === collectNames ? 'commaInValue' : 'severalValues';
    }

    const line = reason ? undefined : lineFor(name, values.join(','));

    if (line) {
        return { ...setting, line };
    }

    const unsaved = REASONS[reason ?? 'characters'];
    // A password on the command line ends up in the shell's history.
    const instead = setting.secret
        ? 'Set the variable in another way'
        : `Give it on the command line, with ${flag}`;

    return {
        ...setting,
        unsaved,
        line: `# ${name} could not be written: ${unsaved}. ${instead}.`,
    };
};

/**
 * What a set of answers does to a `.env` file, one entry per setting.
 *
 * Shared by the whole-file renderer and the merger, so both decide what to write
 * and how to quote it in exactly one place.
 *
 * @param {import('./option-introspect.js').QuestionSpec[]} specs - The questions asked.
 * @param {object} answers - Answers, keyed by spec key.
 * @param {object} [options] - Rendering options.
 * @param {boolean} [options.includeSecrets] - Write credential values rather than a placeholder.
 * @param {Set<string>} [options.asked] - The questions that were really put to the user. Only one of
 *     these can have been emptied on purpose; without it, no setting is taken out of the file.
 * @param {object} [options.env] - Environment, as for {@link emissionsFor}.
 *
 * @returns {EnvEntry[]} One entry per setting.
 */
export const envAssignments = (
    specs,
    answers,
    { includeSecrets = false, asked = new Set(), env } = {}
) => {
    const out = [];

    for (const { spec, emitted } of emissionsFor(specs, answers, { env })) {
        if (!savable(spec)) {
            continue;
        }

        const answer = answers[spec.key];

        if (isSecret(spec)) {
            if (answer === undefined || answer === '') {
                continue;
            }

            out.push(
                includeSecrets
                    ? entryFor(spec, answer)
                    : { ...entryFor(spec, SECRET_PLACEHOLDER), placeholder: true }
            );
            continue;
        }

        if (emitted) {
            out.push(entryFor(spec, answer));
        } else if (spec.option.variadic && asked.has(spec.key) && answer?.length === 0) {
            out.push(settingOf(spec));
        }
    }

    return out;
};

/**
 * Render a set of answers as the contents of a `.env` file.
 *
 * Nearly free, which is why it is worth having: every option already declares
 * `.env('BSI_…')`, `globals.js` already does `import 'dotenv/config'`, and
 * `.gitignore` already covers `.env`. So a saved file is honoured on the next
 * run with no new loader and no new config format - which is also why a
 * YAML/JSON config was rejected in #886, since that would need a schema,
 * precedence rules, migration and documentation for a marginal gain.
 *
 * Which answers get written is decided by {@link emissionsFor}, the same
 * function behind the options bag and the echoed command line. One rule, three
 * consumers: a saved file therefore reproduces exactly the run the wizard
 * described, rather than approximately.
 *
 * Several values are joined with commas, for the options that read them back that
 * way. Commander wraps an environment variable in a one-element array **without
 * splitting it**, so for the others the file says in a comment what is missing.
 *
 * @param {string} commandPath - Command the answers belong to, named in the header.
 * @param {import('./option-introspect.js').QuestionSpec[]} specs - The questions asked.
 * @param {object} answers - Answers, keyed by spec key.
 * @param {object} [options] - Rendering options.
 * @param {boolean} [options.includeSecrets] - Write credential values rather than a placeholder.
 * @param {object} [options.env] - Environment, as for {@link emissionsFor}.
 *
 * @returns {string} The file contents, ending in a newline.
 */
export const formatEnvFile = (
    commandPath,
    specs,
    answers,
    { includeSecrets = false, env } = {}
) => {
    const assignments = envAssignments(specs, answers, { includeSecrets, env });
    const unsaved = assignments.some((entry) => entry.unsaved);
    const lines = [
        '# Butler Sheet Icons',
        `# Settings for: butler-sheet-icons ${commandPath}`,
        '#',
        '# Written by the interactive wizard. Values here are picked up automatically',
        '# on the next run from this directory, so the command can be repeated with no',
        unsaved
            ? '# other options than those that a comment below says could not be written.'
            : '# options at all.',
        '',
    ];

    for (const entry of assignments) {
        lines.push(entry.line);
    }

    if (!includeSecrets && assignments.some((entry) => entry.secret)) {
        lines.push(
            '',
            '# The credential(s) above were deliberately not written. Replace the',
            '# placeholder, or supply them another way, before running.'
        );
    }

    return `${lines.join('\n')}\n`;
};
