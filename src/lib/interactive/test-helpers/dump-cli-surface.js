/**
 * Loaded with `node --import` ahead of the real CLI, by the CLI surface test (issue #1101).
 *
 * Replaces Commander's `parseAsync`, which the entry point calls once it has built the whole
 * program: the root with its `--version`, every top-level command, and whatever a build adds. In
 * its place, the program is written as JSON to the file `CLI_SURFACE_DUMP` names, and the process
 * exits. Nothing is parsed and no command runs, so the dump is the command tree exactly as a user
 * meets it, and only that.
 */
import { writeFileSync } from 'node:fs';
import { Command } from 'commander';

/**
 * One command and everything under it, as plain data.
 *
 * @param {Command} command - The command.
 *
 * @returns {object} Its name, aliases, positional arguments, options and child commands.
 */
const describeCommand = (command) => ({
    name: command.name(),
    aliases: command.aliases(),
    arguments: command.registeredArguments.map((argument) => ({
        name: argument.name(),
        required: argument.required,
        variadic: argument.variadic,
        defaultValue: argument.defaultValue,
        argChoices: argument.argChoices,
    })),
    options: command.options.map((option) => ({
        flags: option.flags,
        long: option.long,
        envVar: option.envVar,
        defaultValue: option.defaultValue,
        presetArg: option.presetArg,
        argChoices: option.argChoices,
        conflictsWith: option.conflictsWith,
        implied: option.implied,
        mandatory: option.mandatory,
        hidden: option.hidden,
    })),
    commands: command.commands.map(describeCommand),
});

/**
 * Writes the program out and exits, in place of parsing. Synchronous, so it serves `parse` as
 * well as `parseAsync`: the dump does not depend on which one the entry point calls.
 *
 * @this {Command}
 */
function dumpInsteadOfParsing() {
    writeFileSync(process.env.CLI_SURFACE_DUMP, JSON.stringify(describeCommand(this)));
    process.exit(0);
}

Command.prototype.parse = dumpInsteadOfParsing;
Command.prototype.parseAsync = dumpInsteadOfParsing;
