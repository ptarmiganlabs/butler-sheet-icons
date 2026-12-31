import { jest, describe, test, expect, beforeEach } from '@jest/globals';

// The tag pre-flight: every tag named by --blur-sheet-tag and --exclude-sheet-tag (issue #1099),
// and by --qliksensetag (issue #1286), must exist in the repository before any app is opened.

jest.unstable_mockModule('../../../globals.js', () => ({
    logger: {
        info: jest.fn(),
        verbose: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
    },
}));

jest.unstable_mockModule('../qseow-qrs.js', () => ({
    setupQseowQrsConnection: jest.fn().mockReturnValue({ hostname: 'sense.example.com' }),
}));

// Only the app lookup builds its own instance; the pre-flight is always handed one here.
const lookupGet = jest.fn(async () => ({ statusCode: 200, body: [] }));
jest.unstable_mockModule('../qrs-client.js', () => ({
    QrsClient: jest.fn().mockImplementation(() => ({ Get: lookupGet })),
}));

const { logger } = await import('../../../globals.js');
const { QseowError } = await import('../../util/errors.js');
const {
    verifyQseowSheetTagsExist,
    namedSheetTags,
    runQseowSheetTagPreflight,
    appSelectionTags,
    resolveAppTags,
    verifyQseowAppTagsExist,
    runQseowAppTagPreflight,
} = await import('../qseow-preflight.js');
const { getSheetsTaggedWith } = await import('../qseow-tagged-sheets.js');
const { listAppsByTag } = await import('../qseow-app-lookup.js');

/**
 * A fake `QrsClient` over a repository holding the given tags.
 *
 * `tag/count` answers by exact name, `tag` lists every tag. Either can be made to fail.
 *
 * @param {string[]} tagNames - The tags the repository holds.
 * @param {object} [failures] - Which calls answer with an error status.
 * @param {number} [failures.countStatus] - Status for every `tag/count` call.
 * @param {number} [failures.listStatus] - Status for the `tag` list call.
 *
 * @returns {{Get: Function}} The fake.
 */
