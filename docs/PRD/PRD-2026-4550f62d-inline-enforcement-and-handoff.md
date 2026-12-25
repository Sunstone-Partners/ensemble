---
document_id: PRD-2026-4550f62d
label: prd-inline-enforcement-and-handoff
version: 2.1.1
status: Locked
date: 2026-12-25
scale_depth: STANDARD
total_requirements: 14
readiness_score: 4.4
design_readiness_score: null
---

# PRD-2026-4550f62d: Inline Enforcement and Session Handoff

## PRD Health Summary

- **Risk flags:** REQ-003, REQ-006, REQ-008, REQ-010
- **Dependencies:** 12 cross-requirement dependencies (see Dependency Map)
- **Unresolved clarification markers:** 0
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9)

## Product Summary

**Problem:** Users of `ensemble-full` do not get the guard hooks, because `ensemble-guards` is a separate plugin. A type or lint error introduced by an edit surfaces late. A new or compacted session has no general record of where work stood.

**Solution:** The guards shipped inside `ensemble-full`; opt-in checks right after a file edit; and an automatic session handoff.

**Value:** Enforcement reaches the default install, failures show earlier, and less re-explaining.

**Source:** A comparison with `worldflowai/everything-claude-code` (snapshot of January 2026). The ideas are adopted; its hook code is not reused. Learning from sessions is in PRD-2026-7b1e9c42. Terms are defined in `CONTEXT.md`.

**Related work:** bead `br-nxok` (bundle guards into `packages/full`) is covered in part by REQ-001 to REQ-004. PRD-2026-bd69b524 (Draft) also changes `packages/guards` and records that hooks exist only for Claude Code (its OQ-3).

## User Analysis

| Role | Need | Pain today |
|---|---|---|
| `ensemble-full` user | The protections the project describes | Guards need a second install |
| Developer on long tasks | Survive compaction and restarts | Summaries drop detail |
| Ensemble maintainer | Claude Code and Pi behave predictably | Hook features differ by runtime |

**Success metrics** (targets to confirm):

- A new `ensemble-full` install blocks a commit on a protected branch with no further setup.
- With checks enabled, an introduced lint or type error reaches the agent in the same turn as the edit.
- After compaction or restart, the agent can name the branch, active bead and changed files without searching.

## Goals and Non-Goals

### Goals

- The default install carries the guards.
- Edit-time problems reach the agent immediately.
- Session state is recorded and restored without the user asking.

### Non-Goals

- A scheduler, recovery service or second dispatcher (constitution rule 4: Foreman owns durable activation). The handoff is a record, not resumption of execution.
- Bundling `ensemble-telemetry`.
- A test-first guard (the rest of `br-nxok`).
- Removing prose rules that guards replace: other runtimes still depend on them.
- New hook behaviour for Codex and OpenCode.
- Whole-project build, test or coverage gates after each edit.

## Requirements by Feature Area

### Feature area: Guards in the full bundle

### REQ-001: `ensemble-full` registers the guard hooks (Must)

- AC-001-1: Given only `ensemble-full` installed, when the agent attempts to commit on a protected branch, then it is blocked.
- AC-001-2: Given the same install, when a permission request occurs, then the permitter still handles it.
- AC-001-3: Given the bundle, when bundle validation runs, then every file the hooks load resolves inside it, and removing one makes validation fail.

### REQ-002: Installing both plugins does not double-run guards (Must)

- AC-002-1: Given `ensemble-full` and `ensemble-guards` both installed, when a guarded action is attempted, then the user sees one message, and a configured definition-of-done command runs once per stop.
- AC-002-2: Given only `ensemble-guards` installed, when the release is applied, then the rules it enforces are unchanged; only the acceptance step (REQ-008) is new.

### REQ-003: Existing users can see and reverse the change (Must) [RISK: newly enforced rules can block a workflow that used to pass]

- AC-003-1: Given `ENSEMBLE_GUARDS=0` or a disabled rule in `.ensemble/guards.json`, when the bundled guards run, then the setting is honoured.
- AC-003-2: Given the release, when a user reads the changelog, then it lists what is now blocked and how to turn it off.
- AC-003-3: Given a guard block, when the message is shown, then it names the setting that turns that rule off for the project.

### REQ-004: Each hook feature is verified in a live session before release (Must)

- AC-004-1: Given a real Claude Code session with the built bundle, when the protected-branch, `br close` reason and stop-gate cases are tried, then each result is recorded as release evidence.
- AC-004-2: Given a live case that fails, when the release is prepared, then that feature is not released.
- AC-004-3: Given edit checks or the handoff, when they are released, then live evidence covers an interactive session, and for the handoff an automatic compaction as well as a manual one.

### Feature area: Checks after an edit

### REQ-005: A project can enable checks that run after a file edit (Must)

