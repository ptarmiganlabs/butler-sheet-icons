import { describe, test, expect } from '@jest/globals';
import { table } from 'table';

import { tableCell } from '../table-cell.js';

describe('tableCell', () => {
    test.each([
        ['a tab', 'a\tb', 'a b'],
        ['a carriage return on its own', 'a\rb', 'a b'],
        ['an escape sequence', 'a\u001B[31mb', 'a [31mb'],
        ['a C1 control character', 'a\u009Bb', 'a b'],
        ['a line break', 'a\nb', 'a\nb'],
        ['a Windows line break', 'a\r\nb', 'a\nb'],
        ['ordinary text', 'Försäljning – 売上', 'Försäljning – 売上'],
    ])('handles %s', (_name, value, expected) => {
        expect(tableCell(value)).toBe(expected);
    });

    test.each([[undefined], [null], [3], [true]])('leaves %s alone', (value) => {
        expect(tableCell(value)).toBe(value);
    });

    test('leaves nothing that the table package refuses', () => {
        // Run against the real package, whose rule this exists for: if an upgrade widens what it
        // refuses, this is where it shows.
        const everyCode = Array.from(
            { length: 0xa0 },
            (_, code) => `x${String.fromCharCode(code)}`
        );

        expect(() => table([['a\tb']])).toThrow('control characters');
        expect(() => table(everyCode.map((text) => [tableCell(text)]))).not.toThrow();
    });
});
