import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import {
    startStdinStop,
    releaseStdinStop,
    isStdinStopActive,
    setStdinStopTarget,
    applyStopOnStdin,
    MAX_PENDING_CHARS,
} from '../stdin-stop.js';
import { buildStopOnStdinOption, isStopOnStdinOption } from '../../commands/helpers.js';
import { markInterrupted, resetInterruptState } from '../interrupt.js';

// `--stop-on-stdin` (issue #1258): the line reader, its release, and the command-line checks.
// The whole path, from a parent's `stop` to exit 143 and the report, is in run-contract.test.js,
// on all three platforms.

let stream;
let onStop;
let logger;

/**
 * Lets the stream deliver what was written: `data` and `end` arrive on later ticks.
 *
 * @returns {Promise<void>} Settles on the next turn of the event loop.
 */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const start = (overrides = {}) => startStdinStop({ stream, onStop, logger, ...overrides });

beforeEach(() => {
    stream = new PassThrough();
    onStop = jest.fn();
    logger = { warn: jest.fn() };
});

afterEach(() => {
    releaseStdinStop();
    setStdinStopTarget(null);
    resetInterruptState();
});

describe('what counts as a stop', () => {
    test.each([
        ['stop', 'stop\n'],
        ['a Windows line', 'stop\r\n'],
        ['capitals', 'STOP\n'],
        ['surrounding spaces and tabs', '  \tStop \n'],
        ['a byte-order mark in front', '﻿stop\r\n'],
    ])('%s', async (_label, text) => {
        start();

        stream.write(text);
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('a line split across writes', async () => {
        start();

        stream.write('st');
        await settle();
        expect(onStop).not.toHaveBeenCalled();

        stream.write('op\n');
        await settle();
        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('every stop line counts: the second is what exits at once', async () => {
        start();

        stream.write('stop\nstop\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(2);
    });

    test('blank lines are not stops, and not worth a warning', async () => {
        start();

        stream.write('\n\r\n   \n');
        await settle();

        expect(onStop).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();
    });
});

describe('other lines', () => {
    test('are ignored, with one warning per run', async () => {
        start();

        stream.write('halt\nstopp\nplease stop\n');
        await settle();

        expect(onStop).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn.mock.calls[0][0]).toContain('--stop-on-stdin stops the run on the line');
    });

    test('a stop after them still counts', async () => {
        start();

        stream.write('hello\nstop\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('text with no line break is dropped once it passes the cap, and a stop still works', async () => {
        start();

        stream.write('x'.repeat(MAX_PENDING_CHARS + 1));
        await settle();
        expect(logger.warn).toHaveBeenCalledTimes(1);

        stream.write('\nstop\n');
        await settle();
        // The dropped text's line break leaves an empty line, then the stop.
        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('the rest of a dropped line is part of it, not a stop of its own', async () => {
        start();

        stream.write('x'.repeat(MAX_PENDING_CHARS + 1));
        await settle();
        stream.write('x'.repeat(MAX_PENDING_CHARS + 1));
        await settle();
        stream.write('stop\n');
        await settle();
        expect(onStop).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);

        stream.write('stop\n');
        await settle();
        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('a dropped line that never ends is not a stop at the close, but the close is', async () => {
        start();

        stream.write('x'.repeat(MAX_PENDING_CHARS + 1));
        await settle();
        stream.end('stop');
        await settle();

        // One stop, from the close itself: `stop` was the tail of the dropped line.
        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('a line over the cap is not a stop when it arrives whole either', async () => {
        // The same line as above, in one write: whether it counts must not depend on how the
        // pipe happened to split it.
        start();

        stream.write(`${' '.repeat(MAX_PENDING_CHARS + 1)}stop\n`);
        await settle();

        expect(onStop).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    test('text up to the cap is kept, so a stop at its end still counts', async () => {
        start();

        stream.write(`${' '.repeat(MAX_PENDING_CHARS - 'stop'.length)}stop`);
        await settle();
        stream.write('\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    test('a logger that throws does not stop the reader', async () => {
        logger.warn.mockImplementation(() => {
            throw new Error('the console is gone');
        });
        start();

        stream.write('hello\nstop\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });
});

describe('standard input closing', () => {
    test('before any stop is a stop: the program that started the run is gone', async () => {
        start();

        stream.end();
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('after a stop changes nothing: one stop was asked for, not an immediate exit', async () => {
        start();

        stream.end('stop\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('a last line with no line break still counts, once', async () => {
        start();

        stream.end('stop');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('after another line is still a stop', async () => {
        start();

        stream.end('hello\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('after a signal is not a stop: one Ctrl-C reaching parent and run alike is one stop', async () => {
        // A parent and Butler Sheet Icons in one terminal both get the Ctrl-C. When the parent
        // dies of it first, its end of the pipe closes while the run is still shutting down.
        start({ isStopped: undefined });
        markInterrupted('SIGINT');

        stream.end();
        await settle();

        expect(onStop).not.toHaveBeenCalled();
    });

    test('an explicit stop after a signal still counts: that is the second request', async () => {
        start({ isStopped: () => true });

        stream.write('stop\n');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('a check that throws leaves a close counting as a stop', async () => {
        start({
            isStopped: () => {
                throw new Error('unreadable');
            },
        });

        stream.end();
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('a broken pipe is treated as a close', async () => {
        start();

        stream.emit('error', Object.assign(new Error('read EPIPE'), { code: 'EPIPE' }));
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });

    test('an error and then an end make one stop, not two', async () => {
        start();

        stream.emit('error', new Error('read ECONNRESET'));
        stream.emit('end');
        await settle();

        expect(onStop).toHaveBeenCalledTimes(1);
    });
});

describe('the release, on every way out of a run', () => {
    test('takes the listeners off and closes the stream, so it holds nothing open', () => {
        start();
        expect(isStdinStopActive()).toBe(true);

        expect(releaseStdinStop()).toBe(true);

        expect(isStdinStopActive()).toBe(false);
        expect(stream.destroyed).toBe(true);
        expect(stream.listenerCount('data')).toBe(0);
        expect(stream.listenerCount('end')).toBe(0);
    });

    test('a stop or a close after it reaches nobody', async () => {
        start();
        releaseStdinStop();

        stream.emit('data', 'stop\n');
        stream.emit('end');
        await settle();

        expect(onStop).not.toHaveBeenCalled();
    });

    test('a late stream error after it is not an uncaught one', () => {
        start();
        releaseStdinStop();

        expect(() => stream.emit('error', new Error('late'))).not.toThrow();
    });

    test('is a no-op when nothing was started, and when called twice', () => {
        expect(releaseStdinStop()).toBe(false);

        start();
        expect(releaseStdinStop()).toBe(true);
        expect(releaseStdinStop()).toBe(false);
    });

    test('one reader at a time', () => {
        expect(start()).toBe(true);
        expect(start({ stream: new PassThrough() })).toBe(false);
    });
});

describe('where a stop goes by default', () => {
    test('to the target the signal handler connected', async () => {
        const target = jest.fn();
        setStdinStopTarget(target);
        startStdinStop({ stream, logger });

        stream.write('stop\n');
        await settle();

        expect(target).toHaveBeenCalledTimes(1);
    });

    test('nowhere, quietly, with none connected', async () => {
        startStdinStop({ stream, logger });

        stream.write('stop\n');
        await expect(settle()).resolves.toBeUndefined();
    });

    test('read when the stop arrives, not when the reader starts', async () => {
        startStdinStop({ stream, logger });
        const target = jest.fn();
        setStdinStopTarget(target);

        stream.write('stop\n');
        await settle();

        expect(target).toHaveBeenCalledTimes(1);
    });
});

describe('applying the option for a run command', () => {
    const commandWith = ({ source = 'cli', envVar = 'BSI_QSEOW_CST_STOP_ON_STDIN' } = {}) => ({
        options: [{ long: '--stop-on-stdin', envVar }],
        getOptionValueSource: jest.fn(() => source),
        error: jest.fn((message) => {
            throw new Error(message);
        }),
    });

    test('off: standard input is not touched', () => {
        const startReader = jest.fn();

        expect(
            applyStopOnStdin({ stopOnStdin: false }, commandWith(), { start: startReader })
        ).toBe(false);
        expect(applyStopOnStdin({}, commandWith(), { start: startReader })).toBe(false);
        expect(startReader).not.toHaveBeenCalled();
    });

    test('on, with a pipe: the reader starts on it', () => {
        const startReader = jest.fn();
        const pipe = { isTTY: false };

        expect(
            applyStopOnStdin({ stopOnStdin: true }, commandWith(), {
                stream: pipe,
                start: startReader,
            })
        ).toBe(true);
        expect(startReader).toHaveBeenCalledWith({ stream: pipe });
    });

    test('on, at a terminal: refused, and the reader never starts', () => {
        const startReader = jest.fn();
        const command = commandWith();

        expect(() =>
            applyStopOnStdin({ stopOnStdin: true }, command, {
                stream: { isTTY: true },
                start: startReader,
            })
        ).toThrow(
            "error: option '--stop-on-stdin' needs standard input to be a pipe from the program that starts this run, not a terminal. At a terminal, press Ctrl-C to stop a run."
        );
        expect(startReader).not.toHaveBeenCalled();
    });

    test('on, with -i: refused, because the wizard reads standard input', () => {
        const startReader = jest.fn();

        expect(() =>
            applyStopOnStdin({ stopOnStdin: true, interactive: true }, commandWith(), {
                stream: { isTTY: false },
                start: startReader,
            })
        ).toThrow("error: option '--stop-on-stdin' cannot be used with option '-i, --interactive'");
        expect(startReader).not.toHaveBeenCalled();
    });

    test('set in the environment, the refusal names the variable the operator never typed', () => {
        expect(() =>
            applyStopOnStdin({ stopOnStdin: true }, commandWith({ source: 'env' }), {
                stream: { isTTY: true },
                start: jest.fn(),
            })
        ).toThrow('error: environment variable BSI_QSEOW_CST_STOP_ON_STDIN needs standard input');
    });
});

describe('the option itself', () => {
    const ENV = 'BSI_TEST_STOP_ON_STDIN';

    const parse = (args, envValue) => {
        if (envValue === undefined) {
            delete process.env[ENV];
        } else {
            process.env[ENV] = envValue;
        }

        const program = new Command()
            .exitOverride()
            .configureOutput({ writeErr: () => {} })
            .addOption(buildStopOnStdinOption(ENV));
        program.parse(args, { from: 'user' });
        return program.opts().stopOnStdin;
    };

    afterEach(() => {
        delete process.env[ENV];
    });

    test.each([
        ['absent', [], undefined, false],
        ['a bare flag', ['--stop-on-stdin'], undefined, true],
        ['=false', ['--stop-on-stdin', 'false'], undefined, false],
        ['true in the environment', [], 'true', true],
        // A bare boolean flag would be on whenever the variable exists. This one is declared with
        // an optional value, so `false` means off.
        ['false in the environment', [], 'false', false],
        ['empty in the environment', [], '', false],
    ])('%s', (_label, args, envValue, expected) => {
        expect(parse(args, envValue)).toBe(expected);
    });

    test('a value that is not true or false is refused', () => {
        expect(() => parse(['--stop-on-stdin', 'maybe'])).toThrow('is not a true/false value');
    });

    test('is the option the wizard leaves out', () => {
        expect(isStopOnStdinOption(buildStopOnStdinOption(ENV))).toBe(true);
        expect(isStopOnStdinOption({ long: '--dry-run' })).toBe(false);
        expect(isStopOnStdinOption(undefined)).toBe(false);
    });
});