Format, lint and type-check commands are set in an editable project configuration file. Ensemble can propose them from the detected stack. Off until configured.

- AC-005-1: Given no configuration, when a file is edited, then no command runs.
- AC-005-2: Given a detected stack, when the user asks for setup, then proposed commands are shown and saved only on approval.
- AC-005-3: Given a configured command, when a matching file is edited, then it runs for that file; when a non-matching file is edited, it does not.

### REQ-006: Problems are reported to the agent in the same turn (Must) [RISK: many type checkers cannot check one file alone]

- AC-006-1: Given an edit that introduces a lint error, when the check runs, then the agent receives the file, line and message.
- AC-006-2: Given errors only in other files, when a project-wide checker runs, then they are not reported as caused by this edit.
- AC-006-3: Given a formatter that changes the file, when it runs, then the agent is told the file changed.
- AC-006-4: Given a clean edit, when checks run, then nothing is added to the agent's context.
- AC-006-5: Given an edited file that already had errors, when the check runs, then errors on changed lines are reported in full and the others only as a count.

### REQ-007: A broken or slow check never blocks work (Must)

- AC-007-1: Given a missing tool or a crash, when the hook runs, then the edit stands and one short warning is shown.
- AC-007-2: Given a check exceeding its time limit (30 seconds by default, configurable), when the limit is reached, then it is stopped and reported.

### REQ-008: Repository-supplied commands need the user's trust (Must) [RISK: security-sensitive; requires explicit approval under constitution section 4]

A command defined in a repository file runs only after the user on this machine has accepted it. Ensemble keeps its own acceptance record, outside the repository; the runtime's folder-trust prompt is not enough. The record extends the trust store that lifecycle hooks already use (`~/.ensemble/trusted-hooks.json`, bound to a digest of the trusted files). This covers edit checks and the existing definition-of-done command in `.ensemble/guards.json`, which bundling would expose to every `ensemble-full` user.

- AC-008-1: Given a freshly cloned repository with configured commands, when a session edits a file or stops, then no configured command runs until the user accepts it.
- AC-008-2: Given an accepted command that later changes, when it would run, then acceptance is required again.
- AC-008-3: Given a folder already trusted in Claude Code but with no Ensemble acceptance, when a configured command would run, then it does not run and the user is told how to accept it.
- AC-008-4: Given accepted commands, when the user lists them, then they can revoke any of them.
- AC-008-5: Given an existing `ensemble-guards` user with an unaccepted definition-of-done command, when a session stops, with either plugin installed, then the command does not run, a visible warning says so, stopping is not blocked, and the changelog describes the change.
- AC-008-6: Given an accepted command whose definition lives in a repository file (a `package.json` script, a Makefile target or similar), when that definition changes, then acceptance is required again.
- AC-008-7: Given a command being accepted, when the user is asked, then they are told that files the command goes on to call or read are not covered.
- AC-008-8: Given an operator setting up a machine, when they accept an exact command without an interactive terminal, then the acceptance is recorded outside the repository, and nothing inside the repository can grant it.
- AC-008-9: Given an unattended run with an unaccepted configured command, when it finishes, then its result reports that check as not verified.

### Feature area: Session handoff

### REQ-009: Session state is recorded automatically (Must)

A handoff record is written after each agent turn, before compaction and when a session ends, using only deterministic sources through the Ensemble CLI: branch, worktree, commit, changed files, active bead and workflow run state.

- AC-009-1: Given changed files and an in-progress bead, when compaction starts, then the record names both.
- AC-009-2: Given a repository without Beads or a directory without git, when the record is written, then the missing fields are marked unavailable and nothing fails.
- AC-009-3: Given two worktrees or concurrent sessions, when each writes, then neither overwrites the other's record.
- AC-009-4: Given a session that is killed after completing a turn, when a new session starts, then a record from that turn is restored.

### REQ-010: State is restored at session start and after compaction (Must) [RISK: depends on what each runtime lets a hook add to the agent's context]

- AC-010-1: Given a record for the current worktree and branch, when a session starts or finishes compacting, then the record's content, not only its path, is in the agent's context.
- AC-010-2: Given a record from another branch, or one older than the configured age (7 days by default), when a session starts, then it is not presented as current state.
- AC-010-3: Given record content that reads like an instruction, when restored, then it is presented as recorded data.
- AC-010-4: Given a large change set, when restored, then the injected text stays within a configured size limit and says what was left out.
- AC-010-5: Given two sessions on one worktree and branch, when one finishes compacting, then it gets its own record.
- AC-010-6: Given several records for the worktree and branch, when a new session starts, then it gets the newest and is told that others exist.

### REQ-011: Failed approaches and next step can be noted (Should)

The agent or user can add short notes on what did not work and what comes next; deterministic writes do not erase them.

