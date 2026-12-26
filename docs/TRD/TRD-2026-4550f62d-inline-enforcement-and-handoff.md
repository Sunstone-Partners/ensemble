---
document_id: TRD-2026-4550f62d
label: trd-inline-enforcement-and-handoff
prd_reference: docs/PRD/PRD-2026-4550f62d-inline-enforcement-and-handoff.md
prd_version: 2.1.1
version: 1.0.2
status: Draft
date: 2026-12-25
design_readiness_score: 4.0
kind: trd
constitution_compliance: passed
ensemble_implement_trd_beads:
  branch_name: feature/trd-2026-4550f62d-inline-enforcement-and-handoff
  use_proposed: true
  stacked_prs: false
---

# TRD-2026-4550f62d: Inline Enforcement and Session Handoff

Constitution compliance: passed

## Architecture Decision

**Chosen: plain Node hooks that reuse existing packages.** Guard behaviour stays in `packages/guards`; edit checks and handoff logic live in `packages/development/lib` and are reached through the `ensemble` CLI; `packages/full` mirrors both. The trust store gains keyed functions in `agent-core`, in a module with no third-party imports, and is generated as CommonJS into `guards` and `development`. No new package and no new third-party dependency.

| Alternative | Why not |
|---|---|
| Bundle TypeScript from `agent-core` with bun, as `lifecycle-claude` does | The committed bundle depends on the bun version and guards would need a build step |
| A new `ensemble-hooks` package | A fifth place to register and version, with no behaviour of its own |
| Reimplement an acceptance store in `guards` | The PRD requires extending the existing trust store |

The codebase and the PRD settle the approach, so no option choice was put to the approver.

## System Architecture

| Component | Location | Event | Role |
|---|---|---|---|
| Guard hooks | `guards/hooks/pre-bash.js`, `stop-gate.js` | PreToolUse, Stop, SubagentStop | Existing rules, self-acceptance block, gated command |
| Acceptance | `lib/acceptance.js`, `lib/trust-cli.js`, `lib/trust-runtime/` in `guards` and `development` | called by hooks and the user | Digest, accept, list, revoke |
| Old-copy check | `full` | SessionStart, UserPromptSubmit | Block or warn while an old `ensemble-guards` is installed |
| Edit checks | `development/lib/checks.js`, `post-edit.js` | PostToolUse | Run accepted checks, report |
| Handoff | `development/lib/handoff.js` and hook scripts | Stop, PreCompact, SessionEnd, SessionStart | Write and restore records |
| Bundle | `full/hooks/hooks.json` and mirrors | all of the above | Default registration |

**Data**

- Acceptance: `~/.ensemble/trusted-hooks.json`, unchanged version 1 format; one entry per command under the key `<project realpath>::ensemble-command::<id>`. Existing readers keep these entries.
- Checks: `.ensemble/checks.json`, user-editable.
- Handoff: `~/.ensemble/handoff/<sha256 of worktree realpath>/<session_id>.json`, owner-only. Off switch: `.ensemble/handoff.json` or `<XDG config>/ensemble/handoff.json`.
- Not verified: `.ensemble/state/unverified-checks.jsonl`, read by the engine close report.

**Flows**

- Edit: PostToolUse payload, match checks, verify acceptance, run without a shell, filter diagnostics by `structuredPatch` lines, exit 2 with stderr only when there is something to say.
- Restore: SessionStart `source` selects the record; output goes in `additionalContext`.

**Probe basis** (PRD, headless, manual compaction): `SessionStart` and `PostToolUse` injection work; `PreCompact` output is not used to restore. `structuredPatch` was seen in a `Write` response; `Edit` and `MultiEdit` are to be confirmed in TRD-013.

**Pi:** not in the first release (PRD REQ-013); TRD-022 documents the gap.

## Threat Model

Trigger: REQ-008 (running repository-supplied commands) and REQ-009 to REQ-012 (session data kept on disk).

### Assets

- The developer's account and files: any accepted command runs with them.
- The acceptance store in `~/.ensemble/`.
- Handoff records: file names, branch and bead names, free-text notes.

### Trust Boundaries

- Cloned or pulled repository to hook process.
- Agent tool calls to the acceptance store.
- Stored record to agent context.

### Threats and Mitigations

| Boundary | STRIDE | Threat | L/I | Mitigation | Task |
|---|---|---|---|---|---|
| Repository to hook | Elevation | A cloned or pulled config runs a command | M/H | No run without acceptance; digest covers command and definitions | TRD-002, TRD-005, TRD-013 |
| Agent to store | Elevation | The agent accepts a command for itself | M/H | Block accept command and store writes on every writing tool, not disableable by the repository | TRD-003, TRD-004 |
| Old install | Elevation | A 5.2.1 copy runs an unaccepted command | M/H | Block prompts while an old copy is enabled and a gate is configured | TRD-025 |
| Hook to itself | Tampering | A planted lock suppresses a guard | L/H | Locks outside the repository with expiry; never turn a block into a pass | TRD-007 |
| Repository to hook | Tampering | A store shipped inside the repository grants trust | L/H | Refuse a store inside the project | TRD-002, TRD-003 |
| Record to context | Tampering | Notes, branch or file names carry instructions | M/M | Framed as data, size-capped | TRD-020 |
| Record on disk | Information disclosure | Credentials in notes | M/M | Scrub, cap, owner-only, outside git | TRD-018, TRD-019 |
| Repository to hook | Denial of service | A hanging check or gate | M/M | Time limits, process-group kill, fail open | TRD-014 |

### Residual Risks

