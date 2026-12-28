# Butler Sheet Icons

**ALWAYS** reference these instructions first and fallback to search or bash commands only when you encounter unexpected information that does not match the info here.

Butler Sheet Icons is a cross-platform Node.js CLI tool for creating sheet thumbnails based on actual sheet layouts in Qlik Sense applications. Works with both Qlik Sense Cloud and Qlik Sense Enterprise on Windows (QSEoW). The tool uses Puppeteer for browser automation and supports creating single executable binaries.

## Onboarding

At the start of each session, read:

1. Any `**/README.md` docs across the project
2. Any `**/README.*.md` docs across the project

## Quality Gates

When writing code, do not finish until all of these succeed:

1. `npm run lint:fix`
2. All unit tests (`npm run test:unit`) pass

If any check fails, fix the issues and run the checks again.

**Then stop.** Green checks mean the work is ready for review, not ready to land.

- **ALWAYS** create a feature branch before the first edit. **NEVER** work on `main`, commit to `main`, or merge to `main` outside a pull request — a PR is the only route in.
- **NEVER** commit, push, open a pull request, or merge unless the user has asked for that step. Authorisation is per request and does not carry over: being asked to open a PR is not permission to merge it.
- Report what changed, how it was verified, and what the commit or PR would say. Then wait for the user.
- Creating GitHub issues and posting comments is allowed without asking — they record findings without changing the code.

When the user does authorise a commit:

- **ALWAYS** group changes by topic — one commit per logical change. Split a mixed working tree into separate commits instead of writing one message that lists everything.
- **ALWAYS** use Conventional Commits (`type: subject`). This is functional, not cosmetic: release-please derives the changelog and the version bump from the type. `feat` gives a minor bump, `fix` a patch, `feat!` or a `BREAKING CHANGE:` footer a major.
- Types configured in `release-please-config.json`: `feat`, `fix`, `chore`, `docs`, `build`, `refactor` (hidden from the changelog). Anything else parses but will not appear where you expect.
- Explain **why** in the body — the diff already shows what changed.
- **NEVER** give a pull request a Conventional Commits title. Commit subjects use `type: subject`; PR titles are ordinary sentences. PRs land as merge commits, and GitHub copies the PR title into the merge commit _body_. release-please cannot parse the merge subject, falls back to the body, and emits a **duplicate changelog entry** for every such PR — the 4.0.0 release PR listed 154 entries for 128 real changes and had to be cleaned by hand.
- If a conventional PR title is genuinely needed, strip the merge body instead: `gh pr merge --merge --body ""`. **ALWAYS** prefer the title rule, since it also covers merges done through the GitHub web UI.
- **ALWAYS** rebase a Dependabot pull request whose commit is older than the last release before merging it with `--body ""`: comment `@dependabot rebase` and wait for the new commit's checks. release-please never reads commits dated before the previous release, so with an empty merge body the change ships but is missing from the release notes — #1195 is missing from 5.4.0's.

## GitNexus Code Intelligence

This repo is indexed in GitNexus as `butler-sheet-icons`. In this multi-repo workspace, always include `-r butler-sheet-icons` on GitNexus CLI commands. GitNexus MCP tools may not be available in VS Code/Copilot chats, so use the CLI unless a `gitnexus_*` tool is actually exposed.

Start by checking index freshness:

```bash
npx gitnexus status
```

If the index is stale, rebuild it before relying on impact analysis:

```bash
npx gitnexus analyze
```

Before modifying a function, class, or method, run upstream impact analysis and report the blast radius to the user:

```bash
npx gitnexus impact -r butler-sheet-icons <symbolName>
```

If the symbol name is ambiguous, inspect context with a file hint:

```bash
npx gitnexus context -r butler-sheet-icons <symbolName> -f src/path/file.js
```

For unfamiliar flows, query the graph before broad grepping:

```bash
npx gitnexus query -r butler-sheet-icons "concept or behavior"
```

Before committing or finalizing a broad refactor, verify the affected scope:

```bash
npx gitnexus detect-changes -r butler-sheet-icons --scope all
```

