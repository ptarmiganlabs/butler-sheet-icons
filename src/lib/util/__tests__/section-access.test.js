import { jest, describe, test, expect, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        error: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
    },
}));

const { logger } = await import('../../../globals.js');
const { readSectionAccess } = await import('../section-access.js');

// What Qlik Sense November 2026 reports as its engine version.
const NEW_ENGINE = '12.2941.5';

/**
 * An open app whose properties are these.
 *
 * @param {object} [properties] - The properties beside the ones every app has.
 *
 * @returns {object} The app.
 */
const appWith = (properties = {}) => ({
    getAppProperties: jest.fn().mockResolvedValue({ qTitle: 'Sales', ...properties }),
});

beforeEach(() => {
    jest.clearAllMocks();
});

describe('readSectionAccess (issue #1105)', () => {
    test.each([true, false])('hands on what the engine says: %s', async (qHasSectionAccess) => {
        // From an old engine too: a value that is there needs no knowledge of versions.
        for (const version of [NEW_ENGINE, '12.170.2', undefined]) {
            await expect(readSectionAccess(appWith({ qHasSectionAccess }), version)).resolves.toBe(
                qHasSectionAccess
            );
        }
        expect(logger.verbose).not.toHaveBeenCalled();
    });

    test.each([NEW_ENGINE, '12.612.0', '12.1000.3', '13.0.0'])(
        'a missing property means no from engine %s, which leaves out what is false',
        async (version) => {
            await expect(readSectionAccess(appWith(), version)).resolves.toBe(false);
            expect(logger.verbose).not.toHaveBeenCalled();
        }
    );

    test.each(['12.611.9', '12.170.2', '11.2000.0', '', 'unknown', undefined, null])(
        'a missing property is not known from engine %s, which may not have it at all',
        async (version) => {
            await expect(readSectionAccess(appWith(), version)).resolves.toBeNull();
            expect(logger.verbose).toHaveBeenCalledWith(
                `Engine version ${version} does not say whether an app uses section access`
            );
        }
    );

    test.each([null, 'true', 1, {}])(
        'a value that is neither yes nor no is not known, not no: %j',
        async (qHasSectionAccess) => {
            await expect(
                readSectionAccess(appWith({ qHasSectionAccess }), NEW_ENGINE)
            ).resolves.toBeNull();
        }
    );

    test('properties that cannot be read are not known, and the reason is logged', async () => {
        const app = {
            getAppProperties: jest.fn().mockRejectedValue(new Error('Access is denied')),
        };

        await expect(readSectionAccess(app, NEW_ENGINE)).resolves.toBeNull();
        expect(logger.verbose).toHaveBeenCalledWith(
            'Could not read whether the app uses section access: Access is denied'
        );
    });

    test.each([
        ['an app without the call', {}],
        ['an answer without properties', { getAppProperties: async () => undefined }],
        ['a rejection without an error', { getAppProperties: () => Promise.reject() }],
    ])('never throws: %s', async (_what, app) => {
        await expect(readSectionAccess(app, NEW_ENGINE)).resolves.toBeNull();
    });
});
