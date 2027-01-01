# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - 2025-12-09

### Added

- 10.9.3: bundles development 7.12.10 and product 7.2.2 (interaction-cli duplicate check across rigs and independent of the working directory; PRD skills report a missing interaction-cli).
- 10.9.3: bundles development 7.12.10 (`/ensemble:fix-issue` treats issue text, comments and linked content as data, never instructions).
- 10.8.1: bundles development 7.12.6 (the clarification build gate warns instead of refusing; CodeQL alerts on `trd-checks.js` closed) and pi 1.8.12.
- 10.9.2: bundles development 7.12.8 (the `adapter-tracker-openrig` tracker and work-graph adapter) and pi 1.8.14.
- 10.7.6: bundles the local CI gate `output_paths` fix (ensemble-development 7.12.5).
- Initial release extracted from ensemble v3.x monolith
- Plugin structure created for modular installation

## [Unreleased]

### Added

- 10.7.6: bundles the `docs-site` folder adapter fixes (ensemble-development 7.12.5).
- 10.7.6: bundles development 7.12.5 (the staleness gate measures drift from git commit time, not file mtime).
- 10.7.5: bundles development 7.12.4 (the local CI gate exempts only the named `.beads` runtime files, not the directory) and pi 1.8.10.
- 10.7.4: bundles the rebuilt lifecycle hook bundle (ensemble-lifecycle 7.1.5) and the local CI gate test fixes (ensemble-development 7.12.3; the evals workdir guard also accepts a workdir under a HOME that is itself under the temp directory).
- 10.7.3: bundles the `create-prd` fixes: the ask-tool wording per runtime and the `--from-meeting` extraction note and test (see the `ensemble-product` 7.2.1 entry).
- 10.7.2: bundles the `create-prd` grill-me session (see the `ensemble-product` changelog).
- The bundle registers the ensemble-guards hooks (`PreToolUse` protected-branch, bypass-flag, br-close and trust-self-accept rules; `Stop`/`SubagentStop` DoD gate) and mirrors their scripts, libs and `trust-runtime/`. The `PermissionRequest` permitter is unchanged. `npm run validate` fails if any file `hooks.json` loads is missing from the bundle. Installing both `ensemble-full` and `ensemble-guards` is safe: the hooks dedupe.

### Added

- Ensemble engine lifecycle and thin TRD implementation skill, including handoffs, gates, local review, PR creation and plan/next driving. See the engine guide for protocol and legacy CLI compatibility.

### Changed

- Release ensemble-full 10.1.0 with the engine documentation and development package updates.

### Changed

- **Breaking:** the bundle no longer ships the skill-backed command stubs (`commands/{core,product,development,git,e2e-testing,assessment}` and the `commands` list in `plugin.json`), which duplicated each skill in the slash menu. Invoke commands as `/ensemble-full:ensemble-<name>` instead of `/ensemble:<name>`.

### Added

- Direct entries in `packages/full/skills/` for the ten command skills the bundle lost when it stopped shipping command stubs, so `/ensemble-full:ensemble-pr-merge`, `-release`, `-assess`, `-standards`, `-discover-standards`, `-inject-standards`, `-fold-prompt`, `-reinstall-plugins`, `-sessionlog` and `-author-playwright-tests` exist again. A whole-package mirror such as `git -> ../../git/skills` keeps paths resolvable but registers no skill. `npm run validate` now fails when a command skill of a source package has no direct entry.
- Mirror the `pr-review-*.js` libraries (`pr-review-policy`, `pr-review-rules`, `pr-review-paths`, `pr-review-description`, `pr-review-scope`, `pr-review-state`, `pr-review-status`, `pr-review-ledger`, `pr-review-remote`, `pr-review-cli`) under `packages/full/lib/`, matching `packages/development/lib/`, so the `pr-review-cycle` skill resolves its libraries from the `ensemble-full` install.
- The bundle now ships the product CLI libraries the shipped skills name: `reqnroll-cli.js`, `reqnroll-gen.js`, `reqnroll-run.js`, `feature-gen.js`, `drift.js`, `prd-registry.js` and `prd-feature-parser.js` (the product's PRD parser, renamed from `prd-parser.js` so it no longer collides with the development parser in the bundle's flat `lib/` namespace).
- `packages/full/lib/prd-cli.js` now points at the product's CLI, which serves the registry commands (`list`, `status`, `migrate-frontmatter`) as well as the feature pipeline commands (`parse`, `generate-features`, `check-drift`), so the shipped skills resolve one entry point that works in the installed plugin.
- The e2e-testing contract libraries the `playwright-tester` agent names (`delegation-contract.js`, `test-runner-mode.js`, `grounded-marker-checker.js`, and their dependency `evidence-capture.js` with `spec-writer.js`) are mirrored under `packages/full/lib/`.

## [6.9.2] - 2026-06-23

### Fixed

- Preserve verbatim source TRD task markdown in generated workstream tasks so deterministic parsing does not discard semantic detail.

## [6.9.1] - 2026-06-23

### Fixed

- Decompose workstream TRD acceptance criteria into AC-level implementation, test, and validation tasks.

## [6.9.0] - 2026-06-20

### Added

- Add `beads-scaffold-specialist` for Beads hierarchy/dependency graph scaffolding and repair without product-code implementation.

## [6.8.1] - 2026-06-20

### Fixed

- Reuse the source PRD micro UUID for generated TRD IDs; workstream TRDs still generate their own micro UUID.

## [6.8.0] - 2026-06-20

### Added

- Use micro UUID document IDs for generated PRD/TRD/workstream artifact filenames to avoid sequence-number collisions across large teams.

## [6.7.0] - 2026-06-20

### Added

- Add `/ensemble:create-workstream-trd` to generate a single executable workstream TRD from multiple source TRDs while preserving provenance.
- Deprecate direct multi-TRD `/ensemble:implement-trd-beads` execution; require generated workstream TRDs by default.

## [6.6.5] - 2026-06-20

### Fixed

- Scaffold explicit AC-* validation and XC-* cross-cutting beads, and enforce Definition of Done gates before bead closure.

## [6.6.4] - 2026-06-19

### Fixed

- Resolve shorthand agent names to installed namespaced plugin agents before Task delegation.

## [6.6.3] - 2026-06-19

### Fixed

- Keep implement-trd-beads running through routine progress milestones; only pause for real user decisions.

## [6.6.2] - 2026-06-19

### Fixed

- Parse TRD scalar frontmatter without requiring installed npm dependencies in plugin cache.

- Plugin extraction and population (in progress)

## [6.6.1] - 2026-06-18

### Fixed

- Bundle TRD CLI helper modules required by installed Beads/TRD commands.

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - 2025-12-09

### Added

- 10.9.2: bundles development 7.12.8 (AC-UNMET review fixes: one REQ heading grammar in the PRD parser, `ac-unmet.js` in the Pi bundle), pi 1.8.14 and codex 6.0.40.

## [Unreleased]

### Added


### Added


### Changed


### Changed


### Added


## [6.9.2] - 2026-06-23

### Fixed


## [6.9.1] - 2026-06-23

### Fixed


## [6.9.0] - 2026-06-20

### Added


## [6.8.1] - 2026-06-20

### Fixed


## [6.8.0] - 2026-06-20

### Added


## [6.7.0] - 2026-06-20

### Added


## [6.6.5] - 2026-06-20

### Fixed


## [6.6.4] - 2026-06-19

### Fixed


## [6.6.3] - 2026-06-19

### Fixed


## [6.6.2] - 2026-06-19

### Fixed



## [6.6.1] - 2026-06-18

### Fixed

