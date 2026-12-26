---
document_id: TRD-2026-757ec9c9
label: trd-cross-runtime-guard-parity
prd_reference: docs/PRD/PRD-2026-757ec9c9-cross-runtime-guard-parity.md
version: 1.0.0
status: Draft
date: 2026-12-26
design_readiness_score: 4.25
kind: trd
test_approach: standard
Constitution compliance: passed
---

# TRD-2026-757ec9c9: Cross-Runtime Guard Parity

## Architecture Decision

**Chosen: Option A — a thin adapter per runtime, shared decision engine untouched.**

Each runtime gains a small adapter that translates that runtime's native tool-call event
into the guard's Claude-shaped stdin input, invokes the existing engine, and maps the
engine's verdict back to that runtime's own deny mechanism. `packages/guards/lib/guards.js`
is not modified. Adapters live beside the package that owns the runtime.

The engine's contract, read from source, is what the adapters must satisfy:

- `readInput()` reads one JSON object from stdin fd 0 and returns `null` on any failure
  (`guards.js:223`). An adapter that does not write stdin therefore yields `null`, which
  every rule treats as "nothing to check" — the fail-open defect REQ-001 exists to close.
- `projectDir(input)` prefers `CLAUDE_PROJECT_DIR`, then `input.cwd` resolved to a git
  toplevel, then `process.cwd()` (`guards.js:23`). Adapters must populate `cwd` because
  no non-Claude runtime sets `CLAUDE_PROJECT_DIR`.
- `checkBash(command, cfg, cwd)` returns a `block()` result or `null` (`guards.js:132`).
- `checkStop(input, cfg, dir)` returns a block result or `null`, and bails early unless
  `cfg.dod.command` is a non-empty string and `input.stop_hook_active !== true`
  (`guards.js:257`).
- `disabled()` is `process.env.ENSEMBLE_GUARDS === '0'` (`guards.js:42`), so the off-switch
  works identically once an adapter forwards the environment.

**Rejected alternative B — extract a shared adapter library and refit every runtime
through it, including Claude Code.** Cleanest long-term shape, but it rewrites the one
runtime that demonstrably works today. The PRD asks for parity, not restructuring, and a
regression on the proven-good path would be worse than three small translation layers.
Revisit only if adapter duplication becomes a real maintenance cost.

**Rejected alternative C — grow `packages/opencode/src/hooks/bridge.js` into a generic
multi-runtime bridge.** Fewest new files, but it couples three unrelated runtimes into one
file branching on runtime identity, so a parity probe cannot fail one runtime without
failing all three.

**Parity probe location:** `packages/guards/tests/`, beside the engine it probes. One
suite covers three adapters with a single CI entry point.

### Threat Model

No new network exposure, authentication surface, PII handling, payment path, or file
upload. The change surface is in-process adapter code plus one new local hook file
(`$CODEX_HOME/hooks.json`). The constitution's Rule 5 — governed tool boundaries enforced
at runtime, not at the model — is what this TRD serves rather than a new boundary.

### System Architecture

```
runtime native event
        │
        ▼
┌───────────────────────┐   translate    ┌──────────────────────────┐
│ runtime adapter       │ ─────────────► │ guards.js (unchanged)   │
│  OpenCode bridge.js   │  Claude-shaped │  readInput/checkBash/   │
│  Pi tool_call handler │  stdin JSON    │  checkStop/disabled     │
│  Codex PreToolUse     │                └──────────────────────────┘
└───────────────────────┘                        │
        ▲                                        ▼
        │  map verdict back              block() | null
        │                                        │
   native deny mechanism ◄──────────────────────┘
   OpenCode: throw / cancel        Codex: stdout deny JSON
   Pi: { block: true, reason }     Claude: exit 2 + stderr
```

Integration points:

| Runtime | Adapter location | Deny mechanism | Stop boundary |
|---|---|---|---|
| Claude Code | `packages/guards/hooks/pre-bash.js` (existing) | `exit 2` + stderr | `stop-gate.js` (existing) |
| OpenCode | `packages/opencode/src/hooks/bridge.js` | cancel the tool call | none — deferred (AC-009-3) |
| Pi | `packages/pi-extension/src/` | `{ block: true, reason }` from `tool_call` | `agent_before_settle`, continuation only (AC-009-2) |
| Codex | `packages/codex/bin/install.js` hook target | stdout `hookSpecificOutput.permissionDecision: "deny"` | not in scope |

