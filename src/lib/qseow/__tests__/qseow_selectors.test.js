import { describe, expect, test } from '@jest/globals';

import {
    AUTO_QSEOW_SENSE_VERSION,
    DEFAULT_QSEOW_SENSE_VERSION,
    OLDEST_QSEOW_SENSE_VERSION,
    QSEOW_SENSE_SUPPORT_ENDS,
    QSEOW_SENSE_VERSIONS,
    getQseowHubSelectors,
} from '../qseow-selectors.js';

describe('QSEoW Sense-version selectors', () => {
    test('has a hub user-menu selector for every supported Sense version', () => {
        for (const senseVersion of QSEOW_SENSE_VERSIONS) {
            const selectors = getQseowHubSelectors(senseVersion);

            expect(selectors.userMenuButton).toEqual(expect.stringContaining('xpath/'));
            expect(selectors.legacyLogoutButton).toEqual(expect.stringContaining('xpath/'));
        }
    });

    test('falls back to 2026-Nov, the newest release', () => {
        expect(DEFAULT_QSEOW_SENSE_VERSION).toBe('2026-Nov');
        expect(QSEOW_SENSE_VERSIONS.at(-1)).toBe(DEFAULT_QSEOW_SENSE_VERSION);
    });

    test('knows the last day of support of every release, in the order of the releases', () => {
        const lastDays = Object.values(QSEOW_SENSE_SUPPORT_ENDS);

        for (const day of lastDays) {
            // A day that exists, and not only one that looks like it.
            expect(new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10)).toBe(day);
        }
        expect([...lastDays].sort()).toEqual(lastDays);
        expect(QSEOW_SENSE_VERSIONS[0]).toBe(OLDEST_QSEOW_SENSE_VERSION);
    });

    test('supports a release for 24 months: the month in the label, two years on', () => {
        const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

        for (const [label, day] of Object.entries(QSEOW_SENSE_SUPPORT_ENDS).slice(1)) {
            const [year, month] = day.split('-').map(Number);
            expect(`${year - 2}-${months[month - 1]}`).toBe(label);
        }
    });

    test('still accepts every release, supported or not', () => {
        // Taking one out is a breaking change, and has its own major version.
        expect(QSEOW_SENSE_VERSIONS).toEqual(
            expect.arrayContaining([
                'pre-2022-Nov',
                '2022-Nov',
                '2023-Feb',
                '2023-May',
                '2023-Aug',
                '2023-Nov',
                '2024-Feb',
                '2024-May',
                '2024-Nov',
            ])
        );
        expect(Object.isFrozen(QSEOW_SENSE_VERSIONS)).toBe(true);
    });

    test.each(['2026-May', '2026-Nov'])(
        'maps %s to the modern hub toolbar and its four-item menu',
        (senseVersion) => {
            const selectors = getQseowHubSelectors(senseVersion);

            expect(selectors.userMenuButton).toContain('q-hub-toolbar"]/div[2]/div[5]');
            expect(selectors.legacyLogoutButton).toContain('/li[4]/span[2]');
        }
    );

    test('returns undefined for an unsupported Sense version', () => {
        expect(getQseowHubSelectors('2030-Nov')).toBeUndefined();
    });

    test('auto is no release: it has to be turned into one first', () => {
        expect(QSEOW_SENSE_VERSIONS).not.toContain(AUTO_QSEOW_SENSE_VERSION);
        expect(getQseowHubSelectors(AUTO_QSEOW_SENSE_VERSION)).toBeUndefined();
    });
});