const fakeQrs = (tagNames, { countStatus, listStatus } = {}) => ({
    Get: jest.fn(async (url) => {
        if (url.startsWith('tag/count?filter=')) {
            if (countStatus) {
                return { statusCode: countStatus, body: 'Forbidden' };
            }
            const filter = decodeURIComponent(url.slice('tag/count?filter='.length));
            // The filter is `(name eq '<escaped tag>')`; undo the escaping qrsFilterValue applies.
            const name = filter
                .slice("(name eq '".length, -"')".length)
                .replace(/\\'/g, "'")
                .replace(/\\\\/g, '\\');
            return { statusCode: 200, body: { value: tagNames.includes(name) ? 1 : 0 } };
        }
        if (url === 'tag') {
            if (listStatus) {
                return { statusCode: listStatus, body: 'Server error' };
            }
            return { statusCode: 200, body: tagNames.map((name, i) => ({ id: `t${i}`, name })) };
        }
        throw new Error(`unexpected QRS call: ${url}`);
    }),
});

/**
 * The URLs the fake was asked for.
 *
 * @param {{Get: Function}} qrs - The fake.
 *
 * @returns {string[]} Every URL, in order.
 */
const urlsAsked = (qrs) => qrs.Get.mock.calls.map((call) => call[0]);

/**
 * Everything logged at the given level, joined for substring assertions.
 *
 * @param {string} level - Logger method name.
 *
 * @returns {string} The lines, newline separated.
 */
const logged = (level) => logger[level].mock.calls.map((call) => String(call[0])).join('\n');

/**
 * The error a call rejects with.
 *
 * @param {Promise<unknown>} promise - The call.
 *
 * @returns {Promise<Error>} What it threw.
 */
const rejectionOf = async (promise) => {
    try {
        await promise;
    } catch (err) {
        return err;
    }
    throw new Error('expected a rejection');
};

beforeEach(() => {
    jest.clearAllMocks();
});

describe('namedSheetTags', () => {
    test('lists each option that names a tag, blur first', () => {
        expect(
            namedSheetTags({ excludeSheetTag: ['Draft'], blurSheetTag: ['Secret', 'HR'] })
        ).toEqual([
            expect.objectContaining({ option: '--blur-sheet-tag', tags: ['Secret', 'HR'] }),
            expect.objectContaining({ option: '--exclude-sheet-tag', tags: ['Draft'] }),
        ]);
    });

    test('reads absent, empty and empty-from-environment values as no tags', () => {
        expect(namedSheetTags({})).toEqual([]);
        expect(namedSheetTags({ blurSheetTag: '', excludeSheetTag: [''] })).toEqual([]);
        expect(namedSheetTags({ blurSheetTag: [] })).toEqual([]);
    });

    test('keeps a whitespace-only tag, which the per-app lookup would query', () => {
        expect(namedSheetTags({ blurSheetTag: ' ' })).toEqual([
            expect.objectContaining({ option: '--blur-sheet-tag', tags: [' '] }),
        ]);
    });

    test('reads a bare string as one tag, and names a repeated tag once', () => {
        expect(namedSheetTags({ blurSheetTag: 'Secret' })[0].tags).toEqual(['Secret']);
        expect(namedSheetTags({ blurSheetTag: ['Secret', 'Secret'] })[0].tags).toEqual(['Secret']);
    });
});

describe('verifyQseowSheetTagsExist', () => {
    test('asks QRS nothing when neither option names a tag', async () => {
        const qrs = fakeQrs([]);

        await expect(
            verifyQseowSheetTagsExist({ blurSheetTag: '' }, { qrsClient: qrs })
        ).resolves.toEqual([]);
        expect(qrs.Get).not.toHaveBeenCalled();
    });

    test('passes when every tag exists, and says so for each one', async () => {
        const qrs = fakeQrs(['Secret', 'Draft']);

        await expect(
            verifyQseowSheetTagsExist(
                { blurSheetTag: ['Secret'], excludeSheetTag: ['Draft'] },
                { qrsClient: qrs }
            )
        ).resolves.toEqual([
            { option: '--blur-sheet-tag', tags: ['Secret'] },
            { option: '--exclude-sheet-tag', tags: ['Draft'] },
        ]);
        expect(logged('info')).toContain(
            '--blur-sheet-tag: tag "Secret" exists in the Qlik Sense repository'
        );
        expect(logged('info')).toContain(
            '--exclude-sheet-tag: tag "Draft" exists in the Qlik Sense repository'
        );
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('counts each tag by exact name through the tag count endpoint', async () => {
        const qrs = fakeQrs(['Secret']);

        await verifyQseowSheetTagsExist({ blurSheetTag: ['Secret'] }, { qrsClient: qrs });

        expect(urlsAsked(qrs)).toEqual([
            `tag/count?filter=${encodeURIComponent("(name eq 'Secret')")}`,
        ]);
    });

    test('escapes a quote in a tag name, as the per-app lookup does', async () => {
        const qrs = fakeQrs(["O'Brien's sheets"]);

        await expect(
            verifyQseowSheetTagsExist({ blurSheetTag: ["O'Brien's sheets"] }, { qrsClient: qrs })
        ).resolves.toHaveLength(1);
        expect(urlsAsked(qrs)[0]).toBe(
            `tag/count?filter=${encodeURIComponent("(name eq 'O\\'Brien\\'s sheets')")}`
        );
    });

    test('escapes and encodes a tag with a quote, an ampersand and a hash', async () => {
        const tag = "O'Brien & Co #1";
        const qrs = fakeQrs([tag]);

        await expect(
            verifyQseowSheetTagsExist({ blurSheetTag: [tag] }, { qrsClient: qrs })
        ).resolves.toHaveLength(1);

        // The quote escaped for the QRS filter, then `&` and `#` encoded for the query string:
        // left raw, `&` would end the filter and `#` would cut the URL there.
        expect(urlsAsked(qrs)).toEqual([
            "tag/count?filter=(name%20eq%20'O%5C'Brien%20%26%20Co%20%231')",
        ]);
    });

    test('quotes a tag exactly as the per-app lookup of the sheets carrying it does', async () => {
        const tag = "O'Brien & Co #1 \\ x";
        const preflightQrs = fakeQrs([tag]);
        const perAppQrs = { Get: jest.fn(async () => ({ statusCode: 200, body: [] })) };

        await verifyQseowSheetTagsExist({ blurSheetTag: [tag] }, { qrsClient: preflightQrs });
        await getSheetsTaggedWith(perAppQrs, "objectType eq 'sheet'", [tag], '--blur-sheet-tag');

        // The quoted tag literal, as it reaches QRS in each request.
        const literal = (url) =>
            decodeURIComponent(url.slice(url.indexOf('?filter=') + '?filter='.length)).match(
                /name eq ('(?:[^'\\]|\\.)*')/
            )[1];
        expect(literal(urlsAsked(preflightQrs)[0])).toBe(literal(perAppQrs.Get.mock.calls[0][0]));
        expect(literal(urlsAsked(preflightQrs)[0])).toBe("'O\\'Brien & Co #1 \\\\ x'");
    });

    test('refuses a blur tag that does not exist, naming it', async () => {
        const qrs = fakeQrs(['Secret', 'Draft']);

        const err = await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['Secrte'] }, { qrsClient: qrs })
        );

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toBe(
            'Sheet tag not found in the Qlik Sense repository: --blur-sheet-tag "Secrte"'
        );
        expect(logged('error')).toContain(
            '--blur-sheet-tag names a tag that does not exist in the Qlik Sense repository: "Secrte". Without it the sheets it should blur would get readable thumbnails, so the run was not started.'
        );
    });

    test('lists the tags that do exist, so a misspelling is easy to spot', async () => {
        const qrs = fakeQrs(['Secret', 'Draft', 'archive']);

        await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['Secrte'] }, { qrsClient: qrs })
        );

        expect(logged('error')).toContain(
            'Tags that exist in the Qlik Sense repository (3): "archive", "Draft", "Secret".'
        );
        expect(logged('error')).toContain('Check the spelling of the tag');
        // A tag the API user's security rules hide counts as missing, so the hint says so.
        expect(logged('error')).toContain(
            'If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.'
        );
    });

    test('lists at most 25 tags, and says how many more there are', async () => {
        const many = Array.from({ length: 30 }, (_, i) => `tag-${String(i).padStart(2, '0')}`);
        const qrs = fakeQrs(many);

        await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['nope'] }, { qrsClient: qrs })
        );

        expect(logged('error')).toContain('(30): "tag-00",');
        expect(logged('error')).toContain('"tag-24", and 5 more.');
        expect(logged('error')).not.toContain('"tag-25"');
    });

    test('says so when the repository has no tags at all', async () => {
        const qrs = fakeQrs([]);

        await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['Secret'] }, { qrsClient: qrs })
        );

        expect(logged('error')).toContain('The Qlik Sense repository has no tags at all.');
    });

    test('still refuses when the list of existing tags cannot be read', async () => {
        const qrs = fakeQrs(['Secret'], { listStatus: 500 });

        const err = await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['Secrte'] }, { qrsClient: qrs })
        );

        expect(err.message).toContain('--blur-sheet-tag "Secrte"');
        expect(logged('error')).not.toContain('Tags that exist');
        expect(logged('verbose')).toContain("Could not list the repository's tags");
    });

    test('refuses an exclude tag that does not exist, and names only that option', async () => {
        const qrs = fakeQrs(['Secret']);

        const err = await rejectionOf(
            verifyQseowSheetTagsExist(
                { blurSheetTag: ['Secret'], excludeSheetTag: ['Drfat'] },
                { qrsClient: qrs }
            )
        );

        expect(err.message).toBe(
            'Sheet tag not found in the Qlik Sense repository: --exclude-sheet-tag "Drfat"'
        );
        expect(logged('error')).toContain(
            'Without it the sheets it should exclude would get thumbnails'
        );
        expect(logged('error')).not.toContain('--blur-sheet-tag names');
    });

    test('names every missing tag in one refusal, each with its own option', async () => {
        const qrs = fakeQrs(['Secret']);

        const err = await rejectionOf(
            verifyQseowSheetTagsExist(
                { blurSheetTag: ['Secret', 'Hidden'], excludeSheetTag: ['Drfat'] },
                { qrsClient: qrs }
            )
        );

        expect(err.message).toBe(
            'Sheet tags not found in the Qlik Sense repository: --blur-sheet-tag "Hidden", --exclude-sheet-tag "Drfat"'
        );
    });

    test('checks a tag named by both options once for each, never as one lookup', async () => {
        const qrs = fakeQrs(['Secret']);

        await verifyQseowSheetTagsExist(
            { blurSheetTag: ['Secret'], excludeSheetTag: ['Secret'] },
            { qrsClient: qrs }
        );

        expect(urlsAsked(qrs)).toHaveLength(2);
        expect(logged('info')).toContain('--blur-sheet-tag: tag "Secret" exists');
        expect(logged('info')).toContain('--exclude-sheet-tag: tag "Secret" exists');
    });

    test('refuses a whitespace-only tag, which no sheet can carry', async () => {
        const qrs = fakeQrs(['Secret']);

        const err = await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ' ' }, { qrsClient: qrs })
        );

        expect(err.message).toContain('--blur-sheet-tag " "');
    });

    test('refuses the run when QRS cannot answer, rather than assuming the tag exists', async () => {
        const qrs = fakeQrs(['Secret'], { countStatus: 403 });

        const err = await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['Secret'] }, { qrsClient: qrs })
        );

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain(
            'Could not check that the tag "Secret" named by --blur-sheet-tag exists in the Qlik Sense repository, so the run was not started'
        );
        expect(err.message).toContain('status 403');
        expect(err.cause).toBeInstanceOf(QseowError);
        // A refusal that is about QRS, not about the tag, does not list tags.
        expect(urlsAsked(qrs)).toHaveLength(1);
    });
});