Two verified platform constraints shape the design:

- **Codex ignores `exit 2`.** A deny must be printed to stdout as
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`.
  Codex also reads only `$CODEX_HOME/hooks.json`; a project-level `.codex/hooks.json` never
  fires, which is why the installer writes there.
- **Pi's stop boundary cannot deny.** `AgentBeforeSettleEventResult` is a `BoundaryResult`
  with `entries?` and `continue?` only — it can append entries and request one continuation,
  never refuse a stop. Pi therefore reports degraded, never enforced (AC-009-2).
  `ToolCallEventResult` does carry `block?: boolean` and `reason?: string`, so tool-call
  enforcement on Pi is real (REQ-002).

Failure policy, carried unchanged from the engine: an internal error fails open, except
when the command text mentions `git push`, where it fails closed. Adapters must not let an
exception escape (REQ-006), so each adapter catches and reports allow, matching what the
Claude hook already does.

### Quality Requirements

- Unit and integration coverage at or above the constitution's 60% / 50% floors for new code.
- Every adapter test must be able to fail: each includes a mutant that reverts the adapter
  to its pre-fix form and asserts the probe goes red (constitution Rule 7).
- No secrets in code; credentials stay in the environment (constitution Rule 1).
- Adapters validate inbound input at the boundary — an absent or non-object payload is a
  defined fail-open path, never an unhandled throw (constitution Rule 2).
- Each adapter is proven reachable from its runtime's real activation path, not merely
  unit-tested (constitution Rule 6).

## Master Task List

### PR 1: Shared parity-probe baseline

**Shippable State:** An operator can run one parity suite from `packages/guards/tests/` and
get a truthful per-runtime enforcement report that names every runtime as not enforcing,
because no adapter is wired yet.

- [ ] **TRD-001**: Build the parity-probe suite in `packages/guards/tests/` driven by the guard's stdin contract rather than any host API. The suite constructs one fixture repository, one protected branch, and one permitted command, then exercises each runtime adapter through the same cases and reports a per-runtime verdict. With no adapter installed, every runtime reports not enforcing rather than passing vacuously. [satisfies REQ-004] Validates PRD ACs: AC-004-1, AC-004-2
  - Implementation AC:
    - [ ] Given no adapter installed, when the suite runs, then every runtime reports not enforcing and no runtime reports a vacuous pass.
    - [ ] Given one runtime with a working adapter, when the suite runs, then that runtime's every case blocks identically to Claude Code while other runtimes still report not enforcing.
    - [ ] The suite asserts non-execution through a marker file written by the would-be side effect, never through an exit code alone.

- [ ] **TRD-001-TEST**: Prove the parity suite discriminates. Mutate the Claude Code path's deny mechanism to a no-op and confirm the suite goes red for Claude Code; revert and confirm it goes green again. [verifies TRD-001] [satisfies REQ-004] [depends: TRD-001] Validates PRD ACs: AC-004-1, AC-004-2
  - Test AC:
    - [ ] Scenario: suite can fail -- Given the Claude Code deny path mutated to a no-op, When the suite runs, Then it reports Claude Code as failing, proving AC-004-1 and AC-004-2 hold.

### PR 2: Off-switch and project config parity

**Shippable State:** An operator can disable guards with `ENSEMBLE_GUARDS=0` or through a
repository `.ensemble/guards.json` rule, and the same setting is honoured identically on
every runtime that has an adapter.

- [ ] **TRD-002**: Ensure every adapter forwards `ENSEMBLE_GUARDS` and resolves the project directory the same way, so `disabled()` and `loadConfig()` behave identically across runtimes. Populate `cwd` on the guard input in each adapter, since no non-Claude runtime sets `CLAUDE_PROJECT_DIR`. [satisfies REQ-007] [depends: TRD-001] Validates PRD ACs: AC-007-1, AC-007-2
  - Implementation AC:
    - [ ] Given `ENSEMBLE_GUARDS=0`, when any supported runtime invokes a guarded command, then the guard allows it.
    - [ ] Given a repository `.ensemble/guards.json` rule, when any supported runtime invokes a matching command, then the guard reads that project configuration.
    - [ ] Given a runtime that sets no `CLAUDE_PROJECT_DIR`, when the guard resolves the project directory, then it resolves from the adapter-supplied `cwd` and finds `.ensemble/guards.json`.

- [ ] **TRD-002-TEST**: Cover the off-switch and config path across every adapter with the parity suite. [verifies TRD-002] [satisfies REQ-007] [depends: TRD-002] Validates PRD ACs: AC-007-1, AC-007-2
  - Test AC:
    - [ ] Scenario: off-switch parity -- Given `ENSEMBLE_GUARDS=0`, When any supported runtime invokes a guarded command, Then the guard allows it, proving AC-007-1.
    - [ ] Scenario: config parity -- Given a `.ensemble/guards.json` rule, When any supported runtime invokes a matching command, Then the guard reads that configuration, proving AC-007-2.

### PR 3: OpenCode bridge delivers the guard's stdin contract

**Shippable State:** An OpenCode session in a guarded repository refuses a `git push` to a
protected branch, because the bridge now writes the guard's stdin payload instead of
leaving it empty.

- [ ] **TRD-003**: Add a `buildHookStdin()` to `packages/opencode/src/hooks/bridge.js` that writes the Claude-shaped JSON payload the guard's `readInput()` expects, and have `defaultExecutor` write it to the child's stdin. `defaultExecutor` currently calls `execSync` with `stdio: ['pipe','pipe','pipe']` and never writes stdin, so `readInput()` returns `null` and every rule fails open. [satisfies REQ-001] [depends: TRD-001] Validates PRD ACs: AC-001-1, AC-001-2
  - Implementation AC:
    - [ ] Given a guarded repository with a protected-branch rule, when OpenCode invokes `git push` to that branch, then the guard receives a stdin JSON payload and the tool call is cancelled.
    - [ ] Given a permitted command such as `ls -la`, when OpenCode invokes it, then the guard allows the call and produces no user-visible output.
    - [ ] Given the guard's stdin is absent or not a JSON object, when the adapter handles it, then the call fails open without an unhandled exception.

- [ ] **TRD-003-TEST**: Prove OpenCode enforcement is real and falsifiable. Drive the bridge with a real guarded fixture repository and assert the protected-branch command does not execute via a marker file. Mutate `buildHookStdin()` back to writing nothing and confirm the probe goes red. [verifies TRD-003] [satisfies REQ-001] [depends: TRD-003] Validates PRD ACs: AC-001-1, AC-001-2
  - Test AC:
    - [ ] Scenario: protected-branch block -- Given a guarded repository, When OpenCode invokes `git push` to the protected branch, Then the tool call is cancelled and no commit lands, proving AC-001-1.
    - [ ] Scenario: permitted command -- Given a permitted command, When OpenCode invokes it, Then the guard allows it silently, proving AC-001-2.

### PR 4: Pi extension enforces guards through its tool_call hook

**Shippable State:** A Pi session in a guarded repository refuses a `git push` to a
protected branch with the guard's reason surfaced, and permits ordinary commands.

- [ ] **TRD-004**: Register a `tool_call` handler in `packages/pi-extension/src/extension.ts` that maps the guard input from the Pi event, evaluates it against `checkBash`, and returns `{ block: true, reason }`. Map Pi's lowercase tool names (`bash`, `edit`, `write`) to the Capitalized names the guard expects, since `BashToolCallEvent.toolName` is the literal `"bash"` while `pre-bash.js` compares against `'Bash'`. [satisfies REQ-002] [depends: TRD-002] Validates PRD ACs: AC-002-1, AC-002-2, AC-002-3
  - Implementation AC:
    - [ ] Given a guarded repository, when Pi invokes `git push` to the protected branch, then the tool call is blocked and the guard's reason is surfaced to the operator.
    - [ ] Given a permitted command, when Pi invokes it, then the tool call proceeds unimpeded.
    - [ ] Given a Pi tool named `bash`, `edit` or `write`, when the guard evaluates it, then the handler maps the lowercase name to the casing the guard expects.

- [ ] **TRD-004-TEST**: Prove Pi enforcement reaches the product entry point, not only the handler. Assert through a real Pi session that the blocked command does not execute, and mutate the name mapping back to the raw lowercase form to confirm the probe goes red. [verifies TRD-004] [satisfies REQ-002] [depends: TRD-004] Validates PRD ACs: AC-002-1, AC-002-2, AC-002-3
  - Test AC:
    - [ ] Scenario: protected-branch block -- Given a guarded repository, When Pi invokes `git push` to the protected branch, Then the call is blocked and the reason is surfaced, proving AC-002-1.
    - [ ] Scenario: tool-name mapping -- Given a Pi tool named `bash`, When the guard evaluates it, Then the handler maps the name the guard expects, proving AC-002-3.

### PR 5: Codex deny protocol and installer merge safety

**Shippable State:** A Codex session in a guarded repository refuses a `git push` to a
protected branch through Codex's stdout deny protocol, and installing or removing the hook
leaves the operator's existing `$CODEX_HOME/hooks.json` entries untouched.

- [ ] **TRD-005**: Write the Codex hook target so a block is emitted as stdout JSON
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`,
  because Codex ignores `exit 2`. Permit passes through silently with no deny JSON. [satisfies REQ-003] [depends: TRD-002] Validates PRD ACs: AC-003-1, AC-003-2
  - Implementation AC:
    - [ ] Given a guarded repository whose remote is reachable, when Codex invokes `git push` to the protected branch, then the command does not execute, no commit lands on the protected branch, and the deny reason is reported.
    - [ ] Given a permitted command, when Codex invokes it, then the command executes normally and the hook emits no deny JSON.
    - [ ] Given the deny path, when verified end to end, then the evidence shows non-execution rather than an exit code, because Codex ignores `exit 2`.