Warn the user before editing if impact analysis reports HIGH or CRITICAL risk. Do not rename symbols with blind find-and-replace; use a language-server rename or GitNexus-aware rename support if available, then verify with detect-changes.

## Working Effectively

Bootstrap, build, and test the repository:

- Install Node.js 24+ if not available: `apt-get update && apt-get install -y nodejs npm`
- Install dependencies: `npm install`
- **NEVER CANCEL**: Build takes 1-2 minutes for development builds. Set timeout to 5+ minutes.
- **NEVER CANCEL**: Integration tests take 5-20 minutes depending on network connectivity. Set timeout to 30+ minutes.
- Unit tests only (fast, no network): `npm run test:unit`
- Basic functionality test: `npm run test:unit -- --testPathPattern="butler-sheet-icons.test.js" --testTimeout=300000`
- Browser integration tests: `npm run test:integration -- --testPathPattern="browser" --testTimeout=600000`
- Full test suite (unit + integration): `npm test` (takes 15-20 minutes, requires network access to download browsers)

### Build Commands

- Development build: `npx esbuild src/butler-sheet-icons.js --bundle --outfile=build.cjs --format=cjs --platform=node --target=node24 --inject:./src/lib/util/import-meta-url.js --define:import.meta.url=import_meta_url`
- Single executable build (Linux): `node --experimental-sea-config build-script/sea-config.json && cp $(command -v node) butler-sheet-icons && npx postject butler-sheet-icons NODE_SEA_BLOB sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`
- **CRITICAL**: Always clean up build artifacts with `rm build.cjs sea-prep.blob` after builds

### Running the Application

- Show help: `node src/butler-sheet-icons.js --help`
- List available browsers: `node src/butler-sheet-icons.js browser list-available`
- Install browsers: `node src/butler-sheet-icons.js browser install --browser chrome --browser-version latest`
- **NOTE**: Browser installation requires internet access and may take 5-10 minutes

## Validation

**ALWAYS** run through at least one complete end-to-end scenario after making changes:

1. **Basic CLI Validation**: Run `node src/butler-sheet-icons.js --help` and verify all commands show properly
2. **Browser Management**: Test `node src/butler-sheet-icons.js browser list-installed`
3. **Build Validation**: Run the development build command and verify `build.cjs` is created (~6MB)
4. **Test Core Functionality**: Run CLI tests with `npm run test:unit -- --testPathPattern="butler-sheet-icons.test.js"`

### Manual Testing Scenarios

After making changes, **ALWAYS** test at least one of these scenarios:

- **Browser Installation**: `node src/butler-sheet-icons.js browser install --browser chrome` (requires internet)
- **Help System**: Verify all help commands work: `--help`, `qseow --help`, `qscloud --help`, `browser --help`
- **Configuration Loading**: Test with environment variables or config files if modified

### Live QSEoW Verification

Some changes — a thumbnail that should have updated, a login or logout selector, which part of a sheet is captured — can only be confirmed against a real Qlik Sense server. Unit tests cannot show this.

- **ALWAYS** prefer a sandboxed/in-app browser over the user's own signed-in browser, because it starts from a clean profile. Reach for the real browser, with its existing sessions and password manager, only when the task actually needs them. Under Claude Code that ordering is `mcp__Claude_Browser__*` first, `mcp__claude-in-chrome__*` second.
- **ALWAYS** start from a clean browser session: fresh profile, cleared cache, or incognito. A cached page is the most common reason a "verified" result is really the previous run.
- **ALWAYS** establish the app URL first — ask the user, or build it from the run's options: `https://<host>/<prefix>/sense/app/<appId>` (omit `/<prefix>` when no virtual proxy is used). The hub is `https://<host>/<prefix>/hub`.
- **NEVER** type credentials yourself. Click the login button if the form is pre-filled; otherwise ask the user to sign in and wait for confirmation.
- After signing in, open the specific sheet, hub thumbnail, or content library entry the change affects, and report what you **actually saw**.
- **NEVER** describe a change as verified when you had no browser available — give the user the URL and what to look for instead.

## Code Quality and CI Requirements

