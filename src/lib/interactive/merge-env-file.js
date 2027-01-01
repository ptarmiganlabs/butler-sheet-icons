/**
 * Update the settings a command owns in an existing `.env`, leaving the rest alone.
 *
 * A `.env` in a working directory is shared: it holds the settings for every
 * Butler Sheet Icons command run from there, and often things the operator put
 * there themselves. Replacing it wholesale to save one command's answers
 * destroys all of that, which is why the earlier version needed a warning, a
 * confirmation and a backup file. Updating in place removes the destruction
 * rather than apologising for it.
 *
 * This is a **line-level edit, not a parse and rewrite**. Values belonging to
 * keys this command does not own are never read, re-quoted or reformatted - the
 * bytes are carried across untouched, line endings included. That is what makes
 * merging safe here, where a full round-trip through a parser would risk
 * changing someone else's settings as a side effect of saving ours.
 *
 * Four details of the format drive the implementation, all checked by running
 * the code against them rather than reasoning about them:
 *
 * - **The last occurrence of a key wins**, not the first. Replacing an earlier
 *   duplicate would leave the file parsing to the old value, so the *last* one
 *   is the one that has to be rewritten.
 * - **`export NAME=value` is valid** and parses the same as `NAME=value`, so the
 *   matcher has to allow the prefix - and preserves it, since it is presumably
 *   there because something else sources the file.
 * - **A quoted value may span physical lines.** Replacing only the first line of
 *   one would leave the remainder behind as an orphan fragment, so a key's entry
 *   is a line *range*. But an *unterminated* quote must not be read that way: it
 *   would make the range run to the end of the file and the replacement would
 *   delete everything after it. A stray quote in a hand-edited file is entirely
 *   ordinary, so that case falls back to treating the line as a single line.
 * - **Line endings are per line.** A `.env` written on Windows is CRLF, and
 *   `.` does not match `\r` in JavaScript - so matching against the raw line
 *   silently found nothing at all and appended a duplicate of every setting on
 *   every save. Each line is matched with its ending stripped and rewritten with
 *   the ending it had.
 */

import dotenv from 'dotenv';

/** Matches the start of an assignment, capturing the optional export and the key. */
const ASSIGNMENT = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

/**
 * Split a file into lines, keeping each line's own ending separate from its text.
 *
 * Preserving the ending per line rather than normalising the file is what lets
 * an unrelated line be written back byte for byte, including in a file that
 * mixes the two conventions.
 *
 * @param {string} text - The file contents.
 *
 * @returns {{text: string, eol: string}[]} One entry per line.
 */
const toLines = (text) => {
    const parts = text.split('\n');

    return parts.map((line, index) => {
        // Split consumes every newline, so only the final part can have lacked
        // one. That distinction matters for working out the file's convention.
        const terminated = index < parts.length - 1;

        return line.endsWith('\r')
            ? { text: line.slice(0, -1), eol: '\r\n', terminated }
            : { text: line, eol: '\n', terminated };
    });
};

/**
 * The line ending a file predominantly uses, for lines being added to it.
 *
 * Blank entries are ignored, because splitting a file that ends in a newline
 * always yields a final empty one - counting it made a one-line CRLF file look
 * evenly split and additions came out LF.
 *
 * @param {{text: string, eol: string}[]} lines - The parsed lines.
 *
 * @returns {string} `'\r\n'` or `'\n'`.
 */
const dominantEol = (lines) => {
    // A line with no terminator carries no evidence either way, and counting it
    // as LF made a CRLF file whose last line lacks a newline come out as LF.
    const real = lines.filter((line) => line.text !== '' && line.terminated);

    return real.filter((line) => line.eol === '\r\n').length > real.length / 2 ? '\r\n' : '\n';
};

/**
 * Whether a value fragment leaves a quote open at the end of the line.
 *
 * @param {string} fragment - The text after the `=` on the opening line.
 *
 * @returns {false|string} The unterminated quote character, or false.
 */
const opensQuote = (fragment) => {
    const text = fragment.trimStart();
    const quote = text[0];

    if (!['"', "'", '`'].includes(quote)) {
        return false;
    }

    // Closed on the same line when the quote appears again after the opener.
    return text.indexOf(quote, 1) === -1 ? quote : false;
};

/**
 * Find where a quoted value that opened on this line closes.
 *
 * @param {{text: string}[]} lines - The parsed lines.
 * @param {number} start - Index of the line the quote opened on.
 * @param {string} quote - The quote character to close.
 *
 * @returns {number|undefined} Index of the closing line, or undefined when it never closes.
 */
/**
 * Whether a line ends a quoted value that opened earlier.
 *
 * @param {string} text - The line's text, without its ending.
 * @param {string} quote - The quote character that opened the value.
 *
 * @returns {boolean} True when the value closes on this line.
 */