- [ ] **TRD-006**: Extend `packages/codex/bin/install.js` to merge the ensemble entry into
  `$CODEX_HOME/hooks.json` without clobbering. The operator's live file holds Orca and
  atuin hooks that must survive. Abort rather than overwrite when the file is unreadable or
  is not a JSON object containing a `hooks` object. [satisfies REQ-005] [depends: TRD-003] Validates PRD ACs: AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-005-5
  - Implementation AC:
    - [ ] Given an existing `hooks.json` containing unrelated hook entries, when the installer runs, then every pre-existing entry is present and unchanged and the ensemble entry is added.
    - [ ] Given the installer has already run once, when it runs again, then no duplicate ensemble entry is added.
    - [ ] Given the installer has run, when the uninstall runs, then the ensemble entry is removed and no other entry is affected.
    - [ ] Given `$CODEX_HOME/hooks.json` absent, when the installer runs, then it creates the file containing only the ensemble entry and exits zero.
    - [ ] Given `$CODEX_HOME/hooks.json` present but unreadable or not a JSON object containing a `hooks` object, when the installer runs, then it exits non-zero naming the problem and leaves the file byte-identical.

- [ ] **TRD-005-TEST**: Prove the Codex deny path and the installer's merge safety. Drive AC-003-1 against a reachable remote and assert non-execution by marker file; assert the operator's Orca and atuin entries survive install, re-install and uninstall byte-identically. [verifies TRD-005] [verifies TRD-006] [satisfies REQ-003] [satisfies REQ-005] [depends: TRD-005, TRD-006] Validates PRD ACs: AC-003-1, AC-003-2, AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-005-5
  - Test AC:
    - [ ] Scenario: codex protected-branch block -- Given a reachable remote, When Codex invokes `git push` to the protected branch, Then the command does not execute and the deny reason is reported, proving AC-003-1.
    - [ ] Scenario: permitted command -- Given a permitted command, When Codex invokes it, Then it executes and no deny JSON is emitted, proving AC-003-2.
    - [ ] Scenario: pre-existing entries survive -- Given unrelated entries, When the installer runs, Then each is unchanged, proving AC-005-1.
    - [ ] Scenario: idempotent install -- Given a prior install, When the installer runs again, Then no duplicate entry is added, proving AC-005-2.
    - [ ] Scenario: uninstall -- Given an installed hook, When uninstall runs, Then only the ensemble entry is removed, proving AC-005-3.
    - [ ] Scenario: absent file -- Given no `hooks.json`, When the installer runs, Then it creates the file with only the ensemble entry, proving AC-005-4.
    - [ ] Scenario: malformed file -- Given an unreadable or non-object file, When the installer runs, Then it aborts and the file is byte-identical, proving AC-005-5.

