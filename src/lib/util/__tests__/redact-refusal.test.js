import { describe, test, expect } from '@jest/globals';
import { Command, InvalidArgumentError, Option } from 'commander';

import { redactRefusal } from '../redact-refusal.js';

const SECRET = 'hunter2';

describe('redactRefusal (issue #1267)', () => {
    const ENV_VAR = 'BSI_TEST_REFUSED_HOST';

    /**
     * What Commander prints when it refuses a command line, before anything is taken out of it. Taken
     * from Commander rather than typed here, so that a new version of it that words an error
     * differently fails these tests instead of printing passwords again.
     *
     * @param {string[]} args - The command line.
     * @param {string} [fromEnv] - A value for the option's environment variable.
     *
     * @returns {string} The error.
     */
    const refusalOf = (args, fromEnv) => {
        let written = '';
        const leaf = new Command('create-sheet-thumbnails')
            .exitOverride()
            .configureOutput({ writeErr: (text) => (written += text) })
            .option('--apikey <key>', 'key')
            .addOption(
                new Option('--host <host>', 'server').env(ENV_VAR).argParser((value) => {
                    throw new InvalidArgumentError(`"${value}" is not a host.`);
                })
            )
            .action(() => {});
        const root = new Command('bsi').addCommand(leaf);

        if (fromEnv !== undefined) {
            process.env[ENV_VAR] = fromEnv;
        }

        try {
            expect(() => root.parse([leaf.name(), ...args], { from: 'user' })).toThrow();
        } finally {
            delete process.env[ENV_VAR];
        }

        return written;
    };

    const CREDENTIALS = [
        ['behind a scheme', `https://admin:${SECRET}@sense.example.com`],
        ['without a scheme', `admin:${SECRET}@sense.example.com`],
        ['behind // alone', `//admin:${SECRET}@sense.example.com`],
        ['with one slash missing', `https:admin:${SECRET}@sense.example.com`],
        ['with an @ in the password', `https://admin:p@${SECRET}@sense.example.com`],
        ['with a space in the password', `https://admin:my ${SECRET}@sense.example.com`],
        ['with a slash in the password', `admin:12/${SECRET}@sense.example.com`],
        ['with a quote in the password', `https://admin:p'${SECRET}@sense.example.com`],
        ['with a line break in the password', `https://admin:p\n${SECRET}@sense.example.com`],
        ['with a user name alone', `https://${SECRET}@sense.example.com`],
        ['cut short, behind a scheme', `https://admin:${SECRET}`],
        ['cut short, without a scheme', `admin:${SECRET}`],
        ['cut short, digits first', `admin:12${SECRET}`],
        ['cut short, with a # first', `admin:#${SECRET}`],
    ];

    test.each(CREDENTIALS)('a refused value with credentials %s is left out', (_name, value) => {
        const typed = refusalOf(['--host', value]);
        const fromEnv = refusalOf([], value);

        // Commander's own text has it, or there would be nothing to test.
        expect(typed).toContain(SECRET);
        expect(fromEnv).toContain(SECRET);

        expect(redactRefusal(typed)).toBe(
            `error: option '--host <host>' argument '[REDACTED]' is invalid. "[REDACTED]" is not a host.\n`
        );
        expect(redactRefusal(fromEnv)).toBe(
            `error: option '--host <host>' value '[REDACTED]' from env '${ENV_VAR}' is invalid. "[REDACTED]" is not a host.\n`
        );
    });

    test.each([
        ['a path', 'https://sense.example.com/form/hub'],
        ['a port', 'https://sense.example.com:8443'],
        ['a port and a path', 'sense.example.com:8443/hub'],
        ['a port and a query', 'sense.example.com:8443?lang=sv'],
        ['a plain word', 'five'],
        ['nothing', ''],
    ])('a refused value with %s is still shown, because it helps', (_name, value) => {
        const typed = refusalOf(['--host', value]);
        const fromEnv = refusalOf([], value);

        expect(typed).toContain(`'${value}'`);
        expect(redactRefusal(typed)).toBe(typed);
        expect(fromEnv).toContain(`'${value}'`);
        expect(redactRefusal(fromEnv)).toBe(fromEnv);
    });

    test('a secret in the query of a refused address is left out, as in the log', () => {
        expect(
            redactRefusal(refusalOf(['--host', `https://sense.example.com/hub?token=${SECRET}`]))
        ).toContain("argument 'https://sense.example.com/hub?token=[REDACTED]");
    });

    test.each([
        ['a mistyped name', `--apikye=${SECRET}`, '--apikye=[REDACTED]'],
        ['a name of another command', `--logonpwd=${SECRET}`, '--logonpwd=[REDACTED]'],
        ['a quote in the value', `--apikye=a'${SECRET}'b`, '--apikye=[REDACTED]'],
        ['a = in the value', `--apikye=a=${SECRET}`, '--apikye=[REDACTED]'],
        ['a forgotten space', `--apikey${SECRET}`, '--apikey[REDACTED]'],
        ['a forgotten space and a = in the value', `--logonpwd${SECRET}=x`, '--logonpwd[REDACTED]'],
    ])('an unknown option with %s keeps its name and loses its value', (_name, typed, shown) => {
        const refusal = refusalOf([typed]);

        expect(refusal).toContain(SECRET);
        expect(redactRefusal(refusal)).toContain(`error: unknown option '${shown}'`);
        expect(redactRefusal(refusal)).not.toContain(SECRET);
    });

    test('an unknown option without a value is left alone, suggestion included', () => {
        const refusal = refusalOf(['--apikye', SECRET]);

        expect(refusal).toBe("error: unknown option '--apikye'\n(Did you mean --apikey?)\n");
        expect(redactRefusal(refusal)).toBe(refusal);
    });

    test.each([
        ['one', [SECRET], 1],
        ['several', ['my', `${SECRET}.`, 'x: y.'], 3],
    ])('stray words are counted but not listed: %s', (_name, words, count) => {
        const refusal = refusalOf(words);

        expect(refusal).toContain(SECRET);
        expect(redactRefusal(refusal)).toBe(
            `error: too many arguments for 'create-sheet-thumbnails'. Expected 0 arguments but got ${count}. A value with a space in it needs quotes around it.\n`
        );
    });

    test('an error with nothing typed in it is left alone', () => {
        const missing = refusalOf(['--apikey']);

        expect(missing).toBe("error: option '--apikey <key>' argument missing\n");
        expect(redactRefusal(missing)).toBe(missing);
    });
});
