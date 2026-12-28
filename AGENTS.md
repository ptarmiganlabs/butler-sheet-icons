<!-- gitnexus:start -->

# GitNexus — Code Intelligence

This project is indexed by GitNexus as **butler-sheet-icons**. Use the GitNexus MCP tools to understand code, assess impact, and navigate safely. Read `gitnexus://repo/butler-sheet-icons/context` for live index statistics.

> If any GitNexus tool warns the index is stale, run `npm run gitnexus:index` in terminal first.
>
> **Never run a bare `npx gitnexus analyze`.** It rewrites this managed block, and without
> `--skills` it deletes the generated-skills table below. Re-index only through the
> `npm run gitnexus:*` scripts, which route through `scripts/gitnexus.js` and pass the right
> flags. The read-only subcommands (`impact`, `context`, `query`, `detect-changes`) are safe to
> run directly. See `docs/README.gitnexus.md`.

## Always Do

- **MUST pass `repo: "butler-sheet-icons"` on every GitNexus tool call.** GitNexus never infers the repository from the working directory, and this machine has several indexed, so a call that omits `repo` fails with `Multiple repositories indexed` — identically in the canonical checkout and in a worktree. Omitting it is the single most common reason GitNexus looks broken.
- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream", repo: "butler-sheet-icons"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes({repo: "butler-sheet-icons"})` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept", repo: "butler-sheet-icons"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName", repo: "butler-sheet-icons"})`.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph. From a worktree, see the exception below.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## In a linked worktree

Most work here happens in a worktree under `.claude/worktrees/`. Three things behave differently, and none of them announce themselves.

- **The graph describes the canonical checkout at its last index — `main`, not your branch.** `impact`, `context` and `query` answer "as of `main`": correct for the blast radius of changing existing code, blind to code your branch has just added. This is by design — `scripts/gitnexus-reindex.sh` skips linked worktrees, and the work reaches the index when the branch is merged.
- **`gitnexus_rename` with `dry_run: false` writes to the canonical checkout, not to your worktree.** It resolves every path against the indexed repo root, so it edits files outside your branch. Use `dry_run: true` to get the reference list, then apply the edits yourself in the worktree. This is the one exception to the find-and-replace rule above.
- **`gitnexus_detect_changes` reads the worktree only on GitNexus ≥ 1.6.6.** Earlier versions diffed the canonical checkout instead and answered "No changes detected" for every change made in a worktree — a mandated safety check that silently passed. See `docs/README.gitnexus.md`.

## Resources

| Resource                                            | Use for                                  |
| --------------------------------------------------- | ---------------------------------------- |
| `gitnexus://repo/butler-sheet-icons/context`        | Codebase overview, check index freshness |
| `gitnexus://repo/butler-sheet-icons/clusters`       | All functional areas                     |
| `gitnexus://repo/butler-sheet-icons/processes`      | All execution flows                      |
| `gitnexus://repo/butler-sheet-icons/process/{name}` | Step-by-step execution trace             |

## CLI

