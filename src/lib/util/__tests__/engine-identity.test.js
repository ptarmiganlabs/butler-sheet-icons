import { execFileSync } from 'node:child_process';
import { jest, describe, test, expect } from '@jest/globals';

const mockLogger = {
    info: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
};

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: mockLogger,
    bsiExecutablePath: '/opt/bsi',
    isSea: false,
}));

jest.unstable_mockModule('../cert.js', () => ({
    getCertFilePaths: () => ({ fileCert: 'client.pem', fileCertKey: 'client_key.pem' }),
}));

// enigma.js builds the addresses here, as it does in a run.
const { engineIdentity } = await import('../engine-identity.js');
const { setupEnigmaConnection: setupCloud } = await import('../../cloud/cloud-enigma.js');
const { setupEnigmaConnection: setupQseow } = await import('../../qseow/qseow-enigma.js');

const APP_ID = '11111111-1111-4111-8111-111111111111';
const CLOUD = { schemaversion: '12.612.0', tenanturl: 'tenant.example.com', apikey: 'made-up' };
const QSEOW = {
    schemaversion: '12.612.0',
    host: 'sense.example.com',
    engineport: '4747',
    prefix: '',
    secure: true,
};

describe('engineIdentity', () => {
    test('is the same for the whole run, and is logged once', () => {
        const identity = engineIdentity();

        expect(identity).toMatch(/^bsi-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
        expect(engineIdentity()).toBe(identity);

        const lines = mockLogger.debug.mock.calls.map(([line]) => line);
        expect(lines.filter((line) => line.includes(identity))).toHaveLength(1);
    });

    test('is another one in another run', () => {
        const file = new URL('../engine-identity.js', import.meta.url).href;
        const script = `import(${JSON.stringify(file)}).then((m) => console.log('identity=' + m.engineIdentity()))`;
        const identityOfARun = () =>
            /identity=(bsi-\S+)/.exec(
                execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })
            )?.[1];

        const [first, second] = [identityOfARun(), identityOfARun()];

        expect(first).toMatch(/^bsi-/);
        expect(second).toMatch(/^bsi-/);
        expect(first).not.toBe(second);
    });

    test.each([
        ['Qlik Sense Cloud', () => setupCloud(APP_ID, CLOUD), 'wss://tenant.example.com'],
        [
            'client-managed Qlik Sense',
            () => setupQseow(APP_ID, QSEOW),
            'wss://sense.example.com:4747',
        ],
        [
            'client-managed Qlik Sense with a virtual proxy',
            () => setupQseow(APP_ID, { ...QSEOW, prefix: '/sales' }),
            'wss://sense.example.com:4747/sales',
        ],
    ])('comes after the app in the address: %s', (_platform, setup, server) => {
        const address = `${server}/app/${APP_ID}/identity/${engineIdentity()}`;

        expect(setup().url).toBe(address);
        // And again: a run connects to an app several times, always to the same session.
        expect(setup().url).toBe(address);
    });
});