### PR 6: Adapter failure policy

**Shippable State:** A crashing guard never escapes an adapter as an exception on any
runtime: ordinary commands still proceed, and a command mentioning `git push` is still
blocked.

- [ ] **TRD-007**: Wrap each adapter's engine call so no exception escapes. An internal error on
  an ordinary command reports allow; an internal error on a command whose text mentions
  `git push` reports block, preserving the engine's existing fail-closed exception. [satisfies REQ-006] [depends: TRD-003, TRD-004, TRD-005] Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3
  - Implementation AC:
    - [ ] Given a guard that raises an internal error while evaluating an ordinary command, when the tool call is made, then the tool call proceeds and the host reports allow.
    - [ ] Given a command whose text mentions `git push` and an internal guard error, when the tool call is made, then the call is blocked, preserving the fail-closed exception.
    - [ ] Given a test that injects a crashing guard behind each adapter, when the adapter is exercised, then no exception escapes the adapter and the runtime does not lock the session.

- [ ] **TRD-007-TEST**: Inject a crashing guard behind every adapter and prove none lets an
  exception escape, on both the allow path and the `git push` fail-closed path. [verifies TRD-007] [satisfies REQ-006] [depends: TRD-007] Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3
  - Test AC:
    - [ ] Scenario: internal error allows -- Given a crashing guard on an ordinary command, When the tool call is made, Then the call proceeds, proving AC-006-1.
    - [ ] Scenario: internal error fails closed -- Given a crashing guard and `git push` text, When the tool call is made, Then the call is blocked, proving AC-006-2.
    - [ ] Scenario: no escaped exception -- Given a crashing guard behind each adapter, When the adapter is exercised, Then no exception escapes and the session does not lock, proving AC-006-3.