const closesQuote = (text, quote) => {
    const at = text.indexOf(quote);

    if (at === -1) {
        return false;
    }

    // Only whitespace or a comment may follow the closing quote. Checked against
    // dotenv: `B=two"` after an opening quote is absorbed into the value, while
    // `OTHER=say "hi` stays a separate setting - so a quote with content after
    // it does not close anything, and treating it as a closer deletes a real
    // setting when the value is replaced.
    const rest = text.slice(at + 1).trim();

    return rest === '' || rest.startsWith('#');
};

const findClosingLine = (lines, start, quote) => {
    for (let index = start + 1; index < lines.length; index += 1) {
        if (closesQuote(lines[index].text, quote)) {
            return index;
        }
    }

    return undefined;
};

/**
 * Find the line range each key occupies, keeping only the effective one.
 *
 * @param {{text: string}[]|string[]} lines - The file's lines, parsed or raw.
 * @param {Set<string>} keys - Keys to look for.
 *
 * @returns {{found: Map<string, {line: number, prefix: string}>, spanning: Set<string>}}
 *     Where each single-line key lives, and which keys' values span lines.
 */
export const locateAssignments = (lines, keys) => {
    // Accepts raw strings too, so the exported helper stays usable on its own.
    const parsed = lines.map((line) => (typeof line === 'string' ? { text: line } : line));
    const found = new Map();
    const spanning = new Set();

    for (let index = 0; index < parsed.length; index += 1) {
        const match = ASSIGNMENT.exec(parsed[index].text);

        if (!match) {
            continue;
        }

        const [, prefix, key, valueFragment] = match;
        const openQuote = opensQuote(valueFragment);

        if (!openQuote) {
            if (keys.has(key)) {
                // Overwrites any earlier sighting, which is what "last one wins"
                // requires: rewriting an earlier duplicate would leave the file
                // still parsing to the later value.
                found.set(key, { line: index, prefix });
            }

            continue;
        }

        // The value continues onto later lines. The scan below exists solely to
        // step over them: a line inside someone else's value can look exactly
        // like an assignment, and rewriting it would corrupt the value it sits
        // in. It is deliberately *not* used as a replacement extent - that was
        // the source of every destructive bug this file has had, because a scan
        // that guessed the end wrong deleted everything it had guessed over.
        const closing = findClosingLine(parsed, index, openQuote);

        if (keys.has(key)) {
            // A key of ours whose existing value spans lines is left exactly as
            // it is. The new value is appended instead, and dotenv's last-one-
            // wins rule makes it the effective one - so the setting takes effect
            // without this code ever rewriting a multiline value.
            spanning.add(key);
            found.delete(key);
        }

        // An unterminated quote is a malformed line, not a value running to the
        // end of the file, so nothing is skipped in that case.
        if (closing !== undefined) {
            index = closing;
        }
    }

    return { found, spanning };
};

/**
 * How the comment starts that stands in the file for a value that could not be written.
 *
 * @param {string} name - The environment variable.
 *
 * @returns {string} The start of the comment.
 */
const commentPrefix = (name) => `# ${name} could not be written: `;

/**
 * The comments of earlier versions, which went on over a second line: how the first line ends, and
 * the whole second line.
 */
const TWO_LINE_COMMENTS = [
    [
        'the value contains a newline, a single quote and a double quote,',
        '# which dotenv cannot represent. Set it yourself before running.',
    ],
    [
        'one of its values has a comma in it,',
        "# so they can't be told apart in one variable. Give them on the command line instead.",
    ],
];

/**
 * How many lines the wizard's comment about a setting takes up, if one starts here.
 *
 * @param {{text: string}[]} lines - The file's lines.
 * @param {number} index - Where to look.
 * @param {string} name - The environment variable.
 *
 * @returns {number} 1 or 2, or 0 when there is no such comment here.
 */
const commentLength = (lines, index, name) => {
    const { text } = lines[index];

    if (!text.startsWith(commentPrefix(name))) {
        return 0;
    }

    const older = TWO_LINE_COMMENTS.find(([ending]) => text === `${commentPrefix(name)}${ending}`);

    if (older) {
        // Both lines or neither: half a comment left behind would say nothing.
        return lines[index + 1]?.text === older[1] ? 2 : 0;
    }

    return 1;
};

/**
 * Take settings that get no value, and the wizard's own comments about any setting, out of a file.
 *
 * A value that could not be written must not leave an older one in force: the next run would use
 * it (issue #1355). So every assignment of it goes, earlier duplicates and values that span lines
 * included, and the comment takes the place of the last one. A comment from an earlier save goes as
 * well, whatever happens to the setting now.
 *
 * @param {{text: string, eol: string, terminated: boolean}[]} lines - The file's lines.
 * @param {Map<string, {name: string, line?: string, unsaved?: string}>} byName - The entries.
 *
 * @returns {{lines: object[], placed: Set<string>, removed: Set<string>}} The lines left, the
 *     entries that have their line in them already, and the settings whose old value is gone.
 */
