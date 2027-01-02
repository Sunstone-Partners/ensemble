# Changelog

## [Unreleased]

## [7.1.7]

### Fixed
- Rebuilt the bundle: the inlined `STAGE_ORDER` from agent-core now lists the twelve `/ensemble:new-feature` stages, including the `prd_approval` and `trd_approval` operator gates.

## [7.1.5]

### Fixed
- Rebuilt the bundle: 7.1.4 was built before the `via` field was added to trust records (`trust-store-io.ts`), so the committed bundle did not match a fresh build. The freshness test now runs wherever `npm ci` has run, because the exact bun in `bundle/BUN_VERSION` is a devDependency, and it fails instead of skipping when `CI` is set and that bun is missing. The test finds that bun without `node_modules/.bin/bun`, which npm 12 leaves a stub (it does not run bun's postinstall) and which `npm run` puts ahead of a good bun on PATH: it uses a PATH entry outside `node_modules/.bin`, then the platform binary under `node_modules/@oven`, then `node_modules/bun/bin/bun.exe` (where bun's postinstall moves the binary under npm 10 and 11).

## [7.1.4]

### Changed
- Rebuilt the bundle after the trust-store file I/O moved into its own module and gained keyed record, check, list and revoke functions (TRD-024). Lifecycle-hook trust behaviour and records are unchanged.

## [7.1.3]

### Fixed
- Rebuilt the bundle from the current agent-core so a `.ensemble/hooks.yaml` with the optional `events:` section (bead events) is accepted, alone or beside `commands:`. The earlier bundle rejected the whole file as invalid, which stopped that project's `command.start` / `command.end` hooks. This plugin does not fire bead events itself; they come from the Ensemble tooling (see the lifecycle hooks guide).

### Added
- Claude Code adapter for command lifecycle hooks: `UserPromptSubmit` starts a run for `/ensemble:<name>`; `Stop`, `StopFailure` and `SessionEnd` end it. Shell handlers only; same `.ensemble/hooks.yaml`, payload, redaction, timeouts and trust store as Pi.
- `trust` subcommand to record trust from a terminal.

### Fixed
- The bundle freshness test no longer fails on any bun other than the one that built the committed bundle: `scripts/build.mjs` records the bun version in `bundle/BUN_VERSION` and the test compares a fresh build only under that version.