- Acceptance is not a sandbox: files an accepted command calls can change unnoticed. Owner: maintainers; revisit on any report.
- The self-acceptance block is a pattern match. An agent with a shell can evade it, for example through an indirect script. It does not replace permission prompts.
- Old-copy detection reads Claude Code's record of installed plugins, whose format is not a documented contract (TRD-025 confirms it). If it cannot be read, the user is only warned.
- A user with only the old `ensemble-guards` installed gets no protection until they update.
- A gate command first created during a turn, with an old copy still enabled, is run once by the old Stop hook before any new prompt is blocked.
- `trust-self-accept` ignores both a repository `disable` entry and `ENSEMBLE_GUARDS=0`. It is part of the acceptance mechanism (REQ-008); the REQ-003 off switches (AC-003-1) apply to the guard rules.

## Master Task List

### PR 1: Stop-gate command acceptance
**Shippable State:** A repository's definition-of-done command no longer runs until the user has accepted it on this machine.

- [x] **TRD-024** In `agent-core`, move trust-store I/O into a module that imports only Node builtins and add keyed record, check, list and revoke functions; regenerate `bead-hooks-runtime`, rebuild `lifecycle-claude/bundle` and bump `ensemble-lifecycle` (8h) [satisfies REQ-008]
  - Target Files: packages/agent-core/src/lifecycle-hooks/index.ts, packages/agent-core/src/lifecycle-hooks/trust-store-io.ts, packages/agent-core/src/lifecycle-hooks/trust-store.ts
  - Validates PRD ACs: AC-008-4
  - Implementation AC:
    - [x] Given a key of `<realpath>::ensemble-command::<id>`, when it is recorded and checked, then the repository-containment check uses the real project path, not the key
    - [x] Given existing lifecycle-hook records, when the new functions write, then those records are unchanged
- [ ] **TRD-024-TEST** Keyed store API tests in agent-core (4h) [verifies TRD-024] [satisfies REQ-008] [depends: TRD-024]
  - Target Files: packages/agent-core/tests/lifecycle-hooks/trust-store-keyed.test.ts
  - Validates PRD ACs: AC-008-4
  - Test AC:
    - [ ] Scenario: AC-008-4 -- Given accepted commands, When the user lists them, Then they can revoke any of them
- [ ] **TRD-001** Generate from one source into both `guards` and `development`, with drift checks: the dependency-free store copy (`lib/trust-runtime/`), and `acceptance.js`, `trust-cli.js`, `dedupe.js` and the self-accept rule (authored in `guards/lib`, copied into `development/lib`); `full/lib` mirrors the `guards` files (6h) [satisfies ARCH] [depends: TRD-024]
  - Target Files: packages/development/lib/trust-runtime/trust-store-io.js, packages/guards/lib/trust-runtime/trust-store-io.js
  - Validates PRD ACs: none (enabling work)
  - Implementation AC:
    - [ ] Given a copy of `packages/guards` or `packages/development` outside the repository, when each hook and CLI is loaded, then no module outside Node builtins and the package is needed
    - [ ] Given a hand edit to a generated copy, when `npm run generate:validate` runs, then it fails
- [x] **TRD-002** Command acceptance: `guards/lib/acceptance.js` with digest over the command and its definition files, records keyed `<realpath>::ensemble-command::<id>` in `trusted-hooks.json`, list and revoke (8h) [satisfies REQ-008] [depends: TRD-001]
  - Target Files: packages/development/lib/acceptance.js, packages/development/lib/shell.js, packages/guards/lib/acceptance.js
  - Validates PRD ACs: AC-008-2, AC-008-6
  - Implementation AC:
    - [ ] Given a command `npm run x`, when its digest is computed, then it covers the command text and the `scripts.x`, `scripts.prex` and `scripts.postx` entries
    - [ ] Given `npm test`, `pnpm`, `yarn`, `bun run`, `make` or commands joined with `&&`, when the digest is computed, then the script or Makefile behind each part is covered
    - [ ] Given a command that cannot be parsed, when the digest is computed, then the whole `package.json` and Makefile are covered
    - [ ] Given an acceptance id, when it is formed, then it is `dod` or `check:<name>`
    - [ ] Given an existing lifecycle-hook record, when a command record is written by either the old or the new code, then both records survive
- [ ] **TRD-002-TEST** Acceptance digest and store tests (5h) [verifies TRD-002] [satisfies REQ-008] [depends: TRD-002]
  - Target Files: packages/guards/tests/acceptance.test.js
  - Validates PRD ACs: AC-008-2, AC-008-6
  - Test AC:
    - [ ] Scenario: AC-008-2 -- Given an accepted command that later changes, When it would run, Then acceptance is required again
    - [ ] Scenario: AC-008-6 -- Given an accepted command whose definition lives in a repository file (a `package.json` script, a Makefile target or similar), When that definition changes, Then acceptance is required again
- [x] **TRD-003** Accept flow: `trust-cli.js` shipped in `guards` and `development` and mirrored in `full` (`ensemble trust` delegates to it); interactive confirm in the user's own terminal or non-interactive with an explicit digest; states what is not covered (8h) [satisfies REQ-008] [depends: TRD-002]
  - Target Files: packages/development/lib/trust-cli.js
  - Validates PRD ACs: AC-008-3, AC-008-7, AC-008-8
  - Implementation AC:
    - [ ] Given no TTY and no `--digest`, when accept is run, then nothing is recorded and the exit code is non-zero
    - [ ] Given a store path inside the repository, when accept is run, then it is refused
    - [ ] Given a guards-only or development-only install, when a command is skipped, then the warning prints a full `node "<plugin root>/lib/trust-cli.js" accept` command that works in any terminal
