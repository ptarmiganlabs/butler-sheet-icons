import { describe, test, expect } from '@jest/globals';
import { isAbortArtifact } from '../abort-artifact.js';

describe('isAbortArtifact', () => {
    test('recognises what sleep() rejects with once the run is interrupted', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';

        expect(isAbortArtifact(err)).toBe(true);
    });

    test('recognises the AbortError code as well as the name', () => {
        const err = new Error('aborted');
        err.code = 'ABORT_ERR';

        expect(isAbortArtifact(err)).toBe(true);
    });

    test.each([
        'Protocol error (Page.navigate): Target closed',
        'Session closed. Most likely the page has been closed.',
        'Navigation failed because browser has disconnected!',
    ])('recognises what closing the browser produces: %s', (message) => {
        expect(isAbortArtifact(new Error(message))).toBe(true);
    });

    // Copied from what a real Chrome and Puppeteer produced when the browser was closed during
    // each of these waits. None of them mentions the connection, so an app stopped while a page
    // was loading was reported as failed (issue #1304).
    test.each([
        ['a page still loading, or a sign-in just submitted', 'Navigating frame was detached'],
        [
            'a server that has not answered yet',
            'net::ERR_ABORTED at https://sense.example.com/sense/app/abc',
        ],
        ['a wait for a selector', 'waitForFunction failed: frame got detached.'],
        ['a wait that began as the page went away', 'Waiting failed: Frame detached'],
        [
            'a page used after the browser was closed',
            "Attempted to use detached Frame '093F4E4DC3B9676F4CC2F7CD0876993A'.",
        ],
        ['a look-up on a page that is going away', 'Execution context was destroyed'],
    ])('recognises what a stop does to %s', (_wait, message) => {
        expect(isAbortArtifact(new Error(message))).toBe(true);
    });

    test('looks down the cause chain, because processors rethrow wrapped', () => {
        const cause = new Error('Protocol error: Target closed');
        const wrapped = new Error('Failed to process QSEoW app abc', { cause });

        expect(isAbortArtifact(wrapped)).toBe(true);
    });

    test.each([
        'Request failed with status code 500',
        'getaddrinfo ENOTFOUND sense.example.com',
        'Sheet 3 could not be read',
        // Page loads that failed on their own. Close in wording to what a stop produces, and the
        // reason the list names whole phrases rather than "navigation" or "net::".
        'net::ERR_CONNECTION_ABORTED at https://sense.example.com/sense/app/abc',
        'net::ERR_CONNECTION_REFUSED at https://sense.example.com/sense/app/abc',
        'net::ERR_INVALID_AUTH_CREDENTIALS at https://sense.example.com/sense/app/abc',
        'Navigation timeout of 90000 ms exceeded',
        'Waiting for selector `#grid` failed',
        'Execution context was destroyed, most likely because of a navigation.',
    ])('does NOT claim a genuine failure: %s', (message) => {
        // This is the direction that matters. Keyed on the interrupt flag
        // alone, an app failing on a real server error at the moment docker
        // stop arrived was filed as abandoned and dropped out of the verdict's
        // failure count entirely.
        expect(isAbortArtifact(new Error(message))).toBe(false);
    });

    test('survives a non-Error and a nullish value', () => {
        expect(isAbortArtifact(undefined)).toBe(false);
        expect(isAbortArtifact('just a string')).toBe(false);
    });
});
