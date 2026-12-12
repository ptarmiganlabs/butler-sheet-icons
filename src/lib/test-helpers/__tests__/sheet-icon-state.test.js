import { describe, test, expect } from '@jest/globals';
import { sheetTitlesMissingIcon } from '../sheet-icon-state.js';

// The restore assertion of both remove-sheet-icons round-trip suites rests on this helper, and
// those suites run only against a live server. These cases pin its logic where it is cheap to.

const sheet = (id, iconUrl = '') => ({ id, title: `Sheet ${id}`, iconUrl });

describe('sheetTitlesMissingIcon', () => {
    test('accepts icons on sheets that had none before', () => {
        // The case the Cloud suite failed on: 2 of 7 sheets with an icon before, 6 after.
        const before = [sheet('a', 'u'), sheet('b', 'u'), sheet('c'), sheet('d')];
        const after = [sheet('a', 'v'), sheet('b', 'v'), sheet('c', 'v'), sheet('d')];

        expect(sheetTitlesMissingIcon(before, after)).toEqual([]);
    });

    test('names a sheet whose icon did not come back', () => {
        const before = [sheet('a', 'u'), sheet('b', 'u')];
        const after = [sheet('a', 'v'), sheet('b')];

        expect(sheetTitlesMissingIcon(before, after)).toEqual(['Sheet b']);
    });

    test('names a sheet that is gone from the app altogether', () => {
        const before = [sheet('a', 'u'), sheet('b', 'u')];
        const after = [sheet('a', 'v')];

        expect(sheetTitlesMissingIcon(before, after)).toEqual(['Sheet b']);
    });

    test('lists missing sheets in the rank order of the state before', () => {
        const before = [sheet('z', 'u'), sheet('a', 'u'), sheet('m', 'u')];
        const after = [sheet('z'), sheet('a'), sheet('m')];

        expect(sheetTitlesMissingIcon(before, after)).toEqual(['Sheet z', 'Sheet a', 'Sheet m']);
    });

    test('has nothing to report when no sheet had an icon before', () => {
        expect(sheetTitlesMissingIcon([sheet('a'), sheet('b')], [sheet('a'), sheet('b')])).toEqual(
            []
        );
    });
});