const takeOut = (lines, byName) => {
    const gone = new Set();
    const slots = new Map();
    const removed = new Set();
    const assigned = new Set();

    const drop = (name, from, to) => {
        for (let at = from; at <= to; at += 1) gone.add(at);
        slots.set(name, from);
    };

    for (let index = 0; index < lines.length; index += 1) {
        const [, , key, valueFragment] = ASSIGNMENT.exec(lines[index].text) ?? [];

        if (key) {
            const quote = opensQuote(valueFragment);
            const end = (quote && findClosingLine(lines, index, quote)) || index;
            const entry = byName.get(key);

            if (entry && hasValue(entry)) {
                assigned.add(key);
            } else if (entry) {
                drop(key, index, end);
                removed.add(key);
            }

            index = end;
            continue;
        }

        for (const name of byName.keys()) {
            const length = commentLength(lines, index, name);

            if (length > 0) {
                const taken = slots.get(name);
                drop(name, index, index + length - 1);
                // An assignment is the better place for the new line than a comment.
                if (removed.has(name)) slots.set(name, taken);
            }
        }
    }

    const placed = new Set();
    const placedAt = new Map();

    for (const [name, at] of slots) {
        // With an assignment in the file, that line is rewritten instead.
        if (byName.get(name).line && !assigned.has(name)) {
            placedAt.set(at, name);
            placed.add(name);
        }
    }

    return {
        lines: lines.flatMap((line, index) => {
            if (placedAt.has(index)) {
                return [{ ...line, text: byName.get(placedAt.get(index)).line }];
            }

            return gone.has(index) ? [] : [line];
        }),
        placed,
        removed,
    };
};

/**
 * Whether an entry gives its setting a value, rather than a comment or nothing.
 *
 * @param {{line?: string, unsaved?: string}} entry - The entry.
 *
 * @returns {boolean} True when it is an assignment.
 */
const hasValue = (entry) => Boolean(entry.line) && !entry.unsaved;

/**
 * Check that a file without some settings reads as it did before, apart from our own settings.
 *
 * Nothing is saved when it does not. `dotenv` reads some files in ways this module does not
 * follow, such as `NAME: value`, and an old value that stays in force unseen is what this prevents.
 *
 * @param {string} before - The file as it was.
 * @param {string} after - The file to be written.
 * @param {Map<string, object>} byName - The entries.
 *
 * @returns {void}
 *
 * @throws {Error} When an old value is still there, or another setting has changed.
 */
const assertTakenOut = (before, after, byName) => {
    const was = dotenv.parse(Buffer.from(before));
    const is = dotenv.parse(Buffer.from(after));
    const keys = new Set([...Object.keys(was), ...Object.keys(is)]);

    for (const key of keys) {
        const entry = byName.get(key);

        if (entry && !hasValue(entry) && key in is) {
            throw new Error(
                `the old value of ${key} could not be taken out of the file, and the next run would use it. Remove it from the file yourself, and save again.`
            );
        }

        if (!entry && was[key] !== is[key]) {
            throw new Error(
                `${key}, which does not belong to this command, would change. Check the quotes in the file, and save again.`
            );
        }
    }
};

/**
 * The credentials in a file that a placeholder would replace.
 *
 * "No" to writing the credentials must not cost the operator the ones that the file has already
 * (issue #1359). Asked of `dotenv`, so that it is about the value that the next run uses, however
 * it is written.
 *
 * @param {string} current - The file as it is.
 * @param {import('./render-env-file.js').EnvEntry[]} entries - What is going to be applied.
 *
 * @returns {Set<string>} The variables to leave alone.
 */
const credentialsToKeep = (current, entries) => {
    const has = dotenv.parse(Buffer.from(current));

    return new Set(
        entries
            .filter(
                ({ name, line, placeholder }) =>
                    // The placeholder of an earlier save is not a credential.
                    placeholder && has[name] && has[name] !== dotenv.parse(Buffer.from(line))[name]
            )
            .map(({ name }) => name)
    );
};

/** Header written above settings appended to a file that did not have them. */
export const ADDED_HEADER = '# Added by the Butler Sheet Icons wizard';

