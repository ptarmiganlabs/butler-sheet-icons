import { describe, test, expect } from '@jest/globals';

import { findTagProblems } from '../tagged-apps.js';

// The live suite makes a real run only when this finds nothing, and it runs only against a live
// server. So the check itself is tested here.

const TAG = 'Nightly';
const SALES = { id: '11111111-1111-4111-8111-111111111111', name: 'Sales' };
const FINANCE = { id: '22222222-2222-4222-8222-222222222222', name: 'Finance' };
const PAYROLL = { id: '33333333-3333-4333-8333-333333333333', name: 'Payroll' };

describe('findTagProblems', () => {
    test('finds nothing when the tag selects the expected apps, in any order', () => {
        expect(findTagProblems(TAG, [SALES.id, FINANCE.id], [FINANCE, SALES])).toEqual([]);
    });

    test('names an app that the tag selects and nobody expects', () => {
        expect(findTagProblems(TAG, [SALES.id, FINANCE.id], [SALES, PAYROLL, FINANCE])).toEqual([
            `The tag "Nightly" also selects "Payroll" (${PAYROLL.id}), and a real run would replace its thumbnails`,
        ]);
    });

    test('names an expected app that the tag does not select', () => {
        expect(findTagProblems(TAG, [SALES.id, FINANCE.id], [SALES])).toEqual([
            `The tag "Nightly" does not select app ${FINANCE.id}, which should carry it`,
        ]);
    });

    test('wants at least two different apps', () => {
        const tooFew = 'At least two different apps have to be expected';

        expect(findTagProblems(TAG, [], [])).toEqual([tooFew]);
        expect(findTagProblems(TAG, [SALES.id], [SALES])).toEqual([tooFew]);
        expect(findTagProblems(TAG, [SALES.id, SALES.id], [SALES])).toEqual([
            `App ${SALES.id} is expected more than once`,
            tooFew,
        ]);
    });

    test('names an app that is expected twice, also when there are enough others', () => {
        expect(findTagProblems(TAG, [SALES.id, FINANCE.id, SALES.id], [SALES, FINANCE])).toEqual([
            `App ${SALES.id} is expected more than once`,
        ]);
    });
});