| Task                                         | Read this skill file                                        |
| -------------------------------------------- | ----------------------------------------------------------- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md`       |
| Blast radius / "What breaks if I change X?"  | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?"             | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md`       |
| Rename / extract / split / refactor          | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md`     |
| Tools, resources, schema reference           | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md`           |
| Index, status, clean, wiki CLI commands      | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md`             |
| Work in the Cloud area                       | `.claude/skills/generated/cloud/SKILL.md`                   |
| Work in the Browser area                     | `.claude/skills/generated/browser/SKILL.md`                 |
| Work in the Interactive area                 | `.claude/skills/generated/interactive/SKILL.md`             |
| Work in the Qscloud area                     | `.claude/skills/generated/qscloud/SKILL.md`                 |
| Work in the Qseow area                       | `.claude/skills/generated/qseow/SKILL.md`                   |
| Work in the Util area                        | `.claude/skills/generated/util/SKILL.md`                    |
| Work in the Diag area                        | `.claude/skills/generated/diag/SKILL.md`                    |
| Work in the Docs area                        | `.claude/skills/generated/docs/SKILL.md`                    |
| Work in the Scripts area                     | `.claude/skills/generated/scripts/SKILL.md`                 |

<!-- gitnexus:end -->

## Butler Sheet Icons — Agent Guide

## Commands

- `npm ci` — install deps
- `npm run lint:fix` then `npm run test:unit` — required quality gates before commit
- `npm run test:unit` — unit tests only (fast, no network); uses `node --experimental-vm-modules`
- `npm run test:integration` — integration tests only (need real Qlik servers/certs/browsers; long-running)
- `npm run test` — runs both `test:unit` and `test:integration`
- `npm run test:watch` — unit tests in watch mode
- `npm run jest:handles -- --testPathPatterns=<pattern>` — re-run a suite with `--detectOpenHandles`. Only for investigating a suite that does not exit; the flag is deliberately off by default (see `jest.config.mjs`)
- Single test: `node --experimental-vm-modules node_modules/jest/bin/jest.js src/path/to/file.test.js`
- `npm run format` — Prettier
- `npm run build:macos` — produce a macOS SEA binary
- `BSI_BINARY=build/butler-sheet-icons npm run test:binary` — run a built binary beside the source (`src/__tests__/binary.test.js`); it skips without `BSI_BINARY`, and `REQUIRE_BINARY=1` makes that a failure

## Architecture

- **Runtime entrypoint**: `src/butler-sheet-icons.js` — Commander-based CLI
- **Global singleton**: `src/globals.js` (logger + shared state) — many modules depend on it; prefer existing patterns
- **Commands**:
    - `qseow` — Qlik Sense Enterprise on Windows (QSEoW) integration in `src/lib/qseow/`
    - `qscloud` — Qlik Sense Cloud integration in `src/lib/cloud/`
    - `browser` — Puppeteer browser install/management in `src/lib/browser/`
- **Utilities**: `src/lib/util/` — shared helpers (config loading, logging, image processing, etc.)
- **Tests**: `src/__tests__/` for top-level CLI tests; module-specific tests live next to code as `*.test.js`
- **Test types** — `*.test.js` are unit tests (run by `test:unit`); `*.integration.test.js` are integration tests that need external services (run by `test:integration`). Always use the `.integration.test.js` suffix for tests that require network, credentials, real Qlik servers, or browser downloads.
- **ESM-friendly Jest imports** — use `import { jest, describe, test, expect } from '@jest/globals';` at the top of test files.
- **ESM mocking** — use `jest.unstable_mockModule('some-module', () => ({...}))` _before_ importing, then `const mod = await import('some-module');`. Plain `jest.mock()` does not work with ESM.
- **Dockerfile**: `src/Dockerfile` — multi-stage build with Chromium for Puppeteer

## Conventions

- **ESM only** (`"type": "module"`) — use `import`/`export`, avoid `require`
- **Node.js 24+** (`engines.node` in `package.json`) — use modern JS (optional chaining, `??`, top-level await, etc.)
- **Commander** for CLI argument parsing; do not roll new CLI parsers
- **Logging** — use `globals.logger` (winston-based), never `console.log`. Keep log messages free of secrets (tokens, credentials, certificate contents).
- **JSDoc** — enforced via `eslint-plugin-jsdoc` on functions, methods, and classes. Document behavior, list all params (with name/type/description), list return type (including `Promise<T>`), and insert a blank line between the `@param` and `@returns` blocks.
- **Prettier** — 100 printWidth, 4 tabWidth, single quotes, trailing comma `es5`. Config in `.prettierrc.yaml`; run `npm run format` before committing.
- **Config-driven** — many runtime options come from env vars (`BSI_HOST`, `BSI_CERT_FILE`, `BSI_CLOUD_*`, etc.) or a YAML config; avoid hard-coding new env-var reads
- **Dependencies** — Docker/SEA builds use `--omit=dev`; runtime deps must be in `dependencies`, not `devDependencies`
- **Repo hygiene** — do not edit `node_modules/`, `build/`, `coverage/`, `sea-prep.blob`, `build.cjs`, or other generated artifacts. No drive-by formatting/indentation changes — keep diffs focused on the requested change.
- **Document user-facing changes** — if a change adds, alters, or removes behaviour a BSI user can observe (CLI commands or flags, environment variables, defaults, output, or error messages they are expected to act on), stage a page in `docs/to-doc-site/` as part of the same change. Write for Qlik Sense administrators, not Node developers. See `docs/to-doc-site/README.md` for the staging and publication workflow — processed files are renamed with a `done_` prefix and moved to the `done/` subfolder; the published site is [butler-sheet-icons.ptarmiganlabs.com](https://butler-sheet-icons.ptarmiganlabs.com), built from [ptarmiganlabs/butler-sheet-icons-docs](https://github.com/ptarmiganlabs/butler-sheet-icons-docs). Internal-only changes (refactors, test changes, tooling) need no doc page.

## Browser / Puppeteer

- The tool can install/manage Chrome via `@puppeteer/browsers`. Chrome only — the render path speaks the Chrome DevTools Protocol
- Docker images install Chromium at `/usr/bin/chromium-browser`; set `PUPPETEER_EXECUTABLE_PATH` accordingly
- Puppeteer launch options are centralized in `src/lib/browser/` — do not create new browser instances ad hoc
- Long browser sessions can hold files open; always call `browser.close()` (or use the `try/finally` helpers) to avoid hanging tests

## Verifying against a live QSEoW environment

The section above is about the browser BSI drives. This one is about the browser **you** drive. Some changes — a thumbnail that should have updated, a login or logout selector, which part of a sheet gets captured — can only be confirmed by looking at a real server. Unit tests cannot show this.

- **Reach for the internal browser first.** Claude Code's in-app browser (`mcp__Claude_Browser__*`) starts from a clean profile, which satisfies the next point for free. Fall back to Claude in Chrome (`mcp__claude-in-chrome__*`) only when the task needs the user's existing signed-in session or password manager. Other agents: use whatever equivalent browser tooling you have.
- **Start from a clean browser session** — a fresh profile, cleared cache, or an incognito/private window. A cached page is the most common reason a "verified" result is really the previous run.
- **Get the app URL before opening anything.** Ask the user for it, or build it from the run's own options: `https://<host>/<prefix>/sense/app/<appId>`, dropping `/<prefix>` when no virtual proxy is in play. The hub is `https://<host>/<prefix>/hub`.
- **Never type credentials yourself.** If the login form is already filled in, click the login button. Otherwise ask the user to sign in, and wait until they confirm they are done.
- **Look at the specific thing that changed** — the sheet, the hub thumbnail, or the content library entry — and report what you actually saw, not what should have happened.
- **If you have no browser tooling, say so.** Give the user the exact URL and what to look for. Do not describe the change as verified.