- [ ] **TRD-003-TEST** Accept-flow tests through the CLI entry point (4h) [verifies TRD-003] [satisfies REQ-008] [depends: TRD-003]
  - Target Files: packages/guards/tests/trust-accept-e2e.test.js
  - Validates PRD ACs: AC-008-3, AC-008-7, AC-008-8
  - Test AC:
    - [ ] Scenario: AC-008-3 -- Given a folder already trusted in Claude Code but with no Ensemble acceptance, When a configured command would run, Then it does not run and the user is told how to accept it
    - [ ] Scenario: AC-008-7 -- Given a command being accepted, When the user is asked, Then they are told that files the command goes on to call or read are not covered
    - [ ] Scenario: AC-008-8 -- Given an operator setting up a machine, When they accept an exact command without an interactive terminal, Then the acceptance is recorded outside the repository, and nothing inside the repository can grant it
- [x] **TRD-004** Guard rule `trust-self-accept` for `Bash`, `Write`, `Edit` and `MultiEdit`: block agent calls that accept a command or write the trust store; not disableable: add a `Write|Edit|MultiEdit` matcher to `hooks.json`, read `tool_input.file_path` in `pre-bash.js`, and run this rule before the `disabled()` test (6h) [satisfies REQ-008] [depends: TRD-003]
  - Target Files: packages/guards/hooks/hooks.json, packages/guards/hooks/pre-bash.js, packages/guards/lib/guards.js
  - Validates PRD ACs: AC-008-8
  - Implementation AC:
    - [ ] Given an agent Bash, Write or Edit call targeting the store, `trust-cli.js accept` or `ensemble-cli.js trust accept`, when PreToolUse runs, then it is blocked with rule `trust-self-accept`
    - [ ] Given `ENSEMBLE_GUARDS=0`, when an agent tries to accept a command, then it is still blocked
    - [ ] Given a repository `guards.json` that lists the rule in `disable`, when PreToolUse runs, then the rule still applies and no block message suggests disabling it
- [ ] **TRD-004-TEST** Self-acceptance is blocked through `pre-bash.js` (3h) [verifies TRD-004] [satisfies REQ-008] [depends: TRD-004]
  - Target Files: packages/guards/tests/self-accept-prebash.test.js
  - Validates PRD ACs: AC-008-8
  - Test AC:
    - [ ] Scenario: AC-008-8 -- Given an operator setting up a machine, When they accept an exact command without an interactive terminal, Then the acceptance is recorded outside the repository, and nothing inside the repository can grant it
- [x] **TRD-005** Gate the definition-of-done command in `stop-gate.js`: unaccepted or changed commands do not run, warn visibly, never block the stop; acceptance is loaded inside `checkStop` only (5h) [satisfies REQ-008] [depends: TRD-002]
  - Target Files: packages/guards/hooks/stop-gate.js, packages/guards/lib/guards.js
  - Validates PRD ACs: AC-008-1, AC-008-5
  - Implementation AC:
    - [ ] Given acceptance code that fails to load, when a protected-branch push is attempted, then it is still blocked and the gate command does not run
    - [ ] Given an unaccepted command, when the Stop hook runs, then it exits 0, prints JSON with a `systemMessage` warning on stdout naming the accept command and writes an entry to `.ensemble/state/unverified-checks.jsonl`
- [ ] **TRD-005-TEST** Stop-gate acceptance tests with real Stop payloads (4h) [verifies TRD-005] [satisfies REQ-008] [depends: TRD-005]
  - Target Files: packages/guards/tests/stop-gate-acceptance.test.js
  - Validates PRD ACs: AC-008-1, AC-008-5
  - Test AC:
    - [ ] Scenario: AC-008-1 -- Given a freshly cloned repository with configured commands, When a session edits a file or stops, Then no configured command runs until the user accepts it
    - [ ] Scenario: AC-008-5 -- Given an existing `ensemble-guards` user with an unaccepted definition-of-done command, When a session stops, with either plugin installed, Then the command does not run, a visible warning says so, stopping is not blocked, and the changelog describes the change
- [ ] **TRD-006** Engine `implement close` and `report` check acceptance of the configured commands themselves; other unattended runs report through the Stop warning and `unverified-checks.jsonl` (5h) [satisfies REQ-008] [depends: TRD-005]
  - Target Files: packages/development/lib/engine/unverified-checks.js, packages/development/lib/engine/verbs/implement-close.js
  - Validates PRD ACs: AC-008-9
  - Implementation AC:
    - [ ] Given an unaccepted command and no pre-written state file, when the engine close runs, then its report lists the check as not verified
- [ ] **TRD-006-TEST** Close report shows not-verified checks through the engine close verb, with nothing seeded (4h) [verifies TRD-006] [satisfies REQ-008] [depends: TRD-006]
  - Validates PRD ACs: AC-008-9
  - Test AC:
    - [ ] Scenario: AC-008-9 -- Given an unattended run with an unaccepted configured command, When it finishes, Then its result reports that check as not verified
- [ ] **TRD-030** Live check of PR 1: the stop-gate warning interactively and with headless `claude -p`; if headless output omits it, return AC-008-9 to the approver (2h) [satisfies REQ-004] [depends: TRD-005]
  - Validates PRD ACs: AC-004-1
  - Implementation AC:
    - [ ] Given an unaccepted command, when a real session stops, interactive and headless, then what each shows is recorded in `docs/reports/`
- [ ] **TRD-030-TEST** Live evidence exists for both modes (1h) [verifies TRD-030] [satisfies REQ-004] [depends: TRD-030]
  - Validates PRD ACs: AC-004-1
  - Test AC:
    - [ ] Scenario: AC-004-1 -- Given a real Claude Code session with the built bundle, When the protected-branch, `br close` reason and stop-gate cases are tried, Then each result is recorded as release evidence