/**
 * A fake live view that records its calls.
 *
 * @returns {{sep: string, calls: string[], beginStep: Function, stepDone: Function, stepFailed: Function}}
 *     The fake.
 */
const fakeLive = () => {
    const calls = [];

    return {
        sep: ' · ',
        calls,
        beginStep: (label) => calls.push(`begin ${label}`),
        stepDone: (label, detail) => calls.push(`done ${label}: ${detail}`),
        stepFailed: (label) => calls.push(`failed ${label}`),
    };
};

describe('runQseowSheetTagPreflight', () => {
    test('shows no row and asks QRS nothing when neither option names a tag', async () => {
        const qrs = fakeQrs(['Secret']);
        const live = fakeLive();

        await runQseowSheetTagPreflight({ blurSheetTag: [''] }, live, { qrsClient: qrs });

        expect(live.calls).toEqual([]);
        expect(qrs.Get).not.toHaveBeenCalled();
    });

    test('resolves the row as done with the tags that were checked', async () => {
        const live = fakeLive();

        await runQseowSheetTagPreflight(
            { blurSheetTag: ['Secret'], excludeSheetTag: ['Draft', 'Old'] },
            live,
            { qrsClient: fakeQrs(['Secret', 'Draft', 'Old']) }
        );

        expect(live.calls).toEqual([
            'begin sheet tags',
            'done sheet tags: --blur-sheet-tag "Secret" · --exclude-sheet-tag "Draft", "Old"',
        ]);
    });

    test('resolves the row as failed before passing the refusal on', async () => {
        const live = fakeLive();

        await expect(
            runQseowSheetTagPreflight({ blurSheetTag: ['Secrte'] }, live, {
                qrsClient: fakeQrs(['Secret']),
            })
        ).rejects.toThrow('--blur-sheet-tag "Secrte"');
        expect(live.calls).toEqual(['begin sheet tags', 'failed sheet tags']);
    });

    test('resolves the row as failed when QRS cannot answer', async () => {
        const live = fakeLive();

        await expect(
            runQseowSheetTagPreflight({ excludeSheetTag: ['Draft'] }, live, {
                qrsClient: fakeQrs(['Draft'], { countStatus: 500 }),
            })
        ).rejects.toThrow('Could not check');
        expect(live.calls).toEqual(['begin sheet tags', 'failed sheet tags']);
    });

    test('runs the check without a live view, as on a dry run', async () => {
        await expect(
            runQseowSheetTagPreflight({ blurSheetTag: ['Secrte'] }, null, {
                qrsClient: fakeQrs(['Secret']),
            })
        ).rejects.toThrow('Sheet tag not found');
        await expect(
            runQseowSheetTagPreflight({ blurSheetTag: ['Secret'] }, null, {
                qrsClient: fakeQrs(['Secret']),
            })
        ).resolves.toBeUndefined();
    });
});