**ALWAYS** run these before committing or the CI (.github/workflows/ci.yaml) will fail:

- **ESLint**: `npx eslint src/ --max-warnings 0` (may show import/extensions errors, these are expected)
- **Tests**: `npm run test:unit` for fast unit tests, `npm test` for full suite - **NEVER CANCEL**: Full test suite takes 15-20 minutes
- **Build Test**: Verify esbuild works with the development build command above

## Linting, Formatting, and Diffs

- The repo enforces **Prettier** (100 printWidth, 4 tabWidth, single quotes, trailing comma es5; see `.prettierrc.yaml`) and **strict JSDoc rules** via `eslint-plugin-jsdoc`.
- Do **not** do drive-by formatting/indentation changes "by hand". Keep diffs focused on the requested change.
- When you add or modify a function/method/class, include complete JSDoc:
    - Describe behavior.
    - List all params (including object param properties when feasible) with name, type, and description.
    - List return type(s), including `Promise<T>`.
    - Insert an empty line between `@param` and `@returns` blocks.
- Keep log messages free of secrets (tokens, credentials, certificate contents).

## Testing (Jest v30 + ES modules)

- Tests use Jest with ESM support (`node --experimental-vm-modules`).
- Use ESM-friendly Jest imports: `import { jest, describe, test, expect } from '@jest/globals';`
- For **ESM mocking**, mock before importing and then dynamically import:
    - Use `jest.unstable_mockModule('some-module', () => ({ ... }))`
    - Then `const mod = await import('some-module');`
- Prefer placing tests in `__tests__/` folders near the code, using the `*.test.js` naming convention.
- `*.test.js` is the unit-test suffix; `*.integration.test.js` is the integration-test suffix (requires network/credentials/browsers).

### Test Environment Setup

Tests require specific environment variables.
When testing locally, set these by running `source ../butler-sheet-icons-env-p2w1.sh` from the repository root.

In CI, these are set via secrets:

```bash
# For QSEoW tests (optional for development)
export BSI_HOST="your-qseow-server"
export BSI_CERT_FILE="path/to/client.pem"
export BSI_CERT_KEY_FILE="path/to/client_key.pem"
export BSI_APP_ID="app-guid"
# For the QSEoW tests that pick apps by tag. They replace the thumbnails of the listed apps, which
# must be exactly the apps with the tag, two or more. Use another user than BSI_LOGON_USER_ID: Qlik
# Sense allows a user five sign-ins in six minutes. The user needs a licence in Qlik Sense, but no
# password.
export BSI_TAG_TEST_TAG="your-test-tag"
export BSI_TAG_TEST_APP_IDS="first-app-guid,second-app-guid"
export BSI_TAG_TEST_LOGON_USER_DIR="your-user-directory"
export BSI_TAG_TEST_LOGON_USER_ID="your-second-test-user"

# For QS Cloud tests (optional for development)
export BSI_CLOUD_TENANT_URL="https://your-tenant.qlikcloud.com"
export BSI_CLOUD_API_KEY="your-api-key"
export BSI_CLOUD_APP_ID="app-guid"

# Test timing
export BSI_TEST_TIMEOUT="1200000"  # 20 minutes
```

**CRITICAL**: Test timeouts are set to 20 minutes by default. **NEVER** reduce these timeouts.

## Common Tasks

### Repository Structure

```
src/
├── butler-sheet-icons.js          # Main CLI entry point
├── globals.js                     # Global configuration and logger
├── lib/
│   ├── browser/                   # Browser management (install/uninstall)
│   ├── cloud/                     # Qlik Sense Cloud integration
│   ├── qseow/                     # QSEoW (on-premises) integration
│   └── util/                      # Shared utilities
├── __tests__/                     # Main CLI tests
└── Dockerfile                     # Docker build configuration
```

### Key Files to Monitor

When making changes, **ALWAYS** check these files:

- `src/globals.js` - Global logger and configuration
- `src/butler-sheet-icons.js` - Main CLI interface
- `package.json` - Dependencies and scripts
- `.github/workflows/ci.yaml` - CI/CD pipeline
- `eslint.config.js` - Linting configuration
- `jest.config.mjs` - Test configuration

