import { describe, test, expect, beforeEach, afterEach } from '@jest/globals';

import {
    RUN_EXIT_CODES,
    RUN_OUTCOMES,
    APP_OUTCOMES,
    createRunOutcome,
    isRunOutcome,
    gradeRun,
    isSheetFailure,
    markSheetFailure,
} from '../run-outcome.js';
import { markInterrupted, resetInterruptState } from '../interrupt.js';

beforeEach(() => {
    resetInterruptState();
});

afterEach(() => {
    resetInterruptState();
});

describe('the exit-code table (issue #1090)', () => {
    test('is pinned: changing a number is a breaking change under issue #1101', () => {
        // If this fails, the change needs a `feat!` commit, a major release and the doc site's
        // exit-code table updated - not a new expected value here.
        expect(RUN_EXIT_CODES).toEqual({ SUCCESS: 0, FAILED: 1, PARTIAL: 2 });
    });

    test('lists the run and app outcome words the JSON report documents', () => {
        expect(Object.values(RUN_OUTCOMES)).toEqual([
            'success',
            'partial',
            'failed',
            'not-started',
            'interrupted',
        ]);
        expect(Object.values(APP_OUTCOMES)).toEqual([
            'success',
            'partial',
            'failed',
            'interrupted',
        ]);
    });
});

describe('createRunOutcome', () => {
    test('derives succeeded from the other counts, so it cannot disagree with them', () => {
        const outcome = createRunOutcome({ selected: 5, attempted: 4, failed: 1, abandoned: 1 });

        expect(outcome.succeeded).toBe(2);
    });

    test('defaults the counts a plain run never sets', () => {
        expect(createRunOutcome({ selected: 1, attempted: 1, failed: 0 })).toMatchObject({
            partial: 0,
            abandoned: 0,
            stopped: false,
            interrupted: false,
        });
    });

    test('is recognised as a run outcome, and the plain results other commands return are not', () => {
        expect(isRunOutcome(createRunOutcome({ selected: 0, attempted: 0, failed: 0 }))).toBe(true);
        expect(isRunOutcome(true)).toBe(false);
        expect(isRunOutcome(false)).toBe(false);
        expect(isRunOutcome(null)).toBe(false);
        expect(isRunOutcome({ attempted: 1 })).toBe(false);
        expect(isRunOutcome([])).toBe(false);
    });

    test('survives being copied, so a re-stamped outcome is still one', () => {
        const outcome = createRunOutcome({ selected: 1, attempted: 1, failed: 0 });

        expect(isRunOutcome({ ...outcome })).toBe(true);
    });
});

describe('gradeRun', () => {
    const grade = (counts) => gradeRun(createRunOutcome(counts));

    test('every app processed: success, 0', () => {
        expect(grade({ selected: 3, attempted: 3, failed: 0 })).toEqual({
            outcome: 'success',
            exitCode: 0,
        });
    });

    test('some apps failed and some succeeded: partial, 2', () => {
        expect(grade({ selected: 50, attempted: 50, failed: 1 })).toEqual({
            outcome: 'partial',
            exitCode: 2,
        });
    });

    test('every app failed: failed, 1', () => {
        expect(grade({ selected: 3, attempted: 3, failed: 3 })).toEqual({
            outcome: 'failed',
            exitCode: 1,
        });
    });

    test('nothing selected: not started, 1', () => {
        expect(grade({ selected: 0, attempted: 0, failed: 0 })).toEqual({
            outcome: 'not-started',
            exitCode: 1,
        });
    });

    test('the run stopped itself: failed, 1, even after apps that succeeded', () => {
        // A failed owner restore under --change-app-owner (issue #1209). An app may be left with
        // the wrong owner, so a pipeline must not read this as "mostly fine".
        expect(grade({ selected: 4, attempted: 2, failed: 1, stopped: true })).toEqual({
            outcome: 'failed',
            exitCode: 1,
        });
    });

    test('partly done apps count as accomplished, and make the run partial', () => {
        // Not produced before issue #1096; graded already so that change needs no second
        // exit-code decision.
        expect(grade({ selected: 1, attempted: 1, failed: 0, partial: 1 })).toEqual({
            outcome: 'partial',
            exitCode: 2,
        });
        expect(grade({ selected: 2, attempted: 2, failed: 1, partial: 1 })).toEqual({
            outcome: 'partial',
            exitCode: 2,
        });
    });

    test('an interrupted run takes the signal code, whatever the counts say', () => {
        markInterrupted('SIGTERM');

        expect(grade({ selected: 3, attempted: 1, failed: 0, interrupted: true })).toEqual({
            outcome: 'interrupted',
            exitCode: 143,
        });
    });

    test('interrupted wins over a run that had not started an app yet', () => {
        markInterrupted('SIGINT');

        expect(grade({ selected: 3, attempted: 0, failed: 0, interrupted: true })).toEqual({
            outcome: 'interrupted',
            exitCode: 130,
        });
    });

    test('never grades a code outside the table or the signal codes', () => {
        const seen = new Set();
        for (const attempted of [0, 1, 2]) {
            for (let failed = 0; failed <= attempted; failed += 1) {
                for (const stopped of [false, true]) {
                    seen.add(grade({ selected: 2, attempted, failed, stopped }).exitCode);
                }
            }
        }

        expect([...seen].sort()).toEqual([0, 1, 2]);
    });
});

describe('markSheetFailure and isSheetFailure (issue #1096)', () => {
    test('marks the error itself and returns it', () => {
        const err = new Error('Failed to update 1 of 3 sheet(s) in app a');

        expect(markSheetFailure(err, 1)).toBe(err);
        expect(err.sheetsFailed).toBe(1);
        expect(isSheetFailure(err)).toBe(true);
    });

    test('an unmarked error, or one marked with no failed sheet, is not a sheet failure', () => {
        expect(isSheetFailure(new Error('Socket closed'))).toBe(false);
        expect(isSheetFailure(markSheetFailure(new Error('x'), 0))).toBe(false);
        expect(isSheetFailure(Object.assign(new Error('x'), { sheetsFailed: '2' }))).toBe(false);
    });

    test('survives a thrown non-error', () => {
        expect(isSheetFailure(null)).toBe(false);
        expect(isSheetFailure(undefined)).toBe(false);
        expect(isSheetFailure('Failed to update 1 of 3 sheet(s)')).toBe(false);
    });

    test('reads the error only, never its cause', () => {
        // Something that wraps a sheet failure went wrong around the sheets, so the app failed.
        const inner = markSheetFailure(new Error('Failed to update 1 of 3 sheet(s)'), 1);
        const outer = new Error('Failed to update sheet thumbnails in app a', { cause: inner });

        expect(isSheetFailure(outer)).toBe(false);
    });
});
