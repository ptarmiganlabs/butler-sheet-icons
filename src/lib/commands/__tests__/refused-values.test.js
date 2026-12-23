import { describe, test, expect } from '@jest/globals';

import { everyLeafCommand } from '../../interactive/command-tree.js';
import { stampCommandErrors } from '../../util/early-stop.js';

/**
 * No option may repeat a password it refuses (issue #1267).
 *
 * `--host` and `--tenanturl` are where it happened, but Commander puts the refused value in the error
 * of every option that has a parser, and a parser can repeat it in a message of its own. So this asks
 * all of them, on the command line and from their environment variables, and a new option is covered
 * from the moment it is added.
 */

const PASSWORD = 'hunter2';

// Without a scheme, because the log redactor already knows `https://user:password@host`.
const VALUE = `admin:${PASSWORD}@sense.example.com`;

/**
 * Gives a command line to a command that is not run, whatever it makes of it.
 *
 * @param {import('commander').Command} command - The command.
 * @param {string[]} args - The command line.
 *
 * @returns {{error: string, shown: string}} The error as Commander has it, and what a user sees.
 */
const refuse = (command, args) => {
    let shown = '';
    let error = '';

    command
        .exitOverride()
        .configureOutput({ writeErr: (text) => (shown += text) })
        .action(() => {});
    stampCommandErrors(command, {
        stamp: 'bsi 1.0.0',
        isTerminal: () => false,
        announce: () => {},
    });

    try {
        command.parse(args, { from: 'user' });
    } catch (err) {
        error = err.message;
    }

    return { error, shown };
};

/**
 * Gives `VALUE` to every option that can refuse one, in both ways it can arrive.
 *
 * @returns {Array<{name: string, error: string, shown: string}>} What came of it.
 */
const refuseEverywhere = () => {
    const results = [];

    for (const { path, command } of everyLeafCommand()) {
        for (const { long, envVar } of command.options.filter((option) => option.parseArg)) {
            results.push({ name: `${path} ${long}`, ...refuse(command, [long, VALUE]) });

            if (envVar) {
                const before = process.env[envVar];
                process.env[envVar] = VALUE;

                try {
                    results.push({ name: `${path} ${envVar}`, ...refuse(command, []) });
                } finally {
                    if (before === undefined) {
                        delete process.env[envVar];
                    } else {
                        process.env[envVar] = before;
                    }
                }
            }
        }
    }

    return results;
};

describe('a refused value that has a password in it (issue #1267)', () => {
    const results = refuseEverywhere();

    test('is not repeated by any option', () => {
        expect(results.filter(({ shown }) => shown.includes(PASSWORD))).toEqual([]);
    });

    test('is refused by the options that take a host, or the test above would prove nothing', () => {
        const refused = results
            .filter(({ error }) => error.includes(PASSWORD))
            .map(({ name }) => name);

        expect(refused).toEqual(
            expect.arrayContaining([
                'qseow create-sheet-thumbnails --host',
                'qseow create-sheet-thumbnails BSI_QSEOW_CST_HOST',
                'qseow remove-sheet-icons --host',
                'qscloud create-sheet-thumbnails --tenanturl',
                'qscloud create-sheet-thumbnails BSI_QSCLOUD_CST_TENANTURL',
                'qscloud remove-sheet-icons --tenanturl',
                'qscloud list-collections --tenanturl',
            ])
        );
    });
});
