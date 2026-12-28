# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [5.3.0] - 2026-12-28

### Added
- `PostToolUseFailure` hook for Skill, Task and Agent, and an `outcome` (`ok`|`error`) field on `usage.jsonl` rows. A failure row holds only `ts`, `session_id`, `kind`, `name` and `outcome`: never the error message or tool input. User interrupts are not recorded as failures.
- `ensemble-stats --health` (with `--unused-days N`, default 90): failure rate per skill and agent, and skills and agents unused for N days; with `--inventory`, also never-used ones. Rows written before this change are read as `ok`. Other report output is unchanged.

### Added
- Initial local, opt-in telemetry plugin: `UserPromptSubmit` and `PostToolUse` (Skill, Task, Agent) hooks append command/skill/agent usage to `.ensemble/telemetry/usage.jsonl`.
- `ensemble-stats` CLI with usage ranking, `--inventory` zero-use detection and `--json` output.
