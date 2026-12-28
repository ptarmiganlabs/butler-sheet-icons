import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';

/**
 * The client talks to a real server here, so the tests see what goes over the wire. Only the
 * encryption is left out, because a server that has it needs a private key in the repository. What
 * the client asks of the encryption is in the options it calls `https.request` with.
 */
const httpsRequest = jest.fn((options, onResponse) => http.request(options, onResponse));
jest.unstable_mockModule('node:https', () => ({ default: { request: httpsRequest } }));
jest.unstable_mockModule('../../../globals.js', () => ({
    logger: { debug: jest.fn() },
    bsiExecutablePath: '/opt/butler-sheet-icons',
}));

const { QrsClient } = await import('../qrs-client.js');
const { setupQseowQrsConnection } = await import('../qseow-qrs.js');
const { qrsFilterAnyOf, qrsPathWithFilter } = await import('../qrs-filter.js');
const { QseowError } = await import('../../util/errors.js');

const JSON_TYPE = { 'Content-Type': 'application/json' };

let certDir;
let server;
let options;
/** The calls the server got, in order. */
let received;
/** Answers one call. Set by each test. */
let respond;

/**
 * Makes the server answer every call in the same way.
 *
 * @param {number} status - The status.
 * @param {string|Buffer} [body] - The body.
 *
 * @returns {void}
 */
const answerWith = (status, body) => {
    respond = (_request, response) => {
        response.writeHead(status, JSON_TYPE);
        response.end(body);
    };
};

/**
 * Makes a client as the program does, from the options of a command.
 *
 * @param {object} [changes] - Options to change.
 * @param {object} [request] - The second argument of `setupQseowQrsConnection`.
 *
 * @returns {QrsClient} The client.
 */
const makeClient = (changes, request) =>
    new QrsClient(setupQseowQrsConnection({ ...options, ...changes }, request));

/**
 * What a call failed with.
 *
 * @param {Promise<unknown>} call - The call.
 *
 * @returns {Promise<Error>} The error.
 */
const errorOf = (call) =>
    call.then(
        () => {
            throw new Error('The call did not fail');
        },
        (err) => err
    );

beforeAll(async () => {
    certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-qrs-client-'));
    fs.writeFileSync(path.join(certDir, 'client.pem'), 'the certificate');
    fs.writeFileSync(path.join(certDir, 'client_key.pem'), 'its key');

    server = http.createServer((request, response) => {
        const chunks = [];
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('end', () => {
            const { method, url, headers } = request;
            received.push({ method, url, headers, body: Buffer.concat(chunks) });
            respond(request, response);
        });
    });
    await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });

    options = {
        host: '127.0.0.1',
        qrsport: String(server.address().port),
        certfile: path.join(certDir, 'client.pem'),
        certkeyfile: path.join(certDir, 'client_key.pem'),
        apiuserdir: 'INTERNAL',
        apiuserid: 'sa_api',
        prefix: 'some-proxy',
    };
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
        server.close(resolve);
    });
    fs.rmSync(certDir, { recursive: true });
});

beforeEach(() => {
    received = [];
    httpsRequest.mockClear();
    answerWith(200, '[]');
});