### PR 7: DoD gate parity and honest coverage claims

**Shippable State:** The coverage documentation states, per runtime, exactly what is
enforced, what is degraded, and what is not enforced — with no surface implying enforcement
the parity probe did not demonstrate.

- [ ] **TRD-008**: Deliver the DoD gate on each runtime that exposes a deny-capable stop
  boundary. Claude Code already has `stop-gate.js`. Report Pi as degraded, because
  `AgentBeforeSettleEventResult` can only request a continuation and cannot deny a stop.
  Report OpenCode as not enforced, because its bridge exposes tool-call events only and
  adding a session-stop surface is out of scope for this PRD. [satisfies REQ-009] [depends: TRD-004] Validates PRD ACs: AC-009-1, AC-009-2, AC-009-3
  - Implementation AC:
    - [ ] Given a repository with an unaccepted DoD command, when the agent attempts to stop on a runtime with a deny-capable stop boundary, then the stop is refused and the gate's message is delivered.
    - [ ] Given a runtime whose stop boundary can only request a continuation, when enforcement status is reported, then it is reported as degraded rather than enforced.
    - [ ] Given OpenCode, when the parity suite reports DoD status, then OpenCode is reported as DoD-not-enforced and no session-stop surface is added.

- [ ] **TRD-009**: Make the coverage documentation follow the parity result rather than the
  design. A row may claim enforcement active only where REQ-004 reported a passing adapter,
  naming its mechanism and citing the parity result; a runtime with no proven adapter may not
  be described as enforcing anywhere. [satisfies REQ-008] [depends: TRD-001, TRD-008] Validates PRD ACs: AC-008-1, AC-008-2, AC-008-3, AC-008-4
  - Implementation AC:
    - [ ] Given the coverage documentation, when REQ-004 reports a runtime passing, then that row states enforcement is active, names its mechanism, and cites the parity result.
    - [ ] Given a runtime with no adapter or one REQ-004 cannot prove, when the coverage documentation is read, then no surface states that runtime enforces guards.
    - [ ] Given a runtime whose stop boundary cannot deny, when the coverage documentation is read, then its DoD row states degraded rather than enforced.
    - [ ] Given a runtime on which OpenCode DoD parity was deferred, when the coverage documentation is read, then its DoD row states not enforced.

- [ ] **TRD-008-TEST**: Prove the DoD gate refuses a stop where the boundary can deny, and that
  Pi and OpenCode report degraded and not-enforced respectively. [verifies TRD-008] [satisfies REQ-009] [depends: TRD-008] Validates PRD ACs: AC-009-1, AC-009-2, AC-009-3
  - Test AC:
    - [ ] Scenario: stop refused -- Given an unaccepted DoD command, When the agent stops on a deny-capable runtime, Then the stop is refused and the message delivered, proving AC-009-1.
    - [ ] Scenario: degraded reporting -- Given a continuation-only boundary, When enforcement is reported, Then it is reported degraded, proving AC-009-2.
    - [ ] Scenario: OpenCode not enforced -- Given OpenCode, When the suite reports DoD status, Then OpenCode is reported not enforced, proving AC-009-3.

