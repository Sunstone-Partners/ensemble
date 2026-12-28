# Changelog

||||||| 25b512e4
## 6.0.37

- Regenerated output for the analyze-requirements and validate-requirements open-marker wording (development 7.12.5).
======
## 6.0.37

- Regenerated output for the local CI gate `output_paths` fix (patterns are refused there; use `output_files`).
- Regenerated output for the analyze-requirements and validate-requirements open-marker wording (development 7.12.5).## 6.0.36

- Regenerated output for the guards fixes in PR #740 (destructive-SQL scoping, config-protection signals, prompt dedupe, project-rule pattern check).

## 6.0.35

- Regenerated output for the `create-prd` ask-tool wording (`ask` in Pi and OMP, not `ask_user`).

## 6.0.34

- Regenerated output for the `create-prd` grill-me session.

## 6.0.32

- Regenerated output for the session handoff note verb and `SessionStart` restore (inline enforcement and handoff, PR 4).

## 5.3.0

- Initial Codex CLI compatibility package
- Generates Codex agent configs, command skills, and copied Ensemble skills
- Adds concise project-scoped `AGENTS.md` and `.codex/config.toml`
- Preloads framework/test skills into translated Codex agents where relevant
- Adds installer script for copying or symlinking Codex artifacts into target projects
- Adds version-sync automation and publish workflow improvements for npm release management
- Adds generated release notes and changelog support for Codex package releases
- Publishes a leaner runtime bundle by shipping framework skills as SKILL.md-only runtime assets
