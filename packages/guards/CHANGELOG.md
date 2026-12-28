# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Bundled into `ensemble-full` (hook scripts, libs and `trust-runtime/` mirrored).

### Changed
- The `Stop`/`SubagentStop` Definition-of-Done command in `.ensemble/guards.json` no longer runs until you accept it on this machine. An unaccepted command, or one whose text or defining files (`package.json` scripts, Makefiles) changed since acceptance, is not run: the hook prints a visible `systemMessage` warning naming the accept command, appends an entry to `.ensemble/state/unverified-checks.jsonl`, and the stop proceeds (exit 0, never blocked). Existing users with a `dod` command will see this warning until they accept it.

### Documentation
- The README says what an internal error does: an ordinary call is allowed, a trust-store write and a `git commit` or `git push` command fail closed (OpenCode and Pi adapters).
- Runtime-coverage guide states the guard failure policy: when a guard crashes, times out or cannot start, only a command mentioning `git push` is blocked and every other guarded command is allowed (PRD-2026-757ec9c9 AC-006-1, AC-006-2). On Codex the block is deny JSON printed on stdout, so a hook that is killed or cannot start allows the command. The definition-of-done row for Pi reads Not enforced: no gate runs there, and Pi's guard row says the extension must be installed (5.3.2).
- Rules that block and how to turn each off for a project: `protected-branch`, `force-push`, `bypass-flags`, `br-close-reason`, and (opt-in) `dod`. Every block message names its rule id and the off switch: add `{"disable": ["<rule>"]}` to `.ensemble/guards.json`, or set `ENSEMBLE_GUARDS=0` to disable all guards.

### Fixed
- `protected-branch` now tracks `git checkout`/`switch` (incl. `-b/-B/-c/-C`) earlier in a chained command, so `git checkout main && git commit` is blocked; unknown targets fail open.

### Added
- `PreToolUse` (Bash) guards: commit/push on protected branches, force push to protected branches, `--no-verify`/`--no-gpg-sign` bypass flags, `br close` without `--reason`.
- Opt-in `Stop`/`SubagentStop` Definition-of-Done gate configured in `.ensemble/guards.json`.
- Fail-open on any internal error; `ENSEMBLE_GUARDS=0` disables everything.