describe('QrsClient: what it sends', () => {
    test('connects to --host and --qrsport with the client certificate', async () => {
        // Through `setupQseowQrsConnection`, so a name that the two spell differently shows here.
        // --qrsport once had no effect because of that.
        await makeClient().Get('tag');

        expect(received).toHaveLength(1);
        expect(httpsRequest.mock.calls[0][0]).toMatchObject({
            hostname: '127.0.0.1',
            port: options.qrsport,
            cert: Buffer.from('the certificate'),
            key: Buffer.from('its key'),
        });
    });

    test.each([
        ['true', true],
        [true, true],
        ['false', false],
        [false, false],
        [undefined, false],
    ])('--rejectUnauthorized %p makes the certificate check %p', async (asked, checked) => {
        await makeClient({ rejectUnauthorized: asked }).Get('tag');

        expect(httpsRequest.mock.calls[0][0].rejectUnauthorized).toBe(checked);
    });

    test.each(['tag', '/tag'])(
        'asks for %p directly below /qrs, as the API user',
        async (asked) => {
            await makeClient().Get(asked);

            const [{ method, url, headers }] = received;
            expect(method).toBe('GET');
            expect(url).toMatch(/^\/qrs\/tag\?xrfkey=/);
            expect(headers['x-qlik-user']).toBe('UserDirectory=INTERNAL;UserId=sa_api');
        }
    );

    test('sends the same 16 letters and digits as parameter and header, new ones every time', async () => {
        const client = makeClient();
        await client.Get('tag');
        await client.Get('app/full?filter=x');

        const keys = received.map(({ url, headers }) => {
            const [, key] = /[?&]xrfkey=([0-9a-zA-Z]{16})$/.exec(url);
            expect(headers['x-qlik-xrfkey']).toBe(key);

            return key;
        });
        expect(new Set(keys).size).toBe(2);
    });

    test('gives up when the signal of a Get is aborted, and closes the connection', async () => {
        const closed = new Promise((resolve) => {
            respond = (request) => request.socket.on('close', resolve);
        });

        const err = await errorOf(makeClient().Get('about', { signal: AbortSignal.timeout(100) }));

        expect(err.message).toMatch(/^QRS request error:/);
        await closed;
    });

    test('gives up in the middle of an answer too', async () => {
        const closed = new Promise((resolve) => {
            respond = (request, response) => {
                request.socket.on('close', resolve);
                response.writeHead(200, JSON_TYPE);
                response.write('{"buildVersion":');
            };
        });

        const err = await errorOf(makeClient().Get('about', { signal: AbortSignal.timeout(100) }));

        // Node reports it on the request, on the answer, or on both. The first one counts.
        expect(err.message).toMatch(/^QRS (request|response) error:/);
        await closed;
    });

    test('leaves an encoded filter as it is', async () => {
        const asked = qrsPathWithFilter('app/full', qrsFilterAnyOf('name', ['R&D 100%', 'å/b?']));
        await makeClient().Get(asked);

        const { url } = received[0];
        expect(url.startsWith(`/qrs/${asked}&xrfkey=`)).toBe(true);
        expect(new URL(url, 'http://x').searchParams.get('filter')).toBe(
            "(name eq 'R&D 100%' or name eq 'å/b?')"
        );
    });

    test('Put sends an entity as JSON', async () => {
        answerWith(200, '{"id":"abc"}');
        const entity = { id: 'abc', name: 'Försäljning €' };

        const result = await makeClient({}, { contentType: 'application/json' }).Put(
            'app/abc',
            entity
        );

        const [{ method, url, headers, body }] = received;
        expect(method).toBe('PUT');
        expect(url).toMatch(/^\/qrs\/app\/abc\?xrfkey=/);
        expect(headers['content-type']).toBe('application/json');
        expect(JSON.parse(body.toString('utf8'))).toEqual(entity);
        expect(result).toEqual({ statusCode: 200, body: { id: 'abc' } });
    });

    test('Post sends a file as it is, with the type of that file', async () => {
        answerWith(201, '"/content/Library/thumbnail-1.png"');
        const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);

        const result = await makeClient().Post(
            '/contentlibrary/My%20library/uploadfile?externalpath=thumbnail-1.png&overwrite=true',
            image,
            'image/png'
        );

        const [{ method, url, headers, body }] = received;
        expect(method).toBe('POST');
        expect(url).toMatch(
            /^\/qrs\/contentlibrary\/My%20library\/uploadfile\?externalpath=thumbnail-1\.png&overwrite=true&xrfkey=/
        );
        expect(headers['content-type']).toBe('image/png');
        expect(headers['content-length']).toBe('7');
        expect(body.equals(image)).toBe(true);
        expect(result).toEqual({ statusCode: 201, body: '/content/Library/thumbnail-1.png' });
    });

    test('says which file is missing when the certificate cannot be read', () => {
        expect(() => makeClient({ certfile: path.join(certDir, 'gone.pem') })).toThrow(
            /ENOENT.*gone\.pem/
        );
    });
});