describe('appSelectionTags', () => {
    test('reads a bare string as one tag, and names a repeated tag once', () => {
        expect(appSelectionTags({ qliksensetag: 'Monthly' })).toEqual(['Monthly']);
        expect(appSelectionTags({ qliksensetag: ['Monthly', 'Monthly', 'BSI'] })).toEqual([
            'Monthly',
            'BSI',
        ]);
    });

    test('reads absent, empty and blank values as no tag at all', () => {
        // Blank as the wizard and the workers read it (isSupplied): the wizard passes a
        // whitespace-only tag through as "none", so the run must not refuse one either.
        expect(appSelectionTags({})).toEqual([]);
        expect(appSelectionTags({ qliksensetag: '' })).toEqual([]);
        expect(appSelectionTags({ qliksensetag: '   ' })).toEqual([]);
        expect(appSelectionTags({ qliksensetag: [] })).toEqual([]);
        expect(appSelectionTags({ qliksensetag: [''] })).toEqual([]);
    });

    test('leaves the blank values of a list out', () => {
        expect(appSelectionTags({ qliksensetag: [' ', 'BSI', ''] })).toEqual(['BSI']);
    });

    test('keeps a tag as given, spaces inside and around it included', () => {
        // The app lookup queries the value as given, so the check counts the same value.
        expect(appSelectionTags({ qliksensetag: ' Nightly thumbnails ' })).toEqual([
            ' Nightly thumbnails ',
        ]);
    });
});

