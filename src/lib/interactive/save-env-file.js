import { writeFile, stat, copyFile, rename, rm, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { formatEnvFile, envAssignments } from './render-env-file.js';
import { mergeEnvContents } from './merge-env-file.js';

/** Where a saved file goes, relative to the working directory. */
export const ENV_FILE = '.env';

/** Where the previous contents are kept when one is replaced. */
export const BACKUP_FILE = '.env.bak';

/**
 * Read what is already at a path, if anything.
 *
 * @param {string} path - Absolute path to check.
 *
 * @returns {Promise<{exists: boolean, size?: number, modified?: Date, mode?: number}>} What is there.
 */
const existing = async (path) => {
    try {
        const info = await stat(path);

        return { exists: true, size: info.size, modified: info.mtime, mode: info.mode & 0o777 };
    } catch (err) {
        if (err?.code === 'ENOENT') {
            return { exists: false };
        }

        // Anything else - EACCES on the directory, a transient failure on a
        // network share - is not absence. Treating it as absence would skip both
        // the overwrite confirmation and the backup for a file that is really
        // there, which is the one case where those matter most.
        throw err;
    }
};

/**
 * Say what cannot be in the file, and what that means for a run that uses the file alone.
 *
 * Said before anything is written, as the next run says nothing: it has no blur filter at all, so
 * the sheets get readable thumbnails without a warning (issue #1355).
 *
 * @param {import('./render-env-file.js').EnvEntry[]} unsaved - The settings that can't be written.
 * @param {object} theme - Prompt theme.
 *
 * @returns {string} The text to write.
 */
const describeUnsaved = (unsaved, theme) => {
    const blurs = unsaved.filter((entry) => entry.blurs).map((entry) => entry.flag);
    const secrets = unsaved.filter((entry) => entry.secret).map((entry) => entry.name);

    return [
        '',
        `  ${theme.style.error(`Not everything can be saved to ${ENV_FILE}:`)}`,
        ...unsaved.map((entry) => `    ${entry.flag}: ${entry.unsaved}.`),
        '',
        '  A run that uses the file alone goes without what is listed here.',
        ...(blurs.length > 0
            ? [`  The sheets to blur with ${blurs.join(', ')} then get readable thumbnails.`]
            : []),
        ...(unsaved.length > secrets.length
            ? ['  Use the command line shown above to run with all your answers.']
            : []),
        // Never on that command line, where the shell's history would keep it.
        ...(secrets.length > 0
            ? [`  Set ${secrets.join(', ')} in another way than in the file.`]
            : []),
        '',
    ].join('\n');
};

/**
 * Say what an update does to a file that is there already.
 *
 * @param {string} path - The file.
 * @param {import('./render-env-file.js').EnvEntry[]} entries - What is going to be saved.
 * @param {object} changes - What the merge says about it.
 * @param {string[]} changes.removed - The settings whose value goes from the file.
 * @param {string[]} changes.kept - The credentials that are in the file and stay as they are.
 *
 * @returns {string} The text to write.
 */
const describeUpdate = (path, entries, { removed, kept }) => {
    const written = entries.filter(
        (entry) => entry.line && !entry.unsaved && !kept.includes(entry.name)
    ).length;
    const goes =
        removed.length > 0
            ? ` ${removed.length} setting(s) will be removed from it: ${removed.join(', ')}.`
            : '';

    return `${path} already exists. ${written} setting(s) belonging to this command will be updated or added; everything else in the file is left untouched.${goes} A copy is kept in ${BACKUP_FILE} either way.`;
};

/**
 * Save answers to a `.env` file, asking before changing one that exists.
 *
 * A `.env` in a Butler Sheet Icons working directory is where an administrator keeps the settings
 * for *every* command they run from it, so the file is merged, not replaced. What was there is
 * first copied to `.env.bak`, so consenting is recoverable rather than final. One fixed name rather
 * than a timestamp: a predictable file is one an administrator can actually find and restore, where
 * an accumulating pile of dated backups in a working directory is litter nobody reads. A previous
 * `.env.bak` is therefore replaced in turn, which the confirmation says out loud rather than
 * leaving to be discovered.
 *
 * Secrets are a separate question again, defaulting to no, because a credential
 * on disk is a different decision from a set of ports and paths on disk. When
 * they are written the file is `chmod 600`, which is the only protection
 * available for a file the tool has just been asked to create.
 *
 * The last question is asked only when something can't be saved, and defaults to no as well: the
 * file would then describe another run than the one on screen.
 *
 * @param {object} args - Arguments.
 * @param {string} args.commandPath - Command the answers belong to.
 * @param {Array} args.specs - The questions asked.
 * @param {object} args.answers - Answers, keyed by spec key.
 * @param {Set<string>} [args.asked] - Keys of the questions that were put to the user. An answer
 *     emptied in one of them takes its setting out of the file.
 * @param {object} args.runtime - Prompt runtime.
 * @param {object} args.theme - Prompt theme.
 * @param {string} [args.cwd] - Directory to write into. Injectable for tests.
 *
 * @returns {Promise<{saved: boolean, path: string, includedSecrets?: boolean, backupPath?: string,
 *     kept?: string[]}>} What happened, including where the previous contents went if there were any,
 *     and which credentials in the file were left as they were.
 */
export const saveEnvFile = async ({
    commandPath,
    specs,
    answers,
    asked,
    runtime,
    theme,
    cwd = process.cwd(),
}) => {
    const path = resolve(cwd, ENV_FILE);
    const backupPath = resolve(cwd, BACKUP_FILE);
    const current = await existing(path);

    if (current.exists) {
        // Merged, not replaced. Only the settings this command owns change; every
        // other line - other commands' settings, comments, anything the operator
        // put there - is carried across byte for byte. So the question is no
        // longer "may I destroy this file" but the far smaller "may I change
        // these settings in it".
        const entries = envAssignments(specs, answers, { asked });
        const changes = mergeEnvContents(await readFile(path, 'utf8'), entries);

        runtime.write(`\n${theme.style.help(describeUpdate(path, entries, changes))}\n`);

        const proceed = await runtime.ask(
            { key: '_overwriteEnv', type: 'confirm' },
            { message: `Update ${ENV_FILE}?`, default: true, theme }
        );

        if (!proceed) {
            return { saved: false, path };
        }
    }

    const includeSecrets = await runtime.ask(
        { key: '_saveSecrets', type: 'confirm' },
        {
            message: 'Also write the credentials to the file?',
            default: false,
            theme,
        }
    );

    const entries = envAssignments(specs, answers, { includeSecrets, asked });
    const unsaved = entries.filter((entry) => entry.unsaved);

    if (unsaved.length > 0) {
        runtime.write(describeUnsaved(unsaved, theme));

        const anyway = await runtime.ask(
            { key: '_saveRest', type: 'confirm' },
            { message: 'Save the rest anyway?', default: false, theme }
        );

        if (!anyway) {
            return { saved: false, path };
        }
    }

    // Written to a temporary file and renamed over the target, rather than
    // written in place and chmod'd afterwards. Two reasons, both real: a file
    // created with the default umask and restricted a moment later is readable
    // by every account on the machine in between, and chmod cannot close that
    // window when the file already exists and keeps its old mode through the
    // write. Rename carries the temporary file's mode with it, so the
    // credentials never exist at a looser permission than they end at. It also
    // makes the replacement atomic: an interrupted save leaves the previous file
    // intact rather than a half-written one.
    const temporary = `${path}.tmp-${process.pid}`;

    // A file that is there already may hold secrets of its own, so it is never given a looser mode
    // than it had. With credentials, others get no access to it either.
    const mode = (current.mode ?? 0o644) & (includeSecrets ? 0o600 : 0o777);

    let contents;
    let changed = { updated: [], added: [], kept: [] };

    if (current.exists) {
        changed = mergeEnvContents(await readFile(path, 'utf8'), entries);
        contents = changed.contents;
        await copyFile(path, backupPath);
    } else {
        contents = formatEnvFile(commandPath, specs, answers, { includeSecrets });
    }

    try {
        await writeFile(temporary, contents, {
            encoding: 'utf8',
            mode,
        });
        await rename(temporary, path);
    } catch (err) {
        await rm(temporary, { force: true });

        throw err;
    }

    return {
        saved: true,
        path,
        includedSecrets: includeSecrets,
        backupPath: current.exists ? backupPath : undefined,
        updated: changed.updated,
        added: changed.added,
        superseded: changed.superseded ?? [],
        kept: changed.kept,
    };
};