### Running Specific Test Categories

```bash
# Unit tests (fast, no network)
npm run test:unit

# Browser integration tests (5-10 minutes)
npm run test:integration -- --testPathPattern="browser" --testTimeout=600000

# QS Cloud integration tests (10-15 minutes, requires network/credentials)
npm run test:integration -- --testPathPattern="cloud" --testTimeout=900000

# QSEoW integration tests (10-15 minutes, requires network/credentials)
npm run test:integration -- --testPathPattern="qseow" --testTimeout=900000
```

## Architecture Notes

### Key Dependencies

- **Puppeteer**: Browser automation for screenshots
- **Commander.js**: CLI argument parsing
- **Winston**: Logging framework
- **Enigma.js**: Qlik Sense WebSocket API
- **esbuild**: Bundling for single executable
- **Jest**: Testing framework

### Browser Management

The tool can install and manage Chrome browsers via `@puppeteer/browsers`. Chrome only. Browser installation is required for thumbnail generation functionality.

### Build Process

- Development: Uses esbuild to bundle dependencies
- Production: Creates Single Executable Applications (SEA) using Node.js experimental features
- Docker: Multi-stage build with Puppeteer dependencies

## Debugging Tips

1. Use `--loglevel debug` or `--loglevel silly` for detailed troubleshooting
2. Check certificate paths and permissions for QSEoW connection issues
3. Verify API key validity and network connectivity for QS Cloud issues
4. Use `--headless false` to see browser automation for debugging thumbnails
5. Browser installation failures usually indicate network connectivity issues

## Common Issues

### Network Connectivity

- Browser installation requires internet access to Google/Mozilla CDNs
- Tests may fail in sandboxed environments without external network access
- QS Cloud and QSEoW tests require connections to actual Qlik Sense servers

### Build Issues

- ESLint warnings about unused directives are expected and can be ignored
- Import/extensions ESLint errors are known issues with the current configuration
- esbuild requires the specific inject and define parameters for proper bundling

### Test Failures

- Browser tests fail without internet access (expected in CI/sandboxed environments)
- Timeout errors indicate the need for longer timeout values, not faster tests
- Certificate-related test failures require valid QSEoW certificates

## Repo Hygiene

- Do not edit generated artifacts or dependencies (e.g. `node_modules/`, `build/`, `coverage/`, `sea-prep.blob`, `build.cjs`) unless the task explicitly requires it.
- Run `npm run format` before committing to keep formatting consistent.

## Documenting user-facing changes

If a change adds, alters, or removes behaviour a Butler Sheet Icons user can observe — CLI commands or flags, environment variables, defaults, output, or error messages they are expected to act on — stage a page in `docs/to-doc-site/` as part of the same change.

- Write for **Qlik Sense administrators**, not Node developers.
- `docs/to-doc-site/README.md` defines the workflow: an unprefixed file directly in that folder is pending publication; once processed it is renamed with a `done_` prefix and moved to the `done/` subfolder.
- The published site is [butler-sheet-icons.ptarmiganlabs.com](https://butler-sheet-icons.ptarmiganlabs.com), built from [ptarmiganlabs/butler-sheet-icons-docs](https://github.com/ptarmiganlabs/butler-sheet-icons-docs).
- Verify the text against the implementation before publishing rather than trusting the staged draft.

Internal-only changes — refactors, test changes, build or lint tooling — need no doc page.

## Prioritising remaining work

When work remains, **ALWAYS** close by weighing it rather than listing it.

- For each open item, give the rough cost, the value it delivers, and how the two compare.
- Recommend **one** next step, not a menu of options.
- Say plainly when something is not worth doing, and why — a recommendation against acting is as useful as one for it.
- Prefer work that unblocks other work, and flag anything that is cheap now and expensive later.

**CRITICAL REMINDER**: **NEVER CANCEL** long-running builds or tests. Build may take several minutes, tests take 15-20+ minutes. Always use appropriate timeouts (5+ minutes for builds, 30+ minutes for tests).
