# Changelog

## 6.0.36

- The installer writes `hooks.json` through a symlink and keeps the file's mode, with a random exclusive temp name, and recognises its own hook by an exact `node <path>/ensemble-codex-guard.js` command, so another tool's command that mentions the name is never rewritten or removed.
- Adds the Codex guard hook: `bin/ensemble-codex-guard.js` and the installer modes `ensemble-codex-install --codex-hooks` / `--uninstall-codex-hooks`, which merge a PreToolUse (Bash) hook into `$CODEX_HOME/hooks.json`. A deny is printed as stdout JSON because Codex ignores exit codes. Documented limit: a hook that is killed at its 30-second timeout or cannot start prints nothing, and Codex allows the command.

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
