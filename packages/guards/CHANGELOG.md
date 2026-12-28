# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- `config-protection` rule on `PreToolUse` `Edit|Write|MultiEdit` (the existing hook registration already matches these tools). It blocks edits that weaken quality configuration and steers the agent to fix the code instead. Newly blocked:
  - ESLint (`.eslintrc*`, `eslint.config.*`) and Biome (`biome.json`): turning a rule `off`/`0`, downgrading to `warn`, adding `ignores`/`ignorePatterns`/`eslint-disable`, Biome `"enabled": false`.
  - Prettier (`.prettierrc*`, `prettier.config.*`): enabling `requirePragma`.
  - TypeScript (`tsconfig*.json`): setting `strict`, `noImplicitAny`, `strictNullChecks` and the other strictness flags to `false`, or deleting a `true` flag.
  - Ruff (`ruff.toml`): adding entries to `ignore`, `per-file-ignores`, `exclude` and similar. RuboCop (`.rubocop.yml`): `Enabled: false`, new `Exclude`, `rubocop_todo`.
  - Test-runner and coverage configs (`jest.config.*`, `vitest.config.*`, `.nycrc*`, `.c8rc*`, `.coveragerc`, `pytest.ini`, `tox.ini`, `setup.cfg`, `.rspec`, `phpunit.xml`, `codecov.yml`, `playwright.config.*`, ...): lowering or removing a coverage threshold (`branches`, `lines`, `fail_under`, ...), adding ignore/exclude/skip entries, `passWithNoTests`, switching `check-coverage` off.
  - `Write` is compared against the file on disk; creating a new config file is allowed. Strengthening edits and unrelated edits pass.
- Disable with `{"disable": ["config-protection"]}` in `.ensemble/guards.json`, or `ENSEMBLE_GUARDS=0`; the block message names both. Fails open (exit 0) on any internal error.
- Runtime coverage: Claude Code only (like every guard); not supported on Pi, Codex or OpenCode, where it stays prompt-only (see `docs/guides/runtime-coverage.md`).
- Out of scope (known limits): `package.json`/`pyproject.toml` embedded settings, `.eslintignore`, `.flake8`, `mypy.ini`, and Bash edits (`sed -i`, `echo >`) are not checked; the rule inspects Edit, Write and MultiEdit only.
- Bundled into `ensemble-full` (hook scripts, libs and `trust-runtime/` mirrored).

### Changed
- The `Stop`/`SubagentStop` Definition-of-Done command in `.ensemble/guards.json` no longer runs until you accept it on this machine. An unaccepted command, or one whose text or defining files (`package.json` scripts, Makefiles) changed since acceptance, is not run: the hook prints a visible `systemMessage` warning naming the accept command, appends an entry to `.ensemble/state/unverified-checks.jsonl`, and the stop proceeds (exit 0, never blocked). Existing users with a `dod` command will see this warning until they accept it.

### Documentation
- Rules that block and how to turn each off for a project: `protected-branch`, `force-push`, `bypass-flags`, `br-close-reason`, and (opt-in) `dod`. Every block message names its rule id and the off switch: add `{"disable": ["<rule>"]}` to `.ensemble/guards.json`, or set `ENSEMBLE_GUARDS=0` to disable all guards.

### Fixed
- `protected-branch` now tracks `git checkout`/`switch` (incl. `-b/-B/-c/-C`) earlier in a chained command, so `git checkout main && git commit` is blocked; unknown targets fail open.

### Added
- `PreToolUse` (Bash) guards: commit/push on protected branches, force push to protected branches, `--no-verify`/`--no-gpg-sign` bypass flags, `br close` without `--reason`.
- Opt-in `Stop`/`SubagentStop` Definition-of-Done gate configured in `.ensemble/guards.json`.
- Fail-open on any internal error; `ENSEMBLE_GUARDS=0` disables everything.