describe('QrsClient: what it makes of the answer', () => {
    test('hands over the status and the parsed body', async () => {
        answerWith(200, '[{"id":1}]');

        await expect(makeClient().Get('tag')).resolves.toEqual({
            statusCode: 200,
            body: [{ id: 1 }],
        });
    });

    test('an answer without a body is an empty string', async () => {
        answerWith(204);

        await expect(makeClient().Put('app/abc', {})).resolves.toEqual({
            statusCode: 204,
            body: '',
        });
    });

    test('keeps characters that are split between two chunks', async () => {
        const title = 'Försäljning €';
        respond = async (_request, response) => {
            response.writeHead(200, JSON_TYPE);
            for (const byte of Buffer.from(JSON.stringify([title]))) {
                response.write(Buffer.from([byte]));
                await new Promise(setImmediate);
            }
            response.end();
        };

        const { body } = await makeClient().Get('tag');

        expect(body).toEqual([title]);
    });

    test.each([301, 400, 401, 403, 404, 409, 500, 503])(
        'a call answered with %i fails, with the text the documentation quotes',
        async (status) => {
            answerWith(status, 'Missing parameter value(s)');

            for (const call of [
                makeClient().Get('tag'),
                makeClient().Put('app/abc', {}),
                makeClient().Post('contentlibrary/x', Buffer.from('x'), 'image/png'),
            ]) {
                const err = await errorOf(call);
                // The callers put `${err}` in messages of their own, so its name counts too.
                expect(String(err)).toBe(
                    `Error: Received error code: ${status}::Missing parameter value(s)`
                );
            }
        }
    );

    test('an answer that is not JSON fails, and is recognisable', async () => {
        // A proxy on the way that answers with a page of its own. An upload does not look at the
        // answer, so it would count as done.
        answerWith(200, `<html>\n  <title>Please sign in</title>${'x'.repeat(5000)}`);

        const err = await errorOf(
            makeClient().Post('contentlibrary/x', Buffer.from('x'), 'image/png')
        );

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toMatch(
            /^QRS returned an unusable response for "contentlibrary\/x": expected JSON, got "<html> <title>Please sign in<\/title>x+"$/
        );
        expect(err.message.length).toBeLessThan(200);
    });

    test('a connection that is lost before the answer', async () => {
        respond = (request) => request.socket.destroy();

        const err = await errorOf(makeClient().Get('tag'));

        expect(err.message).toBe('QRS request error:Error: socket hang up');
        expect(err.code).toBeUndefined();
        expect(err.cause.code).toBe('ECONNRESET');
    });

    test('a connection that is lost in the middle of the answer', async () => {
        respond = (request, response) => {
            response.writeHead(200, { ...JSON_TYPE, 'Content-Length': '100' });
            response.write('[1', () => request.socket.destroy());
        };

        const err = await errorOf(makeClient().Get('tag'));

        expect(err.message).toBe('QRS response error:Error: aborted');
    });

    test('says so when every address of the server refuses the connection', async () => {
        // What Node gives for a name with several addresses: the message itself is empty.
        const refused = ['::1', '127.0.0.1'].map((address) =>
            Object.assign(new Error(`connect ECONNREFUSED ${address}:4242`), {
                code: 'ECONNREFUSED',
            })
        );
        httpsRequest.mockImplementationOnce(() => {
            const request = new http.ClientRequest({ host: '127.0.0.1', port: options.qrsport });
            request.end = () => request.destroy(new AggregateError(refused));

            return request;
        });

        const err = await errorOf(makeClient().Get('tag'));

        expect(err.message).toBe(
            'QRS request error:Error: connect ECONNREFUSED ::1:4242, connect ECONNREFUSED 127.0.0.1:4242'
        );
        expect(err.cause).toBe(refused[0]);
    });
});