describe('verifyQseowAppTagsExist', () => {
    test('asks QRS nothing when --qliksensetag names no tag', async () => {
        const qrs = fakeQrs([]);

        await expect(
            verifyQseowAppTagsExist({ qliksensetag: '   ' }, { qrsClient: qrs })
        ).resolves.toEqual([]);
        expect(qrs.Get).not.toHaveBeenCalled();
    });

    test('passes when the tag exists, and says so', async () => {
        const qrs = fakeQrs(['Monthly']);

        await expect(
            verifyQseowAppTagsExist({ qliksensetag: 'Monthly' }, { qrsClient: qrs })
        ).resolves.toEqual([{ option: '--qliksensetag', tags: ['Monthly'] }]);
        expect(urlsAsked(qrs)).toEqual([
            `tag/count?filter=${encodeURIComponent("(name eq 'Monthly')")}`,
        ]);
        expect(logged('info')).toContain(
            '--qliksensetag: tag "Monthly" exists in the Qlik Sense repository'
        );
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('refuses a tag that does not exist, naming the option and the tag', async () => {
        const qrs = fakeQrs(['Monthly', 'BSI']);

        const err = await rejectionOf(
            verifyQseowAppTagsExist({ qliksensetag: 'Montly' }, { qrsClient: qrs })
        );

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toBe(
            'App tag not found in the Qlik Sense repository: --qliksensetag "Montly"'
        );
        expect(logged('error')).toContain(
            '--qliksensetag names a tag that does not exist in the Qlik Sense repository: "Montly". Without it the apps it should select would be left out of the run, so the run was not started.'
        );
        expect(logged('error')).toContain(
            'Tags that exist in the Qlik Sense repository (2): "BSI", "Monthly".'
        );
        // Where an app tag goes in the QMC, not where a sheet tag goes.
        expect(logged('error')).toContain(
            'Check the spelling of the tag, or create it in the QMC (Tags) and put it on the apps (Apps). If the tag is there, check that the account named by --apiuserdir/--apiuserid may read it.'
        );
        expect(logged('error')).not.toContain('App objects');
    });

    test('checks a tag with an apostrophe, quoted as the app lookup quotes it', async () => {
        const tag = "Q1'25 & O'Brien \\ #1";
        const qrs = fakeQrs([tag]);

        await expect(
            verifyQseowAppTagsExist({ qliksensetag: tag }, { qrsClient: qrs })
        ).resolves.toHaveLength(1);
        await listAppsByTag({ qliksensetag: tag });

        // The quoted tag literal, as it reaches QRS in each request.
        const literal = (url) =>
            decodeURIComponent(url.slice(url.indexOf('?filter=') + '?filter='.length)).match(
                /name eq ('(?:[^'\\]|\\.)*')/
            )[1];
        expect(literal(urlsAsked(qrs)[0])).toBe(literal(lookupGet.mock.calls[0][0]));
        expect(literal(urlsAsked(qrs)[0])).toBe("'Q1\\'25 & O\\'Brien \\\\ #1'");
    });

    test('refuses a missing tag with an apostrophe, naming it as given', async () => {
        const qrs = fakeQrs(['Q1 25']);

        const err = await rejectionOf(
            verifyQseowAppTagsExist({ qliksensetag: "Q1'25" }, { qrsClient: qrs })
        );

        expect(err.message).toBe(
            'App tag not found in the Qlik Sense repository: --qliksensetag "Q1\'25"'
        );
    });

    test('checks every tag when several are given, and names each missing one', async () => {
        const qrs = fakeQrs(['Monthly']);

        const err = await rejectionOf(
            verifyQseowAppTagsExist(
                { qliksensetag: ['Monthly', 'Weekly', 'Daily'] },
                { qrsClient: qrs }
            )
        );

        expect(urlsAsked(qrs).filter((url) => url.startsWith('tag/count'))).toHaveLength(3);
        expect(err.message).toBe(
            'App tags not found in the Qlik Sense repository: --qliksensetag "Weekly", --qliksensetag "Daily"'
        );
        expect(logged('info')).toContain('--qliksensetag: tag "Monthly" exists');
    });

    test('refuses the run when QRS cannot answer, rather than assuming the tag exists', async () => {
        const qrs = fakeQrs(['Monthly'], { countStatus: 403 });

        const err = await rejectionOf(
            verifyQseowAppTagsExist({ qliksensetag: 'Monthly' }, { qrsClient: qrs })
        );

        expect(err).toBeInstanceOf(QseowError);
        expect(err.message).toContain(
            'Could not check that the tag "Monthly" named by --qliksensetag exists in the Qlik Sense repository, so the run was not started'
        );
        expect(err.message).toContain('status 403');
    });

    test('checks nothing about sheet tags, which have their own check', async () => {
        const qrs = fakeQrs(['Monthly']);

        await verifyQseowAppTagsExist(
            { qliksensetag: 'Monthly', blurSheetTag: ['Secrte'] },
            { qrsClient: qrs }
        );

        expect(urlsAsked(qrs)).toEqual([
            `tag/count?filter=${encodeURIComponent("(name eq 'Monthly')")}`,
        ]);
    });
});

// A tag may have a comma in its name, so whether `a,b` is one tag or two takes the repository.
describe('a value with a comma in it (issue #1093)', () => {
    test.each([
        ['the name of a tag is that one tag', ['a,b', 'a', 'b'], ['a,b'], ['a,b']],
        ['no tag has that name, so it is a list', ['a', 'b'], ['a,b'], ['a', 'b']],
        ['spaces around the entries do not matter', ['a', 'b c'], [' a , b c '], ['a', 'b c']],
        ['empty entries are left out', ['a', 'b'], [',a,,b,'], ['a', 'b']],
        ['the two ways can be mixed', ['a,b', 'c', 'd'], ['a,b', 'c,d'], ['a,b', 'c', 'd']],
        ['a tag named twice is used once', ['a', 'b'], ['a', 'a,b'], ['a', 'b']],
    ])('%s', async (_case, existing, qliksensetag, tags) => {
        const qrsClient = fakeQrs(existing);

        await expect(resolveAppTags({ qliksensetag }, { qrsClient })).resolves.toEqual({
            tags,
            missing: [],
        });
        // What the run selects its apps by is the same.
        await expect(
            runQseowAppTagPreflight({ qliksensetag }, null, { qrsClient })
        ).resolves.toEqual(tags);
    });

    test('nothing but commas is a tag that does not exist', async () => {
        await expect(
            resolveAppTags({ qliksensetag: [','] }, { qrsClient: fakeQrs(['a']) })
        ).resolves.toEqual({ tags: [], missing: [','] });
    });

    test('asks about each tag once', async () => {
        const qrs = fakeQrs(['a', 'b']);

        await resolveAppTags({ qliksensetag: ['a,b', 'b'] }, { qrsClient: qrs });

        expect(urlsAsked(qrs)).toHaveLength(3);
    });

    test('refuses the run by the missing entry, and says how the value was read', async () => {
        const err = await rejectionOf(
            verifyQseowAppTagsExist({ qliksensetag: ['a,x'] }, { qrsClient: fakeQrs(['a']) })
        );

        expect(err.message).toBe(
            'App tag not found in the Qlik Sense repository: --qliksensetag "x"'
        );
        expect(logged('error')).toContain(
            '--qliksensetag "a,x" was read as a list of 2 tag(s), because no tag has that whole name.'
        );
    });

    test('says nothing about lists when the missing tag was not in one', async () => {
        await rejectionOf(
            verifyQseowAppTagsExist(
                { qliksensetag: ['a,b', 'x'] },
                { qrsClient: fakeQrs(['a', 'b']) }
            )
        );

        expect(logged('error')).not.toContain('was read as a list');
    });

    test('is never a list for a sheet tag, which fails closed', async () => {
        const err = await rejectionOf(
            verifyQseowSheetTagsExist({ blurSheetTag: ['a,b'] }, { qrsClient: fakeQrs(['a', 'b']) })
        );

        expect(err.message).toBe(
            'Sheet tag not found in the Qlik Sense repository: --blur-sheet-tag "a,b"'
        );
    });

    test('asks QRS nothing when no tag was named', async () => {
        const qrs = fakeQrs(['a']);

        await expect(resolveAppTags({ qliksensetag: '' }, { qrsClient: qrs })).resolves.toEqual({
            tags: [],
            missing: [],
        });
        expect(qrs.Get).not.toHaveBeenCalled();
    });
});

describe('runQseowAppTagPreflight', () => {
    test('shows the tags of a list one by one', async () => {
        const live = fakeLive();

        await runQseowAppTagPreflight({ qliksensetag: ['Sales,Finance'] }, live, {
            qrsClient: fakeQrs(['Sales', 'Finance']),
        });

        expect(live.calls).toEqual([
            'begin app tag',
            'done app tag: --qliksensetag "Sales", "Finance"',
        ]);
    });

    test('shows no row and asks QRS nothing when no tag is named', async () => {
        const qrs = fakeQrs(['Monthly']);
        const live = fakeLive();

        await runQseowAppTagPreflight({ qliksensetag: '' }, live, { qrsClient: qrs });

        expect(live.calls).toEqual([]);
        expect(qrs.Get).not.toHaveBeenCalled();
    });

    test('resolves its own row as done with the tag that was checked', async () => {
        const live = fakeLive();

        await runQseowAppTagPreflight({ qliksensetag: 'Monthly' }, live, {
            qrsClient: fakeQrs(['Monthly']),
        });

        expect(live.calls).toEqual(['begin app tag', 'done app tag: --qliksensetag "Monthly"']);
    });

    test('resolves the row as failed before passing the refusal on', async () => {
        const live = fakeLive();

        await expect(
            runQseowAppTagPreflight({ qliksensetag: 'Montly' }, live, {
                qrsClient: fakeQrs(['Monthly']),
            })
        ).rejects.toThrow('--qliksensetag "Montly"');
        expect(live.calls).toEqual(['begin app tag', 'failed app tag']);
    });

    test('runs the check without a live view', async () => {
        await expect(
            runQseowAppTagPreflight({ qliksensetag: 'Montly' }, null, {
                qrsClient: fakeQrs(['Monthly']),
            })
        ).rejects.toThrow('App tag not found');
    });
});
