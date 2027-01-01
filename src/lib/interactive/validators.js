/**
 * Validation for interactive answers, single-sourced from the CLI's own rules.
 *
 * Nothing here restates a constraint. Every check runs the `parseArg` function
 * Commander already holds, so `parsePositiveInteger`'s wording - "Engine port
 * must be a non-negative integer." - appears under the prompt character for
 * character identical to what the CLI prints. A second copy of a rule is a
 * second thing to keep in step, and the wizard is exactly where a drifting copy
 * would be hardest to notice.
 */

/**
 * Build an inline validator from an option's own parser.
 *
 * `option.parseArg` is set by both `.argParser()` and `.choices()`, so one
 * bridge covers custom parsers and closed value sets alike. Note that
 * `.choices()` *overwrites* `parseArg` when both are declared - 19 options in
 * this codebase pair them, and in every case the choices validator is the one
 * that runs.
 *
 * @param {import('commander').Option} option - The option to validate for.
 *
 * @returns {((value: string) => true|string)|undefined} A validator, or `undefined` when the option accepts anything.
 */
export const fromOption = (option) => {
    if (!option?.parseArg) {
        return undefined;
    }

    return (value) => {
        try {
            option.parseArg(String(value), undefined);

            return true;
        } catch (err) {
            // Commander's InvalidArgumentError carries exactly the sentence the
            // CLI would have printed. `true | string` is what @inquirer wants,
            // so the message becomes an inline correction rather than a crash.
            return err?.message ?? String(err);
        }
    };
};

/**
 * Build a validator for a variadic option, reporting which entry was rejected.
 *
 * A single "invalid value" against a list of six is not actionable. Naming the
 * position and the offending text is the difference between fixing it and
 * retyping the lot.
 *
 * @param {import('commander').Option} option - The variadic option to validate for.
 *
 * @returns {(values: string[]) => true|string} A validator over the whole list.
 */
export const validateEntries = (option) => {
    const validateOne = fromOption(option);

    return (values) => {
        const entries = Array.isArray(values) ? values : [values];

        if (!validateOne) {
            return true;
        }

        for (const [index, entry] of entries.entries()) {
            const verdict = validateOne(entry);

            if (verdict !== true) {
                return `Entry ${index + 1} ("${entry}"): ${verdict}`;
            }
        }

        return true;
    };
};

/**
 * Split the free text of a list answer into entries.
 *
 * Commas and whitespace both separate, because both are what people type when
 * asked for "one or more" of something. Empty entries are dropped so a trailing
 * comma is not an error.
 *
 * @param {string|string[]} answer - Raw answer.
 *
 * @returns {string[]} The entries.
 */
export const splitEntries = (answer) => {
    if (Array.isArray(answer)) {
        return answer;
    }

    return String(answer ?? '')
        .split(/[,\s]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
};

/**
 * Read one name in double quotes, where a `""` stands for a quote mark.
 *
 * @param {string} text - The text that was typed.
 * @param {number} start - Where the opening quote mark is.
 *
 * @returns {{name: string, end: number}|undefined} The name, and where the separator after it is.
 *     Undefined when the quotes are not around a whole name: never closed, or followed by more text.
 */
const quotedNameAt = (text, start) => {
    const match = /"((?:[^"]|"")*)"\s*(?=,|$)/y;
    match.lastIndex = start;
    const found = match.exec(text);

    return found
        ? { name: found[1].replaceAll('""', '"'), end: start + found[0].length }
        : undefined;
};

/**
 * Split typed text into names, such as the titles or tags of sheets.
 *
 * Only commas separate, as a name may have spaces in it: cut at spaces, `Sales overview` would be
 * two titles, and the sheet to blur would get a readable thumbnail (issue #1354). A name that has a
 * comma in it goes in double quotes. Any other quote mark is part of the name.
 *
 * @param {string} text - The text that was typed.
 *
 * @returns {string[]} The names.
 */
export const splitNames = (text) => {
    const typed = String(text ?? '');
    const names = [];
    let at = 0;

    while (at < typed.length) {
        const start = at + typed.slice(at).search(/\S|$/);
        const quoted = typed[start] === '"' ? quotedNameAt(typed, start) : undefined;
        const comma = typed.indexOf(',', start);
        const end = quoted?.end ?? (comma === -1 ? typed.length : comma);

        names.push(quoted?.name ?? typed.slice(start, end).trim());
        at = end + 1;
    }

    return names.filter((name) => name.trim().length > 0);
};

/**
 * Write names as the text that {@link splitNames} reads as the same names.
 *
 * @param {string[]} names - The names.
 *
 * @returns {string} The text, with quotes around the names that need them.
 */
export const joinNames = (names) =>
    names
        .map(String)
        .map((name) =>
            name.includes(',') || name.startsWith('"') || name !== name.trim()
                ? `"${name.replaceAll('"', '""')}"`
                : name
        )
        .join(', ');
