/**
 * Where the help output says that Butler Sheet Icons can ask questions instead (issue #1104).
 *
 * At the end, because that is where the eye is after reading the commands or the options: as the
 * last sentence of the description at the top, nobody read it. `addHelpText()` text is printed as it
 * is, so the lines are broken here, to fit a terminal of 80 columns.
 */

/**
 * The command line that reaches a command, as the user types it.
 *
 * Read from the command's parents when the help is shown, not when the option is added: a command
 * is built before it is put into the program.
 *
 * @param {import('commander').Command} command - The command.
 *
 * @returns {string} For example `butler-sheet-icons browser install`.
 */
const commandLineOf = (command) => {
    const names = [];

    for (let current = command; current; current = current.parent) {
        names.unshift(current.name());
    }

    return names.join(' ');
};

/**
 * End a command's help with how to be asked for its options.
 *
 * Called by `addInteractiveOption()` and nowhere else, so the commands that say it are exactly the
 * ones that have `-i`, which `registry.test.js` holds to the ones that have a wizard.
 *
 * @param {import('commander').Command} command - A command with `-i, --interactive`.
 *
 * @returns {import('commander').Command} The same command, for chaining.
 */
export const pointToOwnWizard = (command) =>
    command.addHelpText(
        'after',
        ({ command: shown }) =>
            `\nTo be asked for what is needed, instead of writing the whole command line, run:\n\n  ${commandLineOf(shown)} -i`
    );

/**
 * End the program's own help with how to start the interactive mode.
 *
 * @param {import('commander').Command} program - The root command.
 *
 * @returns {import('commander').Command} The same command, for chaining.
 */
export const pointToInteractiveMode = (program) =>
    program.addHelpText(
        'after',
        '\nNew to Butler Sheet Icons? To be asked for what is needed, instead of writing a\ncommand line, run:\n\n  butler-sheet-icons interactive'
    );