- AC-011-1: Given a note, when a later automatic write occurs, then the note is still in the record.

### REQ-012: The handoff is local, private and optional (Must)

The handoff is on by default. It can be turned off for a project or for a user.

- AC-012-1: Given a record, when git status is read, then it does not appear as a file to commit.
- AC-012-2: Given the handoff is turned off, when any session event occurs, then nothing is written or injected.
- AC-012-3: Given a record, when its automatically written fields are inspected, then they hold no prompt text, tool output or credential values.
- AC-012-4: Given a new install with no handoff configuration, when a session ends, then a record is written.
- AC-012-5: Given a note containing a credential, when it is saved, then the value is removed; a note over the configured size limit is shortened and says so.
- AC-012-6: Given the handoff turned off in either the project or the user setting, when the other setting leaves it on, then it is off.

### Feature area: Cross-cutting

### REQ-013: Runtime coverage is delivered and stated (Should)

Claude Code is required for all three areas. Pi receives handoff and edit checks where its extension events allow. The documentation states what each runtime does.

- AC-013-1: Given a feature unsupported on a runtime, when its documentation is read, then the gap is stated.

Pi support for handoff and edit checks is not required for the first release.

### REQ-014: Reachable, tested and generated from sources (Must)

- AC-014-1: Given each hook feature, when its acceptance test runs, then it goes through the registered hook entry point with a real event payload.
- AC-014-2: Given each enforcement or check behaviour, when the guarded behaviour is deliberately broken, then its test fails.
- AC-014-3: Given the sources, when generation and validation run, then generated output is current.

## Approvals and Decision Ownership

The repository maintainers approve this PRD, judged on: default installs gain no unwanted command execution, and hook failures never block work (other than an intentional guard block). REQ-008 and new hooks are security-sensitive and need explicit approval before implementation.

## Entry and Exit Criteria

**Entry:** The TRD confirms, against current runtime documentation or a live probe, which events can add context before and after compaction, at session start and after an edit.

Probe results (Claude Code 2.1.352, headless `claude -p`, 2026-12-25):

- `SessionStart` output in `additionalContext` reached the agent on `startup`, `resume` and, after a manual `/compact`, `compact`. The session id stayed the same throughout.
- `PostToolUse` reached the agent through `additionalContext` and through stderr with exit 2. Stderr with exit 0 did not.
- `PreCompact` fired with `trigger: manual`; its plain stdout showed up in the compaction summary and command output, so it is not the way to restore state. `PostCompact` fired with the summary.
- `SessionEnd` fired.
- Project hooks ran in a never-before-used folder without a trust prompt.
- Not probed: automatic compaction, interactive sessions, `/clear`, the after-turn (`Stop`) event for writing the record, and Pi.

**Exit:** All Must requirements hold on the dev branch; `npm test`, `npm run validate` and generation validation pass; live-session evidence exists under REQ-004 for every feature released; unsupported runtime behaviour is documented.

## Dependency Map

- REQ-002 depends on REQ-001
- REQ-003 depends on REQ-001
- REQ-004 depends on REQ-001, REQ-005, REQ-009
- REQ-006 depends on REQ-005
- REQ-007 constrains REQ-005
- REQ-008 constrains REQ-001, REQ-005
- REQ-010 depends on REQ-009
- REQ-011 depends on REQ-009
- REQ-012 constrains REQ-009

Delivery order: guards (REQ-001 to 004, with REQ-008), edit checks (REQ-005 to 007), handoff (REQ-009 to 012). REQ-013 and REQ-014 apply to all.

## Readiness Scorecard

| Dimension | Score | Note |
|---|---|---|
| Completeness | 4.5 | Crash, defaults and live evidence covered |
| Testability | 4.5 | Every Must has at least two criteria; success metrics have no baselines |
| Clarity | 4.5 | No open questions |
| Feasibility | 4 | Core Claude Code hook behaviour probed; automatic compaction and Pi are not |
| **Overall** | **4.4** | PASS |

## Version History

- 2.1.1 (2026-12-25): locked by the approver, including the security-sensitive hooks and REQ-008. Refine pass. Notes scrubbed and capped; record also written after each turn; live verification for all hook features; defaults for record age and check time limit; off switch scope; single outcome with both plugins.
- 2.1.0 (2026-12-25): stress test: acceptance covers script definitions; guard messages name the off switch; operator pre-acceptance and "not verified" for unattended runs.
- 2.0.0 (2026-12-25): split; learning requirements moved to PRD-2026-7b1e9c42 and the rest renumbered. Added decisions on restore choice, edit-check reporting and stop-gate acceptance.
- 1.1.0 (2026-12-25): approver decisions on command trust, handoff default, rule scope and Pi.
- 1.0.0 (2026-12-25): initial draft.