- [ ] **TRD-026** Version and changelog work for PR 1: every changed plugin (`plugin.json`, `package.json`, both marketplace files, and `full` whenever any package changes) (2h) [satisfies ARCH] [depends: TRD-006]
  - Validates PRD ACs: none (enabling work)
  - Implementation AC:
    - [ ] Given the PR 1 changes, when `npm run validate` and `scripts/validate-release-bump.js` run, then versions agree and each changed plugin, and `full`, is higher than on the base branch

### PR 2: Guards in `ensemble-full`
**Shippable State:** A new ensemble-full install blocks protected-branch commits and hook bypasses with no further setup.

- [x] **TRD-007** Once-per-event dedupe in `~/.ensemble/locks`: key `tool_use_id` for tool events, session id, `agent_id` when present, and transcript size for `Stop` and `SubagentStop`, 10-minute expiry; a lock never turns a block into a pass (6h) [satisfies REQ-002] [depends: TRD-005]
  - Validates PRD ACs: AC-002-1
  - Implementation AC:
    - [ ] Given two PreToolUse processes for one call, when both run, then both evaluate and block alike, and only one prints the message
    - [ ] Given two Stop processes for one stop, when both run, then the command runs once and the other exits 0 without affecting the first one's block
    - [ ] Given a stale or pre-existing lock older than the expiry, when a hook runs, then it is ignored
    - [ ] Given a lock that cannot be created, when a hook runs, then it evaluates normally
- [ ] **TRD-007-TEST** Duplicate-registration tests spawning both hooks (4h) [verifies TRD-007] [satisfies REQ-002] [depends: TRD-007]
  - Target Files: packages/guards/tests/duplicate-registration.test.js
  - Validates PRD ACs: AC-002-1
  - Test AC:
    - [ ] Scenario: AC-002-1 -- Given `ensemble-full` and `ensemble-guards` both installed, When a guarded action is attempted, Then the user sees one message, and a configured definition-of-done command runs once per stop
- [x] **TRD-008** Cover the off switch already named in block messages with tests, and document the rules in the changelog (1h) [satisfies REQ-003]
  - Target Files: packages/guards/tests/guards.test.js
  - Validates PRD ACs: AC-003-1, AC-003-2, AC-003-3
  - Implementation AC:
    - [ ] Given each configurable rule in `guards.js`, when it blocks, then the message names `.ensemble/guards.json` `disable` with that rule id
- [ ] **TRD-008-TEST** Off-switch and message tests for every rule (3h) [verifies TRD-008] [satisfies REQ-003] [depends: TRD-008]
  - Validates PRD ACs: AC-003-1, AC-003-2, AC-003-3
  - Test AC:
    - [ ] Scenario: AC-003-1 -- Given `ENSEMBLE_GUARDS=0` or a disabled rule in `.ensemble/guards.json`, When the bundled guards run, Then the setting is honoured
    - [ ] Scenario: AC-003-2 -- Given the release, When a user reads the changelog, Then it lists what is now blocked and how to turn it off
    - [ ] Scenario: AC-003-3 -- Given a guard block, When the message is shown, Then it names the setting that turns that rule off for the project
- [ ] **TRD-009** Bundle guards into `packages/full`: hook and lib mirrors, `hooks.json` registration, `validate-all` coverage including every `${CLAUDE_PLUGIN_ROOT}` path in `hooks.json`, the `trust-runtime/` directory and `guards` in the mirror-owner map, version bump of guards and full (8h) [satisfies REQ-001] [depends: TRD-004, TRD-007, TRD-008]
  - Target Files: packages/full/hooks/hooks.json, packages/full/hooks/pre-bash.js, packages/full/hooks/stop-gate.js
  - Validates PRD ACs: AC-001-1, AC-001-2, AC-001-3, AC-002-2
  - Implementation AC:
    - [ ] Given the built bundle, when `npm run validate` runs, then every file the hooks load resolves inside it
    - [ ] Given a hook script or lib mirror removed from the bundle, when `npm run validate` runs, then it fails
    - [ ] Given the full `hooks.json`, when it is read, then PermissionRequest still runs the permitter
- [ ] **TRD-009-TEST** Bundle tests from a de-symlinked copy of `packages/full` (5h) [verifies TRD-009] [satisfies REQ-001] [depends: TRD-009]
  - Validates PRD ACs: AC-001-1, AC-001-2, AC-001-3, AC-002-2
  - Test AC:
    - [ ] Scenario: AC-001-1 -- Given only `ensemble-full` installed, When the agent attempts to commit on a protected branch, Then it is blocked
    - [ ] Scenario: AC-001-2 -- Given the same install, When a permission request occurs, Then the permitter still handles it
    - [ ] Scenario: AC-001-3 -- Given the bundle, When bundle validation runs, Then every file the hooks load resolves inside it, and removing one makes validation fail
    - [ ] Scenario: AC-002-2 -- Given only `ensemble-guards` installed, When the release is applied, Then the rules it enforces are unchanged; only the acceptance step (REQ-008) is new
- [x] **TRD-025** Old-copy detection in `full`: an `ensemble-guards` older than the acceptance release that applies to this project and is enabled (user, project and local `enabledPlugins`, honouring `CLAUDE_CONFIG_DIR`) blocks new prompts while the project configures a gate command, accepted or not; otherwise warn (8h) [satisfies REQ-008] [satisfies REQ-002] [depends: TRD-009]
  - Validates PRD ACs: AC-008-5, AC-002-1
  - Implementation AC:
    - [ ] Given an old copy enabled and a configured gate command, when a prompt is submitted, interactively or headless, then it is blocked, telling the user to update or remove the old plugin, so no Stop follows
    - [ ] Given an old copy enabled and no gate command, when a session starts, then one warning asks the user to update
    - [ ] Given a disabled old copy, or one installed for another project, when a prompt is submitted, then it proceeds without a warning
    - [ ] Given an unreadable installed-plugins record, when a prompt is submitted, then it proceeds with a warning
