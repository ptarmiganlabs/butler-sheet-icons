<!--
DRAFT — not yet published.

Covers issue #893: the environment variable that sets `browser uninstall-all`'s log level was
`BS_BROWSER_UIA_LOG_LEVEL`, missing the `I` every other variable's `BSI_` prefix has. From 6.0.0 it
is `BSI_BROWSER_UIA_LOG_LEVEL`, and the old name is no longer read.

PUBLISHER NOTES:

1. TARGET PAGES:
   - `reference/browser.md`, **uninstall-all**: regenerate the option table, which still shows
     `BS_BROWSER_UIA_LOG_LEVEL`:

         npm run docs:cli-tables -- ../butler-sheet-icons-docs/docs/reference/browser.md --write

     Do not edit the table by hand. Then add **The log level variable is now
     BSI_BROWSER_UIA_LOG_LEVEL** (below) under a `::: warning Changed in BSI 6.0.0` callout, after
     the table.
   - `guide/advanced/ci-cd.md`: add **Upgrading to 6.0.0** (below) to the section of that name,
     which `exit-codes-and-json-run-report.md` creates.

2. PUBLISH AFTER `exit-codes-and-json-run-report.md`, which creates the **Upgrading to 6.0.0**
   section this draft adds to. Both describe 6.0.0.

3. VERSION GATE: requires Butler Sheet Icons 6.0.0. Re-read the open release-please PR title at
   publishing time rather than trusting this note.
-->

# browser uninstall-all: the log level variable is now BSI_BROWSER_UIA_LOG_LEVEL

> **Requires Butler Sheet Icons 6.0.0 or later.** This is a breaking change for anyone who set the
> old name. Nothing fails: the old name is ignored, and the log level goes back to `info`.

## The log level variable is now BSI_BROWSER_UIA_LOG_LEVEL {#uninstall-all-log-level-variable}

Every environment variable Butler Sheet Icons defines starts with `BSI_`, except one: until 6.0.0,
`browser uninstall-all` read its log level from `BS_BROWSER_UIA_LOG_LEVEL`, missing the `I`. That
was a typo, never a convention.

From 6.0.0 the variable is `BSI_BROWSER_UIA_LOG_LEVEL`, like every other one:

| Before 6.0.0               | From 6.0.0                  |
| -------------------------- | --------------------------- |
| `BS_BROWSER_UIA_LOG_LEVEL` | `BSI_BROWSER_UIA_LOG_LEVEL` |

The old name is no longer read, and Butler Sheet Icons does not warn when it is set. A job that
still sets it runs as before, but logs at the default level, `info`, instead of the level it asks
for.

The `--loglevel` option on the command line is unchanged, and it still takes precedence over the
variable.

### If you set BSI_BROWSER_UIA_LOG_LEVEL already

`BSI_BROWSER_UIA_LOG_LEVEL` is the name anyone would guess. Before 6.0.0 it had no effect on
`browser uninstall-all`. From 6.0.0 it does: if it is set where `browser uninstall-all` runs, the
command now logs at that level.

Its value must then be one of the six log levels: `error`, `warn`, `info`, `verbose`, `debug` or
`silly`. Unless `--loglevel` is given as well, any other value stops the command before it removes
anything, with an error naming the variable and the levels it accepts, and exit code `1`. Before
6.0.0 such a value was never read.

## Upgrading to 6.0.0

If anything sets `BS_BROWSER_UIA_LOG_LEVEL` for `browser uninstall-all`, rename it to
`BSI_BROWSER_UIA_LOG_LEVEL`. Look in the places a variable can come from:

- the scheduler's job definition, or the script that starts the command;
- the shell or the Docker container's environment;
- a `.env` file in the folder the command runs from.

Searching those places for `BS_BROWSER_UIA_LOG_LEVEL` finds every one left. Do not run
`browser uninstall-all` just to test the variable: it removes every browser in the Butler Sheet
Icons cache.

Only `browser uninstall-all` is affected. The other commands' variables already started with `BSI_`.
