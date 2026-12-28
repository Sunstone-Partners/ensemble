# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed (review of PR #740, round 3, #748)
- `destructive-commands`: whole-tree discards that name a revision are blocked (`git checkout HEAD .`, `git checkout HEAD~2 .`, `git restore -s HEAD .`, `git restore --source HEAD .`, `git restore -s HEAD~1 .`), the value after `-s`/`--source` is no longer read as a pathspec, and `git checkout -f`, `git checkout -f <branch>`, `git switch -f` and `git switch --discard-changes` are blocked. Restoring named files and `git checkout <branch> -- .` still pass.
- `destructive-commands`: the temp roots themselves can no longer be deleted (`rm -rf /tmp`, `/tmp/*`, `/private/tmp/*`, `/var/folders`, `/private/var/folders`); paths below them still can.
- `config-protection`: an edit that only adds a rule at `warn` passes again; an error turned into a warn is still blocked, including when the same edit adds an error elsewhere. Matching is linear: a bare rule key can only start where its run of key characters starts, a whitespace pair in the coverage-threshold pattern no longer backtracks, and the ignore/exclude patterns are bounded, so a 150 KB run in `new_string` no longer outlasts the 10 s hook timeout (a timed-out hook allows the edit).
- Tests: every discard shape and temp-root form above; the "rm inside the worktree" cases now use a project under the home directory with a sibling that must be blocked, so they can fail; timing tests with 150 to 200 KB inputs.

### Fixed (review of PR #740)
- `destructive-commands`: the destructive-SQL pattern is tested against the pipeline that names the SQL client, not the whole command, so `grep psql x; echo 'drop table y'` and `psql -c 'select 1' && git commit -m 'drop table notes'` are no longer blocked. SQL piped into the client, or in a heredoc, still is.
- `config-protection`: `optimizeDeps.exclude` and other bundler keys in `vite.config.*` no longer count as weakening test config (only the test runner's own ignore keys and coverage settings do there; `vitest.config.*` keeps the broad signal). Turning an `error` into a `warn` is caught however many more errors than warns the file holds. An unquoted `off`/`0` (`eqeqeq: 0`, `semi: 0`, YAML `no-console: off`) is caught like the quoted form.
- `UserPromptSubmit`: a blocked prompt is always refused with its message; a retry that finds the dedupe lock held no longer exits 2 silently. The dedupe key includes the prompt.
- Project rules: a repeated group that nests an alternation (`((a|aa))+b`, `(?:(?:a|aa))+b`) is rejected as a catastrophic-backtracking risk instead of timing out into a match.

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
- `sensitive-paths` rule on `PreToolUse` `Edit|Write|MultiEdit`. Pure path matching, runs no command. Newly blocked (exit 2): writes to `.env` and `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `credentials`, `credentials.{json,yaml,yml,toml,ini,csv,xml}`, `.credentials`, `*.credentials` (not source files such as `credentials.ts`). Newly asks the user to confirm (`permissionDecision: ask`, exit 0): `.github/workflows/**` and `**/migrations/**`. `.env.example`/`.sample`/`.template`/`.dist` and `*.pub` are never matched. Configure with `"sensitivePaths": {"deny": [...], "ask": [...]}` in `.ensemble/guards.json` (a plain array sets `deny`; each list replaces its default). Disable with `{"disable": ["sensitive-paths"]}` or `ENSEMBLE_GUARDS=0`.
- `destructive-commands` rule on `PreToolUse` Bash, built on the existing `lib/shell.js` parser (so `bash -c`, `&&` chains and `cd` are followed). Newly blocked: `rm -r`/`-rf` on a path outside the project/worktree (including `/`, `~`, `$HOME`; temp directories and unresolvable `$VAR` targets are allowed); `git reset --hard`; `git clean -f` (`-n`/`--dry-run` allowed); `git checkout -- .`, `git checkout .`, `git checkout HEAD -- .`, `git restore .` (`restore --staged .` allowed); SQL `DROP TABLE|DATABASE|SCHEMA|INDEX|VIEW|...` and `TRUNCATE` passed to `psql`, `mysql`, `mariadb`, `sqlite3`, `sqlcmd`, `duckdb` and similar clients. Disable with `{"disable": ["destructive-commands"]}` or `ENSEMBLE_GUARDS=0`. Fails open on any internal error.
- Runtime coverage for both rules: Claude Code only; not supported on Pi, Codex or OpenCode, where they stay prompt-only (see `docs/guides/runtime-coverage.md`). Limits: Bash redirects (`echo > .env`) and SQL inside script files are not inspected.
- Overlap with `ensemble-permitter`: none to remove. The permitter is a `PermissionRequest` allow/deny list the user maintains in settings; these are built-in `PreToolUse` rules that apply before any permission decision.
- Project-defined guard rules: declare `{id, event, match: {tool, command|path|prompt}, action: warn|block, message}` under `"rules"` in `.ensemble/guards.json` and the hook enforces them. Newly possible: block or warn on a `Bash` command (`match.command`), on an `Edit|Write|MultiEdit` path (`match.path`, project-relative) or on a user prompt (`match.prompt`, new `UserPromptSubmit` hook `hooks/user-prompt.js`), with your own message. Pure pattern rules run no command and need no trust step. A rule with `"run"` runs a command only when the pattern matched and fires when it exits non-zero; it is not run until you review and trust it in your own terminal (REQ-008 trust store, id `check:guard-<id>`; the trust CLI reads the command from `guards.json`), a visible warning names the exact line, and changing the command asks again.
- Safety of rules from a repository file: patterns longer than 200 characters, with backreferences, with a repeated group containing `+`, `*`, `{n,}` or `|`, or with more than 4 unbounded quantifiers are rejected; matching runs under a 100 ms limit per pattern on two 64 KB windows (head and tail of the text), and all project rules share a 5 s budget (`run` commands: default 3 s, max 7 s, under the 10 s hook limit). A block rule that cannot be decided (time limit hit, or text longer than both windows) is treated as a match, so padding cannot evade it. A project `block` rule also applies where a built-in rule only asks (for example migrations). An invalid or unsafe rule is ignored with a visible warning; a malformed `guards.json` never blocks (fails open). Disable one rule with `{"disable": ["project-rule:<id>"]}`, all with `"project-rules"`, everything with `ENSEMBLE_GUARDS=0`; block messages name the switch.
- `/ensemble:guard-rule` (skill `ensemble-guard-rule`): drafts a rule from a plain-language request ("don't touch generated files"), checks it against example paths or commands, and saves it to `.ensemble/guards.json` only on approval. In `ensemble-full` the command is `/ensemble-full:ensemble-guard-rule`.
- Runtime coverage: Claude Code only; not supported on Pi, Codex or OpenCode, where project rules are not enforced (see `docs/guides/runtime-coverage.md`). The hook matcher covers `Bash`, `Edit`, `Write` and `MultiEdit`; other tools are not matched.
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