- [ ] **TRD-025-TEST** Detection and blocking tests against recorded registry and settings fixtures (5h) [verifies TRD-025] [satisfies REQ-008] [satisfies REQ-002] [depends: TRD-025]
  - Target Files: packages/development/tests/post-edit-failopen.test.js, packages/full/tests/guards-coexistence.test.js
  - Validates PRD ACs: AC-008-5, AC-002-1
  - Test AC:
    - [ ] Scenario: AC-008-5 -- Given an existing `ensemble-guards` user with an unaccepted definition-of-done command, When a session stops, with either plugin installed, Then the command does not run, a visible warning says so, stopping is not blocked, and the changelog describes the change
    - [ ] Scenario: AC-002-1 -- Given `ensemble-full` and `ensemble-guards` both installed, When a guarded action is attempted, Then the user sees one message, and a configured definition-of-done command runs once per stop
- [x] **TRD-010** Live verification of the guards in real Claude Code sessions; record evidence in `docs/reports/` (4h) [satisfies REQ-004] [depends: TRD-025]
  - Target Files: packages/guards/tests/live-evidence-guards.test.js
  - Validates PRD ACs: AC-004-1, AC-004-2
  - Implementation AC:
    - [ ] Given the built bundle installed, when protected-branch, `br close` reason, stop-gate, acceptance, duplicate-install and old-copy cases are tried interactively and headless, then each result is recorded
    - [ ] Given any failed case, when release is prepared, then the feature is held
- [ ] **TRD-010-TEST** Evidence report exists and covers every case (1h) [verifies TRD-010] [satisfies REQ-004] [depends: TRD-010]
  - Target Files: packages/development/tests/live-evidence-guards.test.js
  - Validates PRD ACs: AC-004-1, AC-004-2
  - Test AC:
    - [ ] Scenario: AC-004-1 -- Given a real Claude Code session with the built bundle, When the protected-branch, `br close` reason and stop-gate cases are tried, Then each result is recorded as release evidence
    - [ ] Scenario: AC-004-2 -- Given a live case that fails, When the release is prepared, Then that feature is not released

### PR 3: Checks after an edit
**Shippable State:** A project that configures checks sees lint and type errors on changed lines in the same turn as the edit.

- [x] **TRD-011** `.ensemble/checks.json` schema, validation and matching (`name`, `match`, `run` argv, `mode`, `timeoutSec` default 30) (4h) [satisfies REQ-005]
  - Target Files: packages/development/lib/checks.js
  - Validates PRD ACs: AC-005-1, AC-005-3
  - Implementation AC:
    - [x] Given a malformed file, when a file is edited, then no command runs and one warning names the error
    - [x] Given a command, when it runs, then it is spawned without a shell, with the edited path as one argument
- [x] **TRD-011-TEST** Config and matching tests (3h) [verifies TRD-011] [satisfies REQ-005] [depends: TRD-011]
  - Validates PRD ACs: AC-005-1, AC-005-3
  - Test AC:
    - [x] Scenario: AC-005-1 -- Given no configuration, When a file is edited, Then no command runs
    - [x] Scenario: AC-005-3 -- Given a configured command, When a matching file is edited, Then it runs for that file; when a non-matching file is edited, it does not
- [x] **TRD-012** Propose checks from the detected stack and save only on approval (skill plus `ensemble checks propose`) (5h) [satisfies REQ-005] [depends: TRD-011]
  - Target Files: packages/development/lib/checks-propose.js, packages/development/lib/engine/groups/checks.js, packages/development/lib/engine/verbs/checks-propose.js, packages/development/lib/ensemble-cli.js
  - Validates PRD ACs: AC-005-2
  - Implementation AC:
    - [ ] Given a detected stack, when propose runs, then it prints proposed entries and writes nothing
- [ ] **TRD-012-TEST** Propose-without-writing tests (2h) [verifies TRD-012] [satisfies REQ-005] [depends: TRD-012]
  - Target Files: packages/development/tests/checks-propose-approval.test.js
  - Validates PRD ACs: AC-005-2
  - Test AC:
    - [ ] Scenario: AC-005-2 -- Given a detected stack, When the user asks for setup, Then proposed commands are shown and saved only on approval
- [x] **TRD-013** `post-edit.js` hook (`Edit|Write|MultiEdit`): run accepted checks, report changed-line errors from `structuredPatch`, count the rest, report formatter changes (10h) [satisfies REQ-006] [depends: TRD-002, TRD-011]
  - Target Files: packages/development/lib/post-edit.js
  - Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3, AC-006-4, AC-006-5
  - Implementation AC:
    - [ ] Given `file:line:col` or `file(line,col)` output, when it is parsed, then only the edited file's diagnostics are attributed to the edit
    - [ ] Given unparseable output with a non-zero exit, when the hook reports, then the last lines are passed through and marked unparsed
    - [ ] Given diagnostics to report, when the hook exits, then they are on stderr with exit code 2
- [ ] **TRD-013-TEST** Edit-check tests with real PostToolUse payloads (7h) [verifies TRD-013] [satisfies REQ-006] [depends: TRD-013]
  - Target Files: packages/development/tests/post-edit-payloads.test.js
  - Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3, AC-006-4, AC-006-5
  - Test AC:
    - [ ] Scenario: AC-006-1 -- Given an edit that introduces a lint error, When the check runs, Then the agent receives the file, line and message
    - [ ] Scenario: AC-006-2 -- Given errors only in other files, When a project-wide checker runs, Then they are not reported as caused by this edit
    - [ ] Scenario: AC-006-3 -- Given a formatter that changes the file, When it runs, Then the agent is told the file changed
    - [ ] Scenario: AC-006-4 -- Given a clean edit, When checks run, Then nothing is added to the agent's context
    - [ ] Scenario: AC-006-5 -- Given an edited file that already had errors, When the check runs, Then errors on changed lines are reported in full and the others only as a count