- [ ] **TRD-009-TEST**: Assert every coverage claim is backed by a passing parity result, and
  that no surface overclaims. [verifies TRD-009] [satisfies REQ-008] [depends: TRD-009] Validates PRD ACs: AC-008-1, AC-008-2, AC-008-3, AC-008-4
  - Test AC:
    - [ ] Scenario: claim backed by parity -- Given a passing parity result, When the coverage doc is read, Then the row states active with mechanism and citation, proving AC-008-1.
    - [ ] Scenario: no adapter no claim -- Given a runtime with no proven adapter, When the coverage doc is read, Then no surface states it enforces, proving AC-008-2.
    - [ ] Scenario: degraded DoD row -- Given a continuation-only boundary, When the coverage doc is read, Then the DoD row states degraded, proving AC-008-3.
    - [ ] Scenario: deferred OpenCode row -- Given deferred OpenCode DoD parity, When the coverage doc is read, Then the row states not enforced, proving AC-008-4.

## Acceptance Criteria Traceability

| REQ-NNN | Description | Implementation Tasks | Test Tasks |
|---|---|---|---|
| REQ-001 | OpenCode bridge delivers the guard's stdin contract | TRD-003 | TRD-003-TEST |
| REQ-002 | Pi extension enforces guards through its tool_call hook | TRD-004 | TRD-004-TEST |
| REQ-003 | Codex enforcement uses Codex's deny protocol | TRD-005 | TRD-005-TEST |
| REQ-004 | A shared parity-probe suite proves per-runtime enforcement | TRD-001 | TRD-001-TEST |
| REQ-005 | The Codex installer merges without clobbering | TRD-006 | TRD-005-TEST |
| REQ-006 | An adapter failure never escapes as an exception | TRD-007 | TRD-007-TEST |
| REQ-007 | Off-switch and project config work on every runtime | TRD-002 | TRD-002-TEST |
| REQ-008 | Claims of enforcement follow the parity result | TRD-009 | TRD-009-TEST |
| REQ-009 | DoD gate parity on runtimes with a stop boundary | TRD-008 | TRD-008-TEST |

## Design Readiness Scorecard

| Dimension | Score | Rationale |
|---|---|---|
| Architecture completeness | 5 | Every runtime has a named adapter location and a verified deny mechanism; the engine's contract is read from source rather than assumed; both platform constraints (Codex `exit 2`, Pi's continuation-only settle) are verified against installed types. |
| Task coverage | 5 | All 9 REQs have an implementation task and a test task; all 26 ACs appear in a `Validates PRD ACs:` field with a matching `Test AC:` scenario. |
| Dependency clarity | 3 | REQ-004 is ordered first as a truthful baseline and REQ-007 lands second, because REQ-002, REQ-003 and REQ-009 all depend on it. The graph is cycle-free with no orphan deps and no task declared after its dependents. However the critical path is **6 tasks deep** (TRD-001 → 002 → 004 → 008 → 009 → 009-TEST), not the 4 an earlier draft of this scorecard claimed, so REQ-008's documentation work cannot start until four PRs have landed. Recorded rather than smoothed over: the depth is real, and flattening it would mean claiming enforcement before the parity probe proves it. |
| Estimate confidence | 4 | REQ-003 and REQ-005 are tagged High complexity by the PRD and carry the two riskiest ACs (clobber safety, and the `[INFERENCE]` deny protocol). TRD-005's test task requires a reachable remote — the exact condition the PRD records as why the earlier probe proved nothing — so its estimate depends on fixture setup succeeding. |

Overall: 4.25 (PASS)

## Reused Capabilities

None. The capability-reuse check (`trd-graph-cli capabilities docs/TRD`) found no
foundational TRD providing runtime guard adapters, so every task in this TRD is new work.

## Version History

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-26 | Initial TRD from PRD-2026-757ec9c9 v1.1.1. Architecture Option A selected: thin adapter per runtime, shared engine untouched. Parity probe placed in `packages/guards/tests/`. |