## Scheduled live tests

The live tests also run every week with nothing merged, because Qlik Sense can change without a commit here.

- **Qlik Sense Cloud:** `weekly-qscloud-tests.yaml`, on Tuesdays. It starts `ci.yaml` on `main` with `tests_only`, which runs what a merge runs and never gets to release-please. There is no second copy of the tests to keep in step.
- **Client-managed Qlik Sense:** in another repository, on Mondays, because GitHub's runners do not reach a server.
- **A red run has to say whose fault it is.** `scripts/check-qscloud.mjs` runs in a step of its own before the tests, and fails when the tenant, the API key or the test app is the problem. `scripts/report-scheduled-run.mjs` goes by the names of the steps: a failed check is a broken test environment, a failed test is not. If the same commit has passed before, it says so, because then the cause is not in the code here.
- **There is one issue for as long as it lasts.** The first weekly run that does not pass opens it, the next ones comment, and the first that passes closes it.
- **Renaming a step** that talks to the tenant, or adding a job that does, means changing the lists in `weekly-qscloud-tests.yaml`. `src/__tests__/scheduled-run-report.test.js` fails until they agree.
- The other repository uses `scripts/report-scheduled-run.mjs` too, pinned to a commit. Keep it free of npm packages.
- GitHub has left out scheduled runs for weeks at a time, and nothing here notices that. Look before relying on one: `gh run list -R ptarmiganlabs/butler-sheet-icons --workflow weekly-qscloud-tests.yaml`.