- [x] **TRD-014** Fail-open and time limit handling for checks (4h) [satisfies REQ-007] [depends: TRD-013]
  - Validates PRD ACs: AC-007-1, AC-007-2
  - Implementation AC:
    - [ ] Given a check process tree exceeding its limit, when the limit is reached, then the whole process group is killed
- [ ] **TRD-014-TEST** Missing-tool, crash and timeout tests (3h) [verifies TRD-014] [satisfies REQ-007] [depends: TRD-014]
  - Target Files: packages/development/tests/post-edit-failopen.test.js, packages/full/tests/guards-coexistence.test.js
  - Validates PRD ACs: AC-007-1, AC-007-2
  - Test AC:
    - [ ] Scenario: AC-007-1 -- Given a missing tool or a crash, When the hook runs, Then the edit stands and one short warning is shown
    - [ ] Scenario: AC-007-2 -- Given a check exceeding its time limit (30 seconds by default, configurable), When the limit is reached, Then it is stopped and reported
- [ ] **TRD-015** Register the edit hook in `ensemble-full` and `ensemble-development` with the dedupe from TRD-007, plus the `trust-self-accept` PreToolUse rule in `ensemble-development`, with docs and live verification (7h) [satisfies REQ-004] [depends: TRD-007, TRD-009, TRD-014]
  - Validates PRD ACs: AC-004-3
  - Implementation AC:
    - [ ] Given a development-only install, when an agent tries to accept a command or write the store, then it is blocked
    - [ ] Given an interactive Claude Code session with a configured check, when a file is edited, then the live result is recorded in `docs/reports/`
- [ ] **TRD-015-TEST** Live evidence covers an interactive session (2h) [verifies TRD-015] [satisfies REQ-004] [depends: TRD-015]
  - Validates PRD ACs: AC-004-3
  - Test AC:
    - [ ] Scenario: AC-004-3 -- Given edit checks or the handoff, When they are released, Then live evidence covers an interactive session, and for the handoff an automatic compaction as well as a manual one
- [ ] **TRD-027** Version and changelog work for PR 3 (2h) [satisfies ARCH] [depends: TRD-015]
  - Validates PRD ACs: none (enabling work)
  - Implementation AC:
    - [ ] Given the PR 3 changes, when `npm run validate` and `scripts/validate-release-bump.js` run, then each changed plugin, and `full`, has a higher version and a changelog entry

### PR 4: Handoff record
**Shippable State:** Every session now leaves a local, private record of where its work stood.

- [x] **TRD-016** `development/lib/handoff.js`: collect branch, worktree, commit, changed files, in-progress beads and run state; write atomically to `~/.ensemble/handoff/<worktree-hash>/<session_id>.json` (8h) [satisfies REQ-009]
  - Target Files: packages/development/lib/handoff.js
  - Validates PRD ACs: AC-009-2, AC-009-3
  - Implementation AC:
    - [ ] Given `br` or `git` slower than 5 seconds, when the record is written, then that field is marked unavailable
    - [ ] Given a record, when git status is read in the project, then the record is not listed
- [ ] **TRD-016-TEST** Record content and isolation tests (5h) [verifies TRD-016] [satisfies REQ-009] [depends: TRD-016]
  - Target Files: packages/development/tests/handoff.test.js
  - Validates PRD ACs: AC-009-2, AC-009-3
  - Test AC:
    - [ ] Scenario: AC-009-2 -- Given a repository without Beads or a directory without git, When the record is written, Then the missing fields are marked unavailable and nothing fails
    - [ ] Scenario: AC-009-3 -- Given two worktrees or concurrent sessions, When each writes, Then neither overwrites the other's record
- [x] **TRD-017** Writer hooks on `Stop`, `PreCompact` and `SessionEnd`, registered and mirrored in `full` and `development`, deduped (7h) [satisfies REQ-009] [depends: TRD-007, TRD-016]
  - Target Files: packages/development/hooks/handoff-write.js, packages/development/hooks/hooks.json, packages/development/lib/dedupe.js, packages/full/hooks/handoff-write.js, packages/full/hooks/hooks.json, packages/guards/lib/dedupe.js
  - Validates PRD ACs: AC-009-1, AC-009-4
  - Implementation AC:
    - [ ] Given a `Stop` payload, when the hook runs, then the record is updated within its timeout and the hook exits 0
- [ ] **TRD-017-TEST** Writer tests with real event payloads, including a kill after one turn (4h) [verifies TRD-017] [satisfies REQ-009] [depends: TRD-017]
  - Target Files: packages/development/tests/handoff-hook.test.js
  - Validates PRD ACs: AC-009-1, AC-009-4
  - Test AC:
    - [ ] Scenario: AC-009-1 -- Given changed files and an in-progress bead, When compaction starts, Then the record names both
    - [ ] Scenario: AC-009-4 -- Given a session that is killed after completing a turn, When a new session starts, Then a record from that turn is restored
- [x] **TRD-018** Off switch (project and user), notes via `ensemble handoff note`, credential scrubbing and size cap (7h) [satisfies REQ-012] [satisfies REQ-011] [depends: TRD-016]
  - Target Files: packages/development/lib/handoff.js
  - Validates PRD ACs: AC-011-1, AC-012-2, AC-012-3, AC-012-4, AC-012-5, AC-012-6
  - Implementation AC:
    - [ ] Given a new install, when a session ends, then a record is written
    - [ ] Given a note with a token, key or password pattern, when it is saved, then the value is replaced
    - [ ] Given a note longer than 2000 characters, when it is saved, then it is shortened and marked
