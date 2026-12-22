import { describe, test, expect, jest, beforeEach, afterEach } from '@jest/globals';
import {
    describePlain,
    formatSecret,
    checkEnv,
    assertEnv,
    getTestTimeout,
    getCloudTenantHost,
} from '../env-check.js';

describe('env-check', () => {
    describe('describePlain', () => {
        test('returns "missing" for undefined', () => {
            expect(describePlain(undefined)).toBe('missing');
        });
        test('returns "missing" for empty string', () => {
            expect(describePlain('')).toBe('missing');
        });
        test('returns present with JSON-quoted value for normal string', () => {
            expect(describePlain('hello')).toBe('present (="hello")');
        });
        test('returns present with JSON-escaped value containing special chars', () => {
            expect(describePlain('a"b\\c')).toBe('present (="a\\"b\\\\c")');
        });
        test('trims whitespace from value', () => {
            expect(describePlain('  hello  ')).toBe('present (="hello")');
        });
    });

    describe('formatSecret', () => {
        test('returns "missing" for undefined, empty and whitespace-only values', () => {
            expect(formatSecret(undefined)).toBe('missing');
            expect(formatSecret('')).toBe('missing');
            expect(formatSecret('   ')).toBe('missing');
        });

        test('says only that a secret is there, however short or long it is', () => {
            expect(formatSecret('abc')).toBe('present');
            expect(formatSecret('eyJhbGciOiJIUzI1NiJ9.fakeSig')).toBe('present');
        });

        test.each([
            ['a Windows line ending', 'fakeSig\r\n'],
            ['a carriage return', 'fakeSig\r'],
            ['a line feed', 'fakeSig\n'],
            ['a space in front', ' fakeSig'],
        ])('points out %s, without showing the value', (_description, value) => {
            expect(formatSecret(value)).toBe('present (with whitespace around it)');
        });
    });

    describe('checkEnv', () => {
        test('empty env, all mandatory missing', () => {
            const result = checkEnv({}, { mandatory: ['A', 'B'] });
            expect(result.isValid).toBe(false);
            expect(result.errors).toEqual(['A: missing', 'B: missing']);
            expect(result.lines).toContain('  - A: missing');
            expect(result.lines).toContain('  - B: missing');
        });

        test('all mandatory present, isValid=true', () => {
            const result = checkEnv({ A: 'value1', B: 'value2' }, { mandatory: ['A', 'B'] });
            expect(result.isValid).toBe(true);
            expect(result.errors).toEqual([]);
        });

        test('whitespace-only values count as missing', () => {
            const result = checkEnv({ A: '   ' }, { mandatory: ['A'] });
            expect(result.isValid).toBe(false);
            expect(result.errors).toEqual(['A: missing']);
        });

        test('XOR with none set produces error', () => {
            const result = checkEnv({}, { xor: [['A', 'B']] });
            expect(result.isValid).toBe(false);
            expect(result.errors[0]).toContain('At least one of [A, B]');
        });

        test('XOR with one set is valid and lists both members in output', () => {
            const result = checkEnv({ A: 'value' }, { xor: [['A', 'B']] });
            expect(result.isValid).toBe(true);
            expect(result.lines).toContain('  - A: present (="value")');
            expect(result.lines).toContain('  - B: missing');
        });

        test('XOR with both set is valid', () => {
            const result = checkEnv({ A: '1', B: '2' }, { xor: [['A', 'B']] });
            expect(result.isValid).toBe(true);
        });

        test('secret vars show only their status, non-secrets their value', () => {
            const result = checkEnv(
                { SECRET: 'supersecret', PUBLIC: 'visible' },
                { mandatory: ['SECRET', 'PUBLIC'], secret: ['SECRET'] }
            );
            expect(result.isValid).toBe(true);
            expect(result.lines).toContain('  - SECRET: present');
            expect(result.lines).toContain('  - PUBLIC: present (="visible")');
        });

        test('informational vars appear in output but never fail', () => {
            const result = checkEnv({}, { informational: ['LOG_LEVEL'] });
            expect(result.isValid).toBe(true);
            expect(result.lines).toContain('  - LOG_LEVEL: missing');
        });

        test('renders the standard header and footer lines', () => {
            const result = checkEnv({}, {});
            expect(result.lines[0]).toBe('--- Integration test env sanity check ---');
            expect(result.lines[result.lines.length - 1]).toBe(
                '------------------------------------------'
            );
        });
    });

    describe('assertEnv', () => {
        let logSpy;
        beforeEach(() => {
            logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        });
        afterEach(() => {
            logSpy.mockRestore();
        });

        test('does not throw when isValid=true', () => {
            expect(() => assertEnv({ A: 'value' }, { mandatory: ['A'] })).not.toThrow();
        });

        test('throws multi-line Error when isValid=false', () => {
            expect(() => assertEnv({}, { mandatory: ['A', 'B'] })).toThrow(Error);
            try {
                assertEnv({}, { mandatory: ['A', 'B'] });
            } catch (err) {
                expect(err.message).toContain('Integration test prerequisites not met');
                expect(err.message).toContain('A: missing');
                expect(err.message).toContain('B: missing');
            }
        });

        test('custom label appears in thrown message', () => {
            try {
                assertEnv({}, { mandatory: ['A'] }, { label: 'Custom label here' });
                throw new Error('expected to throw');
            } catch (err) {
                expect(err.message).toContain('Custom label here');
                expect(err.message).not.toContain('Integration test prerequisites not met');
            }
        });

        test('logs nothing of a secret: no character of it, no length and no byte value', () => {
            // None of these characters occur in the text that is logged around the value.
            const value = 'Zx9#Qj7!';
            assertEnv({ SECRET: `${value}\r` }, { mandatory: ['SECRET'], secret: ['SECRET'] });
            const logged = logSpy.mock.calls.flat().join('\n');
            expect(logged).toContain('  - SECRET: present (with whitespace around it)');
            for (const character of value) expect(logged).not.toContain(character);
            expect(logged).not.toMatch(/\d/);
        });

        test('logs every line from checkEnv to console.log', () => {
            assertEnv({ A: '1' }, { mandatory: ['A'], informational: ['LOG'] });
            expect(logSpy).toHaveBeenCalled();
            const allCalls = logSpy.mock.calls.flat().join('\n');
            expect(allCalls).toContain('Mandatory vars');
            expect(allCalls).toContain('Informational vars');
            expect(allCalls).toContain('A: present');
            expect(allCalls).toContain('LOG: missing');
        });
    });

    describe('getTestTimeout', () => {
        let logSpy;
        beforeEach(() => {
            logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        });
        afterEach(() => {
            logSpy.mockRestore();
        });

        test('returns defaultMs when env var is missing or empty', () => {
            expect(getTestTimeout({})).toBe(1200000);
            expect(getTestTimeout({ BSI_TEST_TIMEOUT: '' })).toBe(1200000);
            expect(getTestTimeout({}, 1800000)).toBe(1800000);
        });

        test('returns env value when set to a positive integer', () => {
            expect(getTestTimeout({ BSI_TEST_TIMEOUT: '600000' })).toBe(600000);
        });

        test('falls back to default when env value is invalid (non-numeric, zero, negative)', () => {
            expect(getTestTimeout({ BSI_TEST_TIMEOUT: 'not-a-number' })).toBe(1200000);
            expect(getTestTimeout({ BSI_TEST_TIMEOUT: '0' })).toBe(1200000);
            expect(getTestTimeout({ BSI_TEST_TIMEOUT: '-1' })).toBe(1200000);
        });

        test('logs the resolved value with the standard message', () => {
            getTestTimeout({ BSI_TEST_TIMEOUT: '5000' });
            expect(logSpy).toHaveBeenCalledWith('Jest timeout: 5000');
        });
    });

    describe('getCloudTenantHost', () => {
        test('passes a bare host through', () => {
            expect(getCloudTenantHost({ BSI_CLOUD_TENANT_URL: 'tenant.eu.qlikcloud.com' })).toBe(
                'tenant.eu.qlikcloud.com'
            );
        });

        // The failure this exists for: with the scheme, the engine url became wss://https://...
        test('reduces a pasted URL to the host', () => {
            expect(
                getCloudTenantHost({ BSI_CLOUD_TENANT_URL: 'https://tenant.eu.qlikcloud.com/' })
            ).toBe('tenant.eu.qlikcloud.com');
            expect(
                getCloudTenantHost({ BSI_CLOUD_TENANT_URL: ' HTTPS://Tenant.EU.qlikcloud.com ' })
            ).toBe('tenant.eu.qlikcloud.com');
        });

        test('returns a missing or blank value unchanged, for assertEnv to report', () => {
            expect(getCloudTenantHost({})).toBeUndefined();
            expect(getCloudTenantHost({ BSI_CLOUD_TENANT_URL: '' })).toBe('');
            expect(getCloudTenantHost({ BSI_CLOUD_TENANT_URL: '   ' })).toBe('   ');
        });

        test('refuses a value that is not one host, naming the variable', () => {
            expect(() =>
                getCloudTenantHost({ BSI_CLOUD_TENANT_URL: 'https://tenant.eu.qlikcloud.com/hub' })
            ).toThrow(/^BSI_CLOUD_TENANT_URL: /);
            expect(() =>
                getCloudTenantHost({ BSI_CLOUD_TENANT_URL: 'ftp://tenant.eu.qlikcloud.com' })
            ).toThrow(/^BSI_CLOUD_TENANT_URL: /);
        });
    });
});
