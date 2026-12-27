import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// The check of what a run left behind rests on these helpers, and the suites that use it run only
// against a live server. These cases pin the logic where it is cheap to.

const axios = jest.fn();
const createQpsSession = jest.fn();
const deleteQpsSession = jest.fn();
const qrsGetList = jest.fn();
const realQpsSession = await import('../../qseow/qseow-qps-session.js');
const realSessionLogin = await import('../../qseow/qseow-session-login.js');

jest.unstable_mockModule('axios', () => ({ default: axios }));
jest.unstable_mockModule('../../qseow/qrs-client.js', () => ({ QrsClient: class {} }));
jest.unstable_mockModule('../../qseow/qseow-qrs.js', () => ({
    setupQseowQrsConnection: () => ({}),
}));
jest.unstable_mockModule('../../qseow/qrs-response.js', () => ({ qrsGetList }));
jest.unstable_mockModule('../../qseow/qseow-qps-session.js', () => ({
    ...realQpsSession,
    createQpsSession,
    deleteQpsSession,
}));
jest.unstable_mockModule('../../qseow/qseow-session-login.js', () => ({
    ...realSessionLogin,
    resolveQpsSessionCookieName: async () => 'X-Qlik-Session-form',
}));

const { readLibraryImageDates, readLibraryImages, sheetsBlurredByNumber } =
    await import('../stored-images.js');

describe('sheetsBlurredByNumber', () => {
    const state = [
        { id: 'a', title: 'First', iconUrl: 'u1' },
        { id: 'b', title: 'Second', iconUrl: '' },
        { id: 'c', title: 'Third', iconUrl: 'u3' },
    ];

    test('numbers the sheets from 1, in the order it gets them', () => {
        expect(sheetsBlurredByNumber(state, ['3'])).toEqual([{ ...state[2], number: 3 }]);
        expect(sheetsBlurredByNumber(state, '1')).toEqual([{ ...state[0], number: 1 }]);
    });

    test('leaves out a sheet without an icon', () => {
        expect(sheetsBlurredByNumber(state, ['1', '2'])).toEqual([{ ...state[0], number: 1 }]);
    });

    test('has nothing to report for a number no sheet has', () => {
        expect(sheetsBlurredByNumber(state, ['5'])).toEqual([]);
    });
});

describe('readLibraryImageDates', () => {
    test("asks for the app's images in the library, and lists their dates by name", async () => {
        qrsGetList.mockResolvedValue([
            { logicalPath: "/content/Joe's/thumbnail-app-1-1.png", modifiedDate: '2026-01-01' },
            { logicalPath: "/content/Joe's/thumbnail-app-1-2.png", modifiedDate: '2026-01-02' },
        ]);

        expect(await readLibraryImageDates({ contentlibrary: "Joe's" }, 'app-1')).toEqual(
            new Map([
                ['thumbnail-app-1-1.png', '2026-01-01'],
                ['thumbnail-app-1-2.png', '2026-01-02'],
            ])
        );
        expect(decodeURIComponent(qrsGetList.mock.calls[0][1])).toBe(
            String.raw`staticcontentreference/full?filter=logicalPath so '/content/Joe\'s/thumbnail-app-1-'`
        );
    });
});

describe('readLibraryImages', () => {
    const options = {
        host: 'sense.example.com',
        prefix: 'form',
        secure: 'true',
        contentlibrary: 'abc 123',
        certfile: 'client.pem',
        certkeyfile: 'client_key.pem',
        apiuserdir: 'Internal',
        apiuserid: 'sa_api',
        logonuserdir: 'ACME',
        logonuserid: 'joe',
    };

    beforeEach(() => {
        jest.resetAllMocks();
        createQpsSession.mockResolvedValue({ status: 201, sessionId: 'made-up-id' });
    });

    test('downloads with a session of the API user, and ends that session', async () => {
        axios.mockImplementation(async ({ url }) => ({ data: Buffer.from(url) }));

        const images = await readLibraryImages(options, ['a.png', 'b.png']);

        expect(images.map(String)).toEqual([
            'https://sense.example.com/form/content/abc%20123/a.png',
            'https://sense.example.com/form/content/abc%20123/b.png',
        ]);
        expect(axios.mock.calls[0][0].headers).toEqual({
            Cookie: 'X-Qlik-Session-form=made-up-id',
        });
        expect(createQpsSession.mock.calls).toEqual([
            [expect.objectContaining({ userDirectory: 'Internal', userId: 'sa_api' })],
        ]);
        expect(deleteQpsSession.mock.calls).toEqual([
            [expect.objectContaining({ sessionId: 'made-up-id', prefix: 'form' })],
        ]);
    });

    test.each([
        [undefined, false],
        ['false', false],
        ['true', true],
        [true, true],
    ])('checks the server certificate only when the run does: %s', async (asked, checked) => {
        axios.mockResolvedValue({ data: Buffer.from('image') });

        await readLibraryImages({ ...options, rejectUnauthorized: asked }, ['a.png']);

        expect(axios.mock.calls[0][0].httpsAgent.options.rejectUnauthorized).toBe(checked);
        expect(createQpsSession.mock.calls[0][0].rejectUnauthorized).toBe(checked);
        expect(deleteQpsSession.mock.calls[0][0].rejectUnauthorized).toBe(checked);
    });

    test('ends the session when an image is not there', async () => {
        axios.mockRejectedValue(new Error('404'));

        await expect(readLibraryImages(options, ['a.png'])).rejects.toThrow('404');
        expect(deleteQpsSession).toHaveBeenCalledTimes(1);
    });

    test('says so when the proxy makes no session', async () => {
        createQpsSession.mockResolvedValue({ status: 403, sessionId: 'made-up-id' });

        await expect(readLibraryImages(options, ['a.png'])).rejects.toThrow('403');
        expect(axios).not.toHaveBeenCalled();
    });
});