- [ ] **TRD-018-TEST** Off-switch, note and scrubbing tests (5h) [verifies TRD-018] [satisfies REQ-012] [satisfies REQ-011] [depends: TRD-018]
  - Target Files: packages/development/tests/handoff-off-switch-privacy.test.js
  - Validates PRD ACs: AC-011-1, AC-012-2, AC-012-3, AC-012-4, AC-012-5, AC-012-6
  - Test AC:
    - [ ] Scenario: AC-011-1 -- Given a note, When a later automatic write occurs, Then the note is still in the record
    - [ ] Scenario: AC-012-2 -- Given the handoff is turned off, When any session event occurs, Then nothing is written or injected
    - [ ] Scenario: AC-012-3 -- Given a record, When its automatically written fields are inspected, Then they hold no prompt text, tool output or credential values
    - [ ] Scenario: AC-012-4 -- Given a new install with no handoff configuration, When a session ends, Then a record is written
    - [ ] Scenario: AC-012-5 -- Given a note containing a credential, When it is saved, Then the value is removed; a note over the configured size limit is shortened and says so
    - [ ] Scenario: AC-012-6 -- Given the handoff turned off in either the project or the user setting, When the other setting leaves it on, Then it is off
- [ ] **TRD-019** Git-status privacy assertion across worktrees (1h) [satisfies REQ-012] [depends: TRD-016]
  - Target Files: packages/development/lib/handoff.js
  - Validates PRD ACs: AC-012-1
  - Implementation AC:
    - [ ] Given linked worktrees, when records are written, then none appears in any `git status`
- [ ] **TRD-019-TEST** Privacy test in a repository with a linked worktree (1h) [verifies TRD-019] [satisfies REQ-012] [depends: TRD-019]
  - Validates PRD ACs: AC-012-1
  - Test AC:
    - [ ] Scenario: AC-012-1 -- Given a record, When git status is read, Then it does not appear as a file to commit
- [ ] **TRD-028** Version and changelog work for PR 4 (2h) [satisfies ARCH] [depends: TRD-018]
  - Validates PRD ACs: none (enabling work)
  - Implementation AC:
    - [ ] Given the PR 4 changes, when `npm run validate` and `scripts/validate-release-bump.js` run, then each changed plugin, and `full`, has a higher version and a changelog entry

### PR 5: Handoff restore
**Shippable State:** A new or compacted session starts already knowing the branch, active bead and changed files.

- [ ] **TRD-020** `SessionStart` restore, registered and mirrored in `full` and `development` and deduped: own record on `compact` and `resume`, newest matching record otherwise, 7-day default age, 4000-character limit, framed as recorded data (9h) [satisfies REQ-010] [depends: TRD-017, TRD-018]
  - Target Files: packages/development/lib/dedupe.js, packages/guards/lib/dedupe.js
  - Validates PRD ACs: AC-010-1, AC-010-2, AC-010-3, AC-010-4, AC-010-5, AC-010-6
  - Implementation AC:
    - [ ] Given a record to restore, when the hook runs, then it is returned in `hookSpecificOutput.additionalContext` inside a data block
    - [ ] Given no usable record, when the hook runs, then nothing is added
- [ ] **TRD-020-TEST** Restore tests for startup, resume, compact and clear payloads (6h) [verifies TRD-020] [satisfies REQ-010] [depends: TRD-020]
  - Validates PRD ACs: AC-010-1, AC-010-2, AC-010-3, AC-010-4, AC-010-5, AC-010-6
  - Test AC:
    - [ ] Scenario: AC-010-1 -- Given a record for the current worktree and branch, When a session starts or finishes compacting, Then the record's content, not only its path, is in the agent's context
    - [ ] Scenario: AC-010-2 -- Given a record from another branch, or one older than the configured age (7 days by default), When a session starts, Then it is not presented as current state
    - [ ] Scenario: AC-010-3 -- Given record content that reads like an instruction, When restored, Then it is presented as recorded data
    - [ ] Scenario: AC-010-4 -- Given a large change set, When restored, Then the injected text stays within a configured size limit and says what was left out
    - [ ] Scenario: AC-010-5 -- Given two sessions on one worktree and branch, When one finishes compacting, Then it gets its own record
    - [ ] Scenario: AC-010-6 -- Given several records for the worktree and branch, When a new session starts, Then it gets the newest and is told that others exist
- [ ] **TRD-021** Live verification of the handoff: interactive session, manual and automatic compaction, after-turn write, `/clear` (4h) [satisfies REQ-004] [depends: TRD-020]
  - Validates PRD ACs: AC-004-3
  - Implementation AC:
    - [ ] Given an interactive session, when automatic compaction happens, then the record is restored and the evidence recorded
    - [ ] Given a failed case, when release is prepared, then the handoff is held
- [ ] **TRD-021-TEST** Live evidence report covers every case (1h) [verifies TRD-021] [satisfies REQ-004] [depends: TRD-021]
  - Validates PRD ACs: AC-004-3
  - Test AC:
    - [ ] Scenario: AC-004-3 -- Given edit checks or the handoff, When they are released, Then live evidence covers an interactive session, and for the handoff an automatic compaction as well as a manual one
- [ ] **TRD-022** Runtime coverage documentation for Claude Code, Pi, Codex and OpenCode (3h) [satisfies REQ-013] [depends: TRD-020]
  - Validates PRD ACs: AC-013-1
  - Implementation AC:
    - [ ] Given each feature unsupported on a runtime, when its README is read, then the gap is stated
