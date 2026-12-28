/**
 * Whether a tag selects the apps it should, and no others.
 *
 * A real run replaces the thumbnails of every app that carries the tag. In the live suites that is
 * fine only for the apps set aside for them, and anybody can put a tag on an app. So the suite is
 * told which apps to expect, and asks this before it makes a real run (issue #983).
 *
 * Under `test-helpers/` for the reason given in `sheet-icon-state.js`.
 */

/**
 * Lists what is wrong with the apps that a tag selects.
 *
 * @param {string} tag - The tag.
 * @param {string[]} expectedIds - The ids of the apps that should carry it.
 * @param {Array<{id: string, name: string}>} taggedApps - The apps that `listAppsByTag` finds. From the
 *     function that a run selects its apps with, so that a fault in that function shows here too.
 *
 * @returns {string[]} One sentence per problem. Empty when there is none.
 */
export const findTagProblems = (tag, expectedIds, taggedApps) => {
    const problems = expectedIds
        .filter((id, index) => expectedIds.indexOf(id) !== index)
        .map((id) => `App ${id} is expected more than once`);

    // One app would pass whether a run takes every app that has the tag or only the first.
    if (new Set(expectedIds).size < 2) {
        problems.push('At least two different apps have to be expected');
    }

    for (const id of new Set(expectedIds)) {
        if (!taggedApps.some((app) => app.id === id)) {
            problems.push(`The tag "${tag}" does not select app ${id}, which should carry it`);
        }
    }

    for (const { id, name } of taggedApps) {
        if (!expectedIds.includes(id)) {
            problems.push(
                `The tag "${tag}" also selects "${name}" (${id}), and a real run would replace its thumbnails`
            );
        }
    }

    return problems;
};