## SEA (Single Executable App)

- SEA config: `build-script/sea-config.json` — bundles `build.cjs` and enigma.js JSON schemas as assets
- `scripts/release-*.sh` / `scripts/release-*.ps1` build the release binaries, **all three unsigned**: `sign-macos.yaml` signs and notarizes the macOS one, `sign-win64` in `ci.yaml` signs Windows, and Linux is not signed (see below)
- `scripts/insider-build-*.sh` / `scripts/insider-build-*.ps1` produce insider builds, unsigned. The macOS one is then signed and notarized by `sign-macos.yaml`, as a release is; Windows and Linux insiders stay unsigned
- The macOS binary is tested after it is signed, by `npm run test:binary`, in `sign-macos.yaml`, for a release, an insider build and the signing canary alike; the macOS leg of `pr-unit-tests` builds one, signs it ad hoc with the hardened runtime and `release-config/butler-sheet-icons.entitlements`, and tests that. A missing JIT entitlement makes the binary die at start (exit 133). No job that runs the binary or npm holds the Apple secrets: they are in the signing job alone
- The macOS binary is signed with the identifier `com.ptarmiganlabs.butler-sheet-icons`, releases and insider builds alike, as homing and xray sign with theirs. It goes into the designated requirement, which is how macOS recognises a later build as the same program, so it never changes. `src/__tests__/binary.test.js` pins it, and under a Developer ID signature the whole requirement, team included. Builds up to 5.2.0 were named after the file
- In SEA binaries, `__dirname`/`__filename` are unavailable; use the helpers in `src/lib/util/import-meta-url.js` (injected at build time)
- Always clean up `build.cjs` and `sea-prep.blob` after builds

### Licence texts in the downloads

Every release zip and insider archive holds `THIRD-PARTY-NOTICES.txt` beside the program: the licences of Butler Sheet Icons, of Node.js and of the npm packages in the program.

- `scripts/bundle.mjs bundle` makes it in `build/`, with `scripts/lib/third-party-notices.mjs`, from what esbuild bundled and the production packages in the lockfile. A variant build (`EXTENSIONS_MODULE` or `BUNDLE_TRANSFORM_MODULE` set) makes none and never stops for a licence; `scripts/extensions-canary.mjs` checks that.
- **A build stops when a package has no licence text**, or a licence that is not on the list, and says which list in `third-party-notices.mjs` to add it to. Read what the package's authors state first. `src/__tests__/third-party-notices.test.js` finds the same on the pull request that adds the package.
- Each release job reads its finished zip and stops unless it holds exactly the two files, as they were built. `src/__tests__/release-zips.test.js` runs those steps for Linux and Windows, `src/__tests__/macos-signing-workflow.test.js` for macOS.

### Windows code signing

Releases are signed through **Azure Artifact Signing**, on GitHub-hosted runners, by three jobs in `ci.yaml`. No certificate is stored anywhere and no session has to be open: the signing job authenticates with GitHub's OIDC token.

