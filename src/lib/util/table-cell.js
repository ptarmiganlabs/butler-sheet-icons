/**
 * Control characters other than the line break: the C0 set, DEL and the C1 set.
 *
 * Wider than what the `table` package refuses. It lets the escape character through, for coloured
 * cells, and text typed into a collection's description has no business steering the terminal.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

/**
 * Makes a value safe to put in a cell of a `table` table (issue #1293).
 *
 * The package throws `Table data must not contain control characters` for the whole table when one
 * cell has a tab in it, so a single collection with a tab in its description hid all the others.
 * Each such character becomes a space. Line breaks stay: the package draws them as such.
 *
 * For display only. The JSON output and the values a run uses must keep the original text.
 *
 * @param {unknown} value - The cell's value.
 *
 * @returns {unknown} The text with control characters replaced, or the value itself when it is not
 *     a string.
 */
export const tableCell = (value) =>
    typeof value === 'string'
        ? value.replaceAll('\r\n', '\n').replace(CONTROL_CHARACTERS, ' ')
        : value;
