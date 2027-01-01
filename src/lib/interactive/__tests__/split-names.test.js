import { describe, test, expect } from '@jest/globals';
import { joinNames, splitNames } from '../validators.js';

describe('splitNames', () => {
    test.each([
        ['Sales overview, Margins', ['Sales overview', 'Margins']],
        ['  Sales overview  ', ['Sales overview']],
        ['"Sales overview"', ['Sales overview']],
        ['"Margins, 2026", Sales overview', ['Margins, 2026', 'Sales overview']],
        ['"Margins, 2026" ,Sales', ['Margins, 2026', 'Sales']],
        ['"Say ""hi"", now", b', ['Say "hi", now', 'b']],
        ['"  edge "', ['  edge ']],
        // Not around a whole name, so the marks are part of it.
        ['"Best" sellers, b', ['"Best" sellers', 'b']],
        ['5" pipes, 6" pipes', ['5" pipes', '6" pipes']],
        ['"never closed, b', ['"never closed', 'b']],
        ['"', ['"']],
        [',a,, b ,', ['a', 'b']],
        ['"", " ", a', ['a']],
        ['', []],
        ['   ', []],
        [undefined, []],
    ])('%j', (text, names) => {
        expect(splitNames(text)).toEqual(names);
    });
});

describe('joinNames', () => {
    test('puts quotes only where they are needed', () => {
        expect(joinNames(['Sales overview', '5" pipes', 'Margins, 2026'])).toBe(
            'Sales overview, 5" pipes, "Margins, 2026"'
        );
    });

    test('is read as the same names, whatever they are', () => {
        // Deterministic, so a failure can be repeated. The characters that mean something, often.
        let seed = 1354;
        const below = (limit) => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return Math.floor((seed / 2147483648) * limit);
        };
        const characters = [
            '"',
            '"',
            ',',
            ',',
            ' ',
            ' ',
            'a',
            'B',
            "'",
            '\\',
            '\n',
            '\t',
            'å',
            '-',
        ];

        for (let round = 0; round < 20000; round += 1) {
            const names = Array.from({ length: below(5) }, () =>
                Array.from({ length: 1 + below(6) }, () => characters[below(14)]).join('')
            ).filter((name) => name.trim() !== '');

            const text = joinNames(names);
            if (JSON.stringify(splitNames(text)) !== JSON.stringify(names)) {
                // Only then, as 20 000 matchers are slow.
                expect({ text, names: splitNames(text) }).toEqual({ text, names });
            }
        }
    });
});