- `build-win64` runs `scripts/release-win.ps1`, which builds the binary unsigned, smoke-tests `--version` (a variant build's `butler-sheet-icons <version> (<variant>)` headline passes, as a stock one does), checks it carries no signature and records its SHA-256.
- `sign-win64` checks that digest, signs in the `release-signing` environment, verifies the signature with signtool and with Windows, and fails unless the signer is **Ptarmigan Labs AB**. **It must never gain an `actions/checkout`, an `npm` step or a `./scripts` call** — that is what keeps a compromised dependency away from the signing identity. A step that needs the repository belongs in `build-win64` or `publish-win64`.
- `publish-win64` zips `<tag>-win.zip` (`butler-sheet-icons.exe` and `THIRD-PARTY-NOTICES.txt`, nothing else), checks the zipped executable is the one `sign-win64` verified and the licence texts are the ones `build-win64` made, and attaches it to the draft release.
- **Rehearse before a release depends on it:** `gh workflow run ci.yaml -R ptarmiganlabs/butler-sheet-icons --ref main -f rehearse_signing=true` builds and signs `main`'s HEAD and releases nothing; the signed binary stays as the `win64-signed` artifact for three days. It has to be `main`, because `release-signing` admits no other branch. Check that `sign-win64` actually ran, not just that the run is green.
- Two things live outside the repository. The `release-signing` environment holds six variables: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `SIGNING_ENDPOINT`, `SIGNING_ACCOUNT_NAME`, `SIGNING_CERT_PROFILE_NAME`. And the Entra app needs a federated credential whose subject matches exactly what GitHub presents: `repo:ptarmiganlabs@6304190/butler-sheet-icons@381155354:environment:release-signing`. A mismatch fails the login with AADSTS700213. Regenerate the prefix rather than retyping it (`gh api repos/ptarmiganlabs/butler-sheet-icons/actions/oidc/customization/sub --jq .sub_claim_prefix`), and expect a repository or environment rename to break it.
- Insiders builds are not signed.
- `scripts/lib/win-signing.ps1` keeps the signtool lookup and the signature strip that every Windows build needs before postject, and `Test-BsiVersionReport`, the smoke test's `--version` match. A variant build may dot-source it under Windows PowerShell 5.1, so `pr-unit-tests` runs `scripts/diag/win-strip-check.ps1` and `scripts/diag/win-version-check.ps1` under both 5.1 and PowerShell 7.

### macOS code signing

Releases, insider builds and the weekly `macos-signing-canary` are signed with the Developer ID on GitHub-hosted `macos-15`, by one workflow they all call, `sign-macos.yaml`. As for Windows, the job that holds the signing credentials runs no repository code.

- **The caller's build job** runs `scripts/release-macos.sh`, or `scripts/insider-build-mac.sh`, which leaves the binary with an ad hoc signature, uploads it as `macos-arm64-unsigned` and the licence texts as `macos-arm64-notices`, and reports the SHA-256 of both as outputs of the job. It holds no secret.
- **`sign`** checks that it got both files with those digests, signs in the `release-signing` environment, and verifies the signature: the identifier, the team, the hardened runtime and the timestamp. Then it zips the binary as `butler-sheet-icons/butler-sheet-icons`, the layout every release has had, with the licence texts beside it, and has Apple notarize that zip, refusing any verdict but `Accepted`. **It must never gain an `actions/checkout`, an `npm` step or a `./scripts` call, and must never run the binary.** Everything it needs is written out in the workflow, the entitlements included. A step that needs the repository belongs in the caller's build job or in `test`.
- **`test`** runs `npm run test:binary` on the binary, out of that zip, beside the source it was built from.
- **`publish-macos-arm64`**, in `ci.yaml`, checks that it has the zip that was notarized, and attaches it to the draft release.
- **The caller passes the five Apple secrets by name.** A called workflow gets no secret it is not passed, those of its own environment included. `sign-macos.yaml` declares them as required, so a run whose caller leaves one out is refused at its start.
- `src/__tests__/macos-signing-workflow.test.js` holds the workflows to all this, and runs the steps' own shell against stand-ins for Apple's tools on every pull request. Apple's side, a real signature and notarization, is the canary's to prove. Run it after changing `sign-macos.yaml` or `scripts/release-macos.sh`: `gh workflow run macos-signing-canary.yaml -R ptarmiganlabs/butler-sheet-icons --ref main`.

**The signing kit is for variant builds.** `scripts/sign-macos.sh <binary> <zip>` signs, zips and notarizes a binary that is already built, the same way and with the same identifier. No workflow in this repository runs it, but a variant build does, so do not remove it, its keychain library, `release-config/butler-sheet-icons.entitlements` or `release-config/apple-ca/`.

- `scripts/lib/macos-signing-keychain.sh` makes a throwaway keychain in a folder of the run's own, with a password made per run, and imports Apple's CAs into it from `release-config/apple-ca/`.
  - It never writes the default keychain.
  - It refuses when the search list cannot be read.
  - It writes the list back exactly as it found it, minus only its own `bsi-signing-*` entries.

  That is what makes the kit safe on a persistent Mac, such as a self-hosted runner or a maintainer's own machine, and not only on a runner that is thrown away. `scripts/diag/macos-keychain-check.sh` audits such a Mac, by hand.
- Notarization authenticates from that keychain (`notarytool store-credentials`, then `--keychain-profile`), so the twenty-minute wait carries no password on its command line. `PROD_MACOS_CI_KEYCHAIN_PWD` is no longer read.
- `src/__tests__/macos-signing-kit.test.js` runs the kit against stand-ins for Apple's tools on every pull request.

### CI runners

This repository is public, so every job runs on a GitHub-hosted runner: no self-hosted runner group admits a public repository (plabs-house-rules, `rules/ci/public-repositories.md`). Do not add a `self-hosted` label; such a job never starts.

- The QSEoW tests need the homelab, so they run from the private companion **butler-sheet-icons-e2e**, nightly and by hand. Before merging a release-please PR, test its head there: `gh workflow run qseow-e2e.yaml -R ptarmiganlabs/butler-sheet-icons-e2e -f ref=<sha>`.
- The QS Cloud credentials live in the `qscloud-tests` environment, which admits only `main`.

## Security

- No real secrets/keys/certs in repo — secrets are provided via env vars or `BSI_*` vars in CI
- QSEoW certificate handling uses `BSI_CERT_FILE` / `BSI_CERT_KEY_FILE`; ensure files are `chmod 600` before use
- Puppeteer runs in headless mode by default — only switch to `--headless false` for local debugging

## Workflow

The order is: **branch first, implement, verify, stop and report.** Committing, pushing, opening a PR and merging are separate steps that each need the user to ask for them.

- **MUST create a feature branch before making any change.** Check it out before the first edit, so that when a commit is eventually authorised it cannot land on `main`.
- **NEVER commit to `main`, and never merge to `main` outside a pull request.** A PR is the only route into `main` — no direct commits, no fast-forwards.
- **MUST stop once the change is implemented and verified.** Report what changed, how it was verified, and what the commit or PR would say. Then wait.
- **NEVER commit, push, open a pull request, or merge** unless the user has asked for that step. Authorisation is per request and does not carry over — being asked to commit once does not authorise committing next time, and being asked to open a PR is not permission to merge it.
- Creating GitHub issues and posting comments on issues or PRs is allowed without asking. They record findings without changing the code.
- **MUST close by weighing the remaining work.** For each open item give the rough cost, the value it delivers, and then a single recommended next step rather than a menu of options. Say plainly when something is not worth doing, and why.

### When a commit is authorised

- **MUST group changes by topic.** One commit per logical change. Do not lump unrelated edits into a single commit, and split a mixed working tree into separate commits rather than writing one message that lists everything. A reviewer should be able to read one commit and understand one thing.
- **MUST use Conventional Commits** — `type: subject`, or `type(scope): subject`. This is functional, not cosmetic: release-please derives both the changelog and the version bump from the type. `feat` produces a minor bump, `fix` a patch, and `feat!` or a `BREAKING CHANGE:` footer a major.
- **MUST pick `feat!` for a breaking change to the CLI surface.** The surface is BSI's public API (#1101): commands and their aliases, positional arguments, option flags (the program's own `--version` included), environment variable names (the `BSI_` ones, and `NO_COLOR`, `FORCE_COLOR`, `PUPPETEER_EXECUTABLE_PATH` and `PUPPETEER_CACHE_DIR`, which other tools define but BSI honours and documents), accepted values, defaults that change what a run does, and exit codes. Output text, log wording, the run report's text layout, the `--imagedir` layout, the crash dump and the module structure are not part of it, and change in any release.

    `src/lib/interactive/__tests__/cli-surface.test.js` pins the surface. A change to it fails that test until the snapshot is updated with `-u`, in the same commit as the change, so the snapshot diff is in front of the reviewer. Read that diff to choose the type:
    - **Lines only added** (a new command, alias, optional argument, option, variable, accepted value or exit code): `feat`. Except a new `mandatory`, `required` or `conflicts` line, or a new option marked `mandatory` or argument marked `required` on an existing command: a command line that worked would fail, so that is breaking. And except a new `default`, `preset` or `implies` line on an existing option or argument: it changes what a run does with the command line it already had, as a changed default does.
    - **A line removed or changed** (a renamed flag or variable, a removed value, a changed default, an exit code's number): `feat!`, with a `BREAKING CHANGE:` footer that says what a user has to change. Except a removed `mandatory`, `required`, `conflicts` or `hidden` line: making an option or argument optional, allowing two options together, or showing an option in help relaxes the surface and breaks nothing. Arguments are listed in the order they are typed, so a moved `argument` line is breaking.
    - **Not breaking, though the snapshot changes:** the default of `qseow create-sheet-thumbnails --sense-version`, which decides what a run does when nobody names a release (Göran's decision on #1101). It is `auto`: BSI asks the server (#1088). When the server cannot be asked, the newest Qlik Sense release BSI supports is used, and that one moves in a `feat`; the doc site tells admins to name a release to keep it fixed. No other default is exempt, `--schemaversion` included.
    - **Breaking, though the snapshot cannot show it:** a condition that now exits with a different code (a run that exited `1` now exits `2`); moving existing human output to another stream; and refusing a value or a combination of options that was accepted before, such as a stricter parser or a new check across options in the code; and a parser that reads a value differently, such as what an empty value means for a `[true|false]` option (`--flag=`, or its variable set to nothing), which BSI's options decide in their parser's `whenEmpty`, not with `.preset()`. A new condition that gets a new code is a feature. Refusing a value that never did what the documentation says is a `fix`, and its subject names what is now refused: the release notes show the subject, and the doc site tells admins to look for it there.

    A new `BSI_` name in shipped code fails the same test until it is sorted: into the variables read outside the options, which the snapshot pins, or into the names that are not public, with the reason. A variable another tool defines is not caught that way: when BSI starts honouring one and the docs tell admins to set it, add it to that list yourself.
- The types configured in `release-please-config.json` are `feat`, `fix`, `chore`, `docs`, `build` and `refactor`. `refactor` is deliberately hidden from the changelog. A type outside that list still parses, but will not show up where you expect it to.
- Explain **why** in the body, not just what — the diff already says what changed.
- **MUST NOT give a pull request a Conventional Commits title.** Commit subjects use `type: subject`; PR titles must not. Write the PR title as an ordinary sentence — "Ship the Windows binary again, unsigned until a certificate is available", not `fix: ship the Windows binary unsigned`.

    This is not style. PRs land here as merge commits, and GitHub puts the PR title into the **body** of the merge commit. release-please cannot parse the merge commit's subject (`Merge pull request #924 from …`), so it falls back to the body — finds a second conventional commit there — and emits a **duplicate changelog entry** for every such PR. The 4.0.0 release PR had 154 entries for 128 real changes and had to be de-duplicated by hand; 4.0.1 started doing the same.

    If a PR genuinely needs a conventional title for something else, strip the merge commit body instead: `gh pr merge --merge --body ""`. Do not rely on that as the default — it does not help anyone merging through the GitHub web UI, which is why the title rule is the one that holds.

    Dependabot's PRs are the usual case, and the empty body has a trap there. release-please never reads commits dated before the previous release, so a Dependabot PR left open across a release still carries a commit it skips, unless Dependabot has rebased it since. Only the merge commit, dated when it lands, can carry the change into the changelog, and only through its body. Merged with `--body ""`, the change ships but the release notes leave it out: #1195's follow-redirects bump was committed on 2026-10-20, before 5.3.1 was cut on 2026-10-23, and is missing from 5.4.0's notes. So rebase such a PR first — comment `@dependabot rebase`, wait for the new commit and its checks, then merge with `--body ""`. To tell, compare `gh pr view <n> --json commits --jq '.commits[-1].committedDate'` with `gh release list --limit 1 --json createdAt --jq '.[0].createdAt'`; when in doubt, rebase. The date rule is inferred from 5.4.0's notes, not read from release-please's source; plabs-house-rules `rules/git/merging.md` has the evidence.