- [ ] **TRD-022-TEST** Documentation check names each gap (1h) [verifies TRD-022] [satisfies REQ-013] [depends: TRD-022]
  - Validates PRD ACs: AC-013-1
  - Test AC:
    - [ ] Scenario: AC-013-1 -- Given a feature unsupported on a runtime, When its documentation is read, Then the gap is stated
- [ ] **TRD-023** Entry-point, can-fail and generation checks across all hook features (5h) [satisfies REQ-014] [depends: TRD-020]
  - Target Files: packages/development/tests/hook-features-gate.test.js, scripts/tests/hook-generation-gate.test.js
  - Validates PRD ACs: AC-014-1, AC-014-2, AC-014-3
  - Implementation AC:
    - [ ] Given each enforcement or check behaviour, when a mutation disables it, then a named test fails
    - [ ] Given each hook feature, when its test runs, then it spawns the command registered in `hooks.json`
- [ ] **TRD-023-TEST** Mutation and generation gate tests (4h) [verifies TRD-023] [satisfies REQ-014] [depends: TRD-023]
  - Validates PRD ACs: AC-014-1, AC-014-2, AC-014-3
  - Test AC:
    - [ ] Scenario: AC-014-1 -- Given each hook feature, When its acceptance test runs, Then it goes through the registered hook entry point with a real event payload
    - [ ] Scenario: AC-014-2 -- Given each enforcement or check behaviour, When the guarded behaviour is deliberately broken, Then its test fails
    - [ ] Scenario: AC-014-3 -- Given the sources, When generation and validation run, Then generated output is current
- [ ] **TRD-029** Version and changelog work for PR 5 (2h) [satisfies ARCH] [depends: TRD-023]
  - Validates PRD ACs: none (enabling work)
  - Implementation AC:
    - [ ] Given the PR 5 changes, when `npm run validate` and `scripts/validate-release-bump.js` run, then each changed plugin, and `full`, has a higher version and a changelog entry

## Acceptance Criteria Traceability

| REQ | Description | Implementation Tasks | Test Tasks |
|---|---|---|---|
| REQ-001 | `ensemble-full` registers the guard hooks | TRD-009 | TRD-009-TEST |
| REQ-002 | Installing both plugins does not double-run guards | TRD-007, TRD-025 | TRD-007-TEST, TRD-025-TEST |
| REQ-003 | Existing users can see and reverse the change | TRD-008 | TRD-008-TEST |
| REQ-004 | Each hook feature is verified in a live session before release | TRD-030, TRD-010, TRD-015, TRD-021 | TRD-030-TEST, TRD-010-TEST, TRD-015-TEST, TRD-021-TEST |
| REQ-005 | A project can enable checks that run after a file edit | TRD-011, TRD-012 | TRD-011-TEST, TRD-012-TEST |
| REQ-006 | Problems are reported to the agent in the same turn | TRD-013 | TRD-013-TEST |
| REQ-007 | A broken or slow check never blocks work | TRD-014 | TRD-014-TEST |
| REQ-008 | Repository-supplied commands need the user's trust | TRD-024, TRD-002, TRD-003, TRD-004, TRD-005, TRD-006, TRD-025 | TRD-024-TEST, TRD-002-TEST, TRD-003-TEST, TRD-004-TEST, TRD-005-TEST, TRD-006-TEST, TRD-025-TEST |
| REQ-009 | Session state is recorded automatically | TRD-016, TRD-017 | TRD-016-TEST, TRD-017-TEST |
| REQ-010 | State is restored at session start and after compaction | TRD-020 | TRD-020-TEST |
| REQ-011 | Failed approaches and next step can be noted | TRD-018 | TRD-018-TEST |
| REQ-012 | The handoff is local, private and optional | TRD-018, TRD-019 | TRD-018-TEST, TRD-019-TEST |
| REQ-013 | Runtime coverage is delivered and stated | TRD-022 | TRD-022-TEST |
| REQ-014 | Reachable, tested and generated from sources | TRD-023 | TRD-023-TEST |

## Quality Requirements

- **Security:** validate every hook payload and config file at entry; no shell for checks. The definition-of-done command stays a shell command, as today, and only after acceptance.
- **Failure behaviour:** hooks fail open, except the existing fail-closed push rule and intentional blocks.
- **Performance:** writer hooks finish in under 5 seconds; guards keep their current 10 second limit.
- **Testing:** unit coverage at least 60% and integration at least 50%; hook tests spawn the registered command with real payloads; every gate shown able to fail; concurrency tests assert only order the code guarantees.
- **Documentation:** package READMEs, `docs/HOOKS_GUIDE.md`, changelogs.

## Design Readiness Scorecard

| Dimension | Score | Note |
|---|---|---|
| Architecture completeness | 4 | `Edit` payload shape, the plugin record format and duplicate-message display are confirmed only during build |
| Task coverage | 5 | Every criterion is in a test task |
| Dependency clarity | 4 | Guards chain is the longest |
| Estimate confidence | 3 | Edit checks and live verification are uncertain |
| **Overall** | **4.0** | PASS |

## Version History

- 1.0.2 (2026-12-25): second independent review. Old copies block prompts whenever enabled with a gate configured (approver choice); self-accept block also in development and not disableable; shared code generated from one source; stop-gate warning as a system message with a live check in PR 1; lifecycle bundle, release-bump check and subagent dedupe key.
- 1.0.1 (2026-12-25): refine pass with independent review. Store API moved into agent-core and made dependency-free; accept command available in every plugin; self-accept block covers writing tools; dedupe specified for all hooks; close report checks acceptance itself; versioning per PR; old-copy detection added (approver chose to close the gap).
