import { describe, expect, test } from '@jest/globals';

import {
    AUTO_QSEOW_SENSE_VERSION,
    DEFAULT_QSEOW_SENSE_VERSION,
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