/**
 * Merge a set of `NAME=value` assignments into an existing file's contents.
 *
 * An entry may also have a comment instead of a value, or no line at all. Then the setting has no
 * value in the file afterwards. And one with a placeholder is left out when the file has a real value.
 *
 * @param {string} current - The existing file contents.
 * @param {import('./render-env-file.js').EnvEntry[]} allEntries - What to apply, already quoted.
 *
 * @returns {{contents: string, updated: string[], added: string[], superseded: string[],
 *     removed: string[], kept: string[]}} The new contents and what changed. `removed` has the
 *     settings that had a value and have none now, `kept` the credentials that were left alone.
 *
 * @throws {Error} When a setting that gets no value can't be taken out safely.
 */
export const mergeEnvContents = (current, allEntries) => {
    const kept = credentialsToKeep(current, allEntries);
    const entries = allEntries.filter((entry) => !kept.has(entry.name));
    const entriesByName = new Map(entries.map((entry) => [entry.name, entry]));
    const { lines, placed, removed } = takeOut(toLines(current), entriesByName);
    const assignments = entries.filter((entry) => entry.line && !placed.has(entry.name));
    const eol = dominantEol(lines);
    const byName = new Map(assignments.map((entry) => [entry.name, entry]));
    const { found, spanning } = locateAssignments(lines, new Set(byName.keys()));

    // What each assignment is meant to read back as, taken from the line itself
    // so the check below cannot drift from what is being written.
    const expected = new Map(
        assignments.map((entry) => [
            entry.name,
            dotenv.parse(Buffer.from(`${entry.line}\n`))[entry.name],
        ])
    );

    const updated = [];
    const added = [];
    const replacements = new Map();

    for (const [name, where] of found) {
        replacements.set(where.line, { ...where, name });
        updated.push(name);
    }

    const out = [];

    for (let index = 0; index < lines.length; index += 1) {
        const replacement = replacements.get(index);

        if (replacement) {
            out.push({
                text: `${replacement.prefix}${byName.get(replacement.name).line}`,
                eol: lines[index].eol,
                terminated: lines[index].terminated,
            });
            continue;
        }

        out.push(lines[index]);
    }

    // A key whose existing value spans lines counts as missing, so the new value
    // is appended rather than written over the old one.
    const missing = assignments.filter((entry) => !found.has(entry.name));

    if (missing.length > 0) {
        const newLines = missing.map((entry) => ({ text: entry.line, eol }));
        const headerAt = out.findIndex((line) => line.text.trim() === ADDED_HEADER);

        added.push(...missing.map((entry) => entry.name));

        if (headerAt === -1) {
            // Trailing blank lines are dropped before appending so the additions
            // do not drift further from the content on each save.
            while (out.length > 0 && out[out.length - 1].text.trim() === '') {
                out.pop();
            }

            out.push({ text: '', eol }, { text: ADDED_HEADER, eol }, ...newLines);
        } else {
            // Directly under the header, rather than after the lines that
            // follow it - those are not necessarily the wizard's, and appending
            // at the end leaves later settings orphaned beneath whatever
            // happened to be last with nothing saying where they came from.
            out.splice(headerAt + 1, 0, ...newLines);
        }
    }

    let contents = out
        .map((line, index) => {
            if (index === out.length - 1) {
                return line.text;
            }

            // A line that had no terminator gains one only because something was
            // appended after it, so it takes the file's convention rather than
            // the placeholder its own entry carries.
            return `${line.text}${line.terminated === false ? eol : line.eol}`;
        })
        .join('');
    const trailing = out.length > 0 ? out[out.length - 1].eol : eol;

    contents = contents.endsWith('\n') ? contents : `${contents}${trailing}`;

    // Check the result rather than trusting the edit. The scan above is a
    // heuristic and dotenv is the authority, and on pathological input the two
    // disagree - a key can appear again inside another key's multiline value,
    // where the scan sees no assignment and dotenv sees the one that wins. When
    // that happens the in-place edit updated an occurrence that is not the
    // effective one, so the value is appended as well; last-one-wins then makes
    // it authoritative regardless of who was right about the structure.
    //
    // This makes "every key we own reads back as the value we meant" true by
    // construction instead of by the scanner being correct, which three rounds
    // of review suggest is not a safe thing to assume.
    const resolved = dotenv.parse(Buffer.from(contents));
    const wrong = assignments.filter((entry) => resolved[entry.name] !== expected.get(entry.name));

    if (wrong.length > 0) {
        contents += wrong.map((entry) => `${entry.line}${eol}`).join('');

        for (const entry of wrong) {
            if (!added.includes(entry.name)) {
                added.push(entry.name);
            }
        }
    }

    if (!entries.every(hasValue)) {
        assertTakenOut(current, contents, entriesByName);
    }

    return {
        contents,
        updated,
        added,
        removed: [...removed],
        kept: [...kept],
        // Left in place because their existing value spans several lines. The
        // new value is in the file and takes effect; the old block is stale and
        // worth telling the operator about.
        superseded: [...spanning],
    };
};
