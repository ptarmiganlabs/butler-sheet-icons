/**
 * Loaded with `node --import` ahead of the real CLI, by the run-contract tests (issue #1090).
 *
 * Swaps the few modules that reach a Qlik Sense server - certificate and content-library checks,
 * app lookups, the per-app work - for env-driven fakes in this folder. Everything else is the real
 * thing: the entry point, Commander, the hooks, `runCommand`, the run report, the signal and crash
 * handlers. That is the point: the exit code and stdout asserted are the ones the shipped CLI
 * produces, with no network.
 *
 * A fake re-exports its real module through a `?bsi-real` URL, which this hook lets through, so
 * every export it does not replace is still there for the rest of the CLI.
 */
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = path.resolve(here, '../../..');

/** Real module, relative to `src/lib` -> its fake, in this folder. */
const REPLACED = {
    'qseow/qseow-certificates.js': 'fake-qseow-certificates.mjs',
    'qseow/qseow-contentlibrary.js': 'fake-qseow-contentlibrary.mjs',
    'qseow/qseow-app-lookup.js': 'fake-qseow-app-lookup.mjs',
    'qseow/qseow-sense-release.js': 'fake-qseow-sense-release.mjs',
    'qseow/qseow-tagged-sheets.js': 'fake-qseow-tagged-sheets.mjs',
    'qseow/qseow-preflight.js': 'fake-qseow-preflight.mjs',
    'qseow/qseow-process-app.js': 'fake-qseow-process-app.mjs',
    'qseow/qseow-plan-app.js': 'fake-qseow-plan-app.mjs',
    'cloud/cloud-test-connection.js': 'fake-cloud-test-connection.mjs',
    'cloud/cloud-apps.js': 'fake-cloud-apps.mjs',
    'cloud/cloud-app-selection.js': 'fake-cloud-app-selection.mjs',
    'cloud/process-cloud-app.js': 'fake-cloud-process-app.mjs',
    'extensions/index.js': 'fake-extensions.mjs',
};

const fakeFor = new Map(
    Object.entries(REPLACED).map(([real, fake]) => [
        pathToFileURL(path.join(lib, real)).href,
        pathToFileURL(path.join(here, fake)).href,
    ])
);

registerHooks({
    resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        const fake = fakeFor.get(resolved.url);

        return fake ? { ...resolved, url: fake, shortCircuit: true } : resolved;
    },
});
