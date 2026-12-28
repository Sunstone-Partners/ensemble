---
document_id: TRD-2026-757ec9c9
label: trd-cross-runtime-guard-parity
prd_reference: docs/PRD/PRD-2026-757ec9c9-cross-runtime-guard-parity.md
version: 1.0.2
status: Draft
date: 2026-12-26
design_readiness_score: 4.25
kind: trd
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

Three verified platform constraints shape the design:

- **Codex ignores `exit 2`.** A deny must be printed to stdout as
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`.
  Codex also reads only `$CODEX_HOME/hooks.json`; a project-level `.codex/hooks.json` never
  fires, which is why the installer writes there.
- **Pi's stop boundary cannot deny.** `AgentBeforeSettleEventResult` is a `BoundaryResult`
  with `entries?` and `continue?` only — it can append entries and request one continuation,
  never refuse a stop. Pi therefore reports degraded, never enforced (AC-009-2).
- **Pi blocks by return value, not by throwing — and a throw fails OPEN.**
  `ToolCallEventResult` is `{ block?: boolean; reason?: string; terminate?: boolean }`, so a
  Pi adapter denies by *returning* `{ block: true, reason }`. This corrects the stated
  rationale in the source PRD, whose REQ-006 risk note asserts that "Pi blocks a tool
  whenever a `tool_call` handler throws". The installed host contradicts that: the
  extension runner catches a throwing handler and reports it through `onError`
  (`Extension error (${extensionPath}): ${error}`) without blocking the call — the same
  measured behaviour already recorded in `packages/pi-extension/src/lifecycle/adapter.ts`,
  where a handler that throws does not stop the input. A throw on Pi is therefore a
  fail-open, which is precisely why REQ-006's "no exception may escape" rule holds: the
  adapter catches its own errors and returns `{ block: true }` for the `git push`
  fail-closed case, so the host never observes an exception. The PRD's conclusion is right;
  its stated mechanism is not, and this TRD designs to the mechanism, not the assertion.

Failure policy, carried unchanged from the engine: an internal error fails open, except
when the command text mentions `git push`, where it fails closed. Each adapter catches every
internal error itself and converts it to an explicit verdict — allow, or block for the
`git push` case — so no exception reaches the host (REQ-006). This matches what the Claude
hook already does, and on Pi it is what makes the difference between fail-open and a
host-level crash.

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

18 tasks (9 implementation, 9 test) across 7 PRs, totalling **48 hours**.

### PR 1: Shared parity-probe baseline

**Shippable State:** An operator can run one parity suite from `packages/guards/tests/` and get a truthful per-runtime enforcement report that names every runtime as not enforcing, because no adapter is wired yet.

- [ ] **TRD-001** (4h): Build the parity-probe suite in `packages/guards/tests/` driven by the guard's stdin contract rather than any host API. The suite constructs one fixture repository, one protected branch, and one permitted command, then exercises each runtime adapter through the same cases and reports a per-runtime verdict. With no adapter installed, every runtime reports not enforcing rather than passing vacuously. This is the intended root of the task graph: it has no prerequisites because every later task measures against the baseline it establishes. [satisfies REQ-004]  Validates PRD ACs: AC-004-1, AC-004-2
  - Implementation AC:
    - [ ] Given no adapter installed, when the suite runs, then every runtime reports not enforcing and no runtime reports a vacuous pass.
    - [ ] Given one runtime with a working adapter, when the suite runs, then that runtime's every case blocks identically to Claude Code while other runtimes still report not enforcing.
    - [ ] The suite asserts non-execution through a marker file written by the would-be side effect, never through an exit code alone.

- [ ] **TRD-001-TEST** (2h): Prove the parity suite discriminates. Mutate the Claude Code path's deny mechanism to a no-op and confirm the suite goes red for Claude Code; revert and confirm it goes green again. [verifies TRD-001] [satisfies REQ-004] [depends: TRD-001]  Validates PRD ACs: AC-004-1, AC-004-2
  - Target Files: `packages/guards/tests/parity-probe.test.js`, `packages/guards/tests/helpers/parity-probe.js`
  - Test AC:
    - [ ] Scenario: suite reports no adapter as not enforcing -- Given no adapter installed, When the suite runs, Then every runtime reports not enforcing, proving AC-004-1.
    - [ ] Scenario: suite can fail -- Given the Claude Code deny path mutated to a no-op, When the suite runs, Then it reports Claude Code as failing, proving AC-004-2.

### PR 2: Off-switch and project config parity

**Shippable State:** An operator can disable guards with `ENSEMBLE_GUARDS=0` or through a repository `.ensemble/guards.json` rule, and the same setting is honoured identically on every runtime that has an adapter.

- [ ] **TRD-002** (2h): Ensure every adapter forwards `ENSEMBLE_GUARDS` and resolves the project directory the same way, so `disabled()` and `loadConfig()` behave identically across runtimes. Populate `cwd` on the guard input in each adapter, since no non-Claude runtime sets `CLAUDE_PROJECT_DIR`. [satisfies REQ-007] [depends: TRD-001] Validates PRD ACs: AC-007-1, AC-007-2
  - Implementation AC:
    - [ ] Given `ENSEMBLE_GUARDS=0`, when any supported runtime invokes a guarded command, then the guard allows it.
    - [ ] Given a repository `.ensemble/guards.json` rule, when any supported runtime invokes a matching command, then the guard reads that project configuration.
    - [ ] Given a runtime that sets no `CLAUDE_PROJECT_DIR`, when the guard resolves the project directory, then it resolves from the adapter-supplied `cwd` and finds `.ensemble/guards.json`.

- [ ] **TRD-002-TEST** (1h): Cover the off-switch and config path across every adapter with the parity suite. [verifies TRD-002] [satisfies REQ-007] [depends: TRD-002] Validates PRD ACs: AC-007-1, AC-007-2
  - Target Files: `packages/guards/tests/adapter-contract.test.js`, `packages/guards/tests/off-switch-config-parity.test.js`, `packages/pi-extension/tests/guard-offswitch-config.test.ts`
  - Test AC:
    - [ ] Scenario: off-switch parity -- Given `ENSEMBLE_GUARDS=0`, When any supported runtime invokes a guarded command, Then the guard allows it, proving AC-007-1.
    - [ ] Scenario: config parity -- Given a `.ensemble/guards.json` rule, When any supported runtime invokes a matching command, Then the guard reads that configuration, proving AC-007-2.

### PR 3: OpenCode bridge delivers the guard's stdin contract

**Shippable State:** An OpenCode session in a guarded repository refuses a `git push` to a protected branch, because the bridge now writes the guard's stdin payload instead of leaving it empty.

- [ ] **TRD-003** (2h): Add a `buildHookStdin()` to `packages/opencode/src/hooks/bridge.js` that writes the Claude-shaped JSON payload the guard's `readInput()` expects, and have `defaultExecutor` write it to the child's stdin. `defaultExecutor` currently calls `execSync` with `stdio: ['pipe','pipe','pipe']` and never writes stdin, so `readInput()` returns `null` and every rule fails open. [satisfies REQ-001] [depends: TRD-001] Validates PRD ACs: AC-001-1, AC-001-2
  - Implementation AC:
    - [ ] Given a guarded repository with a protected-branch rule, when OpenCode invokes `git push` to that branch, then the guard receives a stdin JSON payload and the tool call is cancelled.
    - [ ] Given a permitted command such as `ls -la`, when OpenCode invokes it, then the guard allows the call and produces no user-visible output.
    - [ ] Given the guard's stdin is absent or not a JSON object, when the adapter handles it, then the call fails open without an unhandled exception.

- [ ] **TRD-003-TEST** (1h): Prove OpenCode enforcement is real and falsifiable. Drive the bridge with a real guarded fixture repository and assert the protected-branch command does not execute via a marker file. Mutate `buildHookStdin()` back to writing nothing and confirm the probe goes red. [verifies TRD-003] [satisfies REQ-001] [depends: TRD-003] Validates PRD ACs: AC-001-1, AC-001-2
  - Target Files: `packages/opencode/tests/guard-enforcement.test.js`, `packages/opencode/tests/hook-bridge.test.js`
  - Test AC:
    - [ ] Scenario: protected-branch block -- Given a guarded repository, When OpenCode invokes `git push` to the protected branch, Then the tool call is cancelled and no commit lands, proving AC-001-1.
    - [ ] Scenario: permitted command -- Given a permitted command, When OpenCode invokes it, Then the guard allows it silently, proving AC-001-2.

### PR 4: Pi extension enforces guards through its tool_call hook

**Shippable State:** A Pi session in a guarded repository refuses a `git push` to a protected branch with the guard's reason surfaced, and permits ordinary commands.

- [ ] **TRD-004** (4h): Register a `tool_call` handler in `packages/pi-extension/src/extension.ts` that maps the guard input from the Pi event, evaluates it against `checkBash`, and returns `{ block: true, reason }`. Map Pi's lowercase tool names (`bash`, `edit`, `write`) to the Capitalized names the guard expects, since `BashToolCallEvent.toolName` is the literal `"bash"` while `pre-bash.js` compares against `'Bash'`. [satisfies REQ-002] [depends: TRD-002] Validates PRD ACs: AC-002-1, AC-002-2, AC-002-3
  - Implementation AC:
    - [ ] Given a guarded repository, when Pi invokes `git push` to the protected branch, then the tool call is blocked and the guard's reason is surfaced to the operator.
    - [ ] Given a permitted command, when Pi invokes it, then the tool call proceeds unimpeded.
    - [ ] Given a Pi tool named `bash`, `edit` or `write`, when the guard evaluates it, then the handler maps the lowercase name to the casing the guard expects.

- [ ] **TRD-004-TEST** (2h): Prove Pi enforcement reaches the product entry point, not only the handler. Assert through a real Pi session that the blocked command does not execute, and mutate the name mapping back to the raw lowercase form to confirm the probe goes red. [verifies TRD-004] [satisfies REQ-002] [depends: TRD-004] Validates PRD ACs: AC-002-1, AC-002-2, AC-002-3
  - Target Files: `packages/pi-extension/tests/guard-entrypoint.test.ts`, `packages/pi-extension/tests/guard-tool-call.test.ts`
  - Test AC:
    - [ ] Scenario: protected-branch block -- Given a guarded repository, When Pi invokes `git push` to the protected branch, Then the call is blocked and the reason is surfaced, proving AC-002-1.
    - [ ] Scenario: permitted command proceeds -- Given a permitted command, When Pi invokes it, Then the tool call proceeds unimpeded, proving AC-002-2.
    - [ ] Scenario: tool-name mapping -- Given a Pi tool named `bash`, When the guard evaluates it, Then the handler maps the name the guard expects, proving AC-002-3.

### PR 5: Codex deny protocol and installer merge safety

**Shippable State:** An operator can install and uninstall the ensemble Codex hook without losing their existing `$CODEX_HOME/hooks.json` entries, and a Codex session in a guarded repository then refuses a `git push` to a protected branch through Codex's stdout deny protocol.

- [ ] **TRD-006** (6h): Extend `packages/codex/bin/install.js` to merge the ensemble entry into
  `$CODEX_HOME/hooks.json` without clobbering. The operator's live file holds Orca and
  atuin hooks that must survive. Abort rather than overwrite when the file is unreadable or
  is not a JSON object containing a `hooks` object. [satisfies REQ-005] [depends: TRD-002]
  Validates PRD ACs: AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-005-5
  - Implementation AC:
    - [ ] Given an existing `hooks.json` containing unrelated hook entries, when the installer runs, then every pre-existing entry is present and unchanged and the ensemble entry is added.
    - [ ] Given the installer has already run once, when it runs again, then no duplicate ensemble entry is added.
    - [ ] Given the installer has run, when the uninstall runs, then the ensemble entry is removed and no other entry is affected.
    - [ ] Given `$CODEX_HOME/hooks.json` absent, when the installer runs, then it creates the file containing only the ensemble entry and exits zero.
    - [ ] Given `$CODEX_HOME/hooks.json` present but unreadable or not a JSON object containing a `hooks` object, when the installer runs, then it exits non-zero naming the problem and leaves the file byte-identical.

- [ ] **TRD-006-TEST** (3h): Prove the installer never clobbers operator config. Run install,
  re-install and uninstall against a fixture `$CODEX_HOME` holding Orca and atuin entries,
  and assert those entries survive byte-identically through every run. [verifies TRD-006]
  [satisfies REQ-005] [depends: TRD-006] Validates PRD ACs: AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-005-5
  - Target Files: `packages/codex/tests/install-hooks.test.js`, `packages/codex/tests/install-hooks-falsifiable.test.js`
  - Test AC:
    - [ ] Scenario: pre-existing entries survive -- Given unrelated entries, When the installer runs, Then each is unchanged, proving AC-005-1.
    - [ ] Scenario: idempotent install -- Given a prior install, When the installer runs again, Then no duplicate entry is added, proving AC-005-2.
    - [ ] Scenario: uninstall -- Given an installed hook, When uninstall runs, Then only the ensemble entry is removed, proving AC-005-3.
    - [ ] Scenario: absent file -- Given no `hooks.json`, When the installer runs, Then it creates the file with only the ensemble entry, proving AC-005-4.
    - [ ] Scenario: malformed file -- Given an unreadable or non-object file, When the installer runs, Then it aborts and the file is byte-identical, proving AC-005-5.

- [ ] **TRD-005** (6h): Write the Codex hook target so a block is emitted as stdout JSON
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`,
  because Codex ignores `exit 2`. Permit passes through silently with no deny JSON. Ordered
  after TRD-006 because Codex reads only `$CODEX_HOME/hooks.json`: the deny protocol only
  reaches Codex once the installer has placed the hook there. [satisfies REQ-003]
  [depends: TRD-006] Validates PRD ACs: AC-003-1, AC-003-2
  - Preconditions: this task's ACs cannot close without a reachable remote and a protected
    branch that `git push` actually contacts. An earlier probe ran against a scratch repo
    with no remote configured, so `git push` failed for an unrelated reason and the result
    proved nothing. A stub run is not proof: AC-003-1 requires observed non-execution
    against that remote.
  - Implementation AC:
    - [ ] Given a guarded repository whose remote is reachable, when Codex invokes `git push` to the protected branch, then the command does not execute, no commit lands on the protected branch, and the deny reason is reported.
    - [ ] Given a permitted command, when Codex invokes it, then the command executes normally and the hook emits no deny JSON.
    - [ ] Given the deny path, when verified end to end, then the evidence shows non-execution rather than an exit code, because Codex ignores `exit 2`.

- [ ] **TRD-005-TEST** (3h): Prove the Codex deny path is real. Drive AC-003-1 against a
  reachable remote and assert non-execution by marker file, since an exit code cannot be the
  proof — Codex ignores `exit 2`. [verifies TRD-005] [satisfies REQ-003] [depends: TRD-005]
  Validates PRD ACs: AC-003-1, AC-003-2
  - Preconditions: AC-003-1 is only proven against a reachable remote; an unreachable one
    produces a `git push` failure that says nothing about the deny protocol. REQ-003's
    protocol proof is a stub until this test drives it end to end.
  - Target Files: `packages/codex/tests/guard-hook.test.js`, `packages/codex/tests/guard-hook-falsifiable.test.js`
  - Test AC:
    - [ ] Scenario: codex protected-branch block -- Given a reachable remote, When Codex invokes `git push` to the protected branch, Then the command does not execute and the deny reason is reported, proving AC-003-1.
    - [ ] Scenario: permitted command -- Given a permitted command, When Codex invokes it, Then it executes and no deny JSON is emitted, proving AC-003-2.

### PR 6: Adapter failure policy

**Shippable State:** A crashing guard never escapes an adapter as an exception on any runtime: ordinary commands still proceed, and a command mentioning `git push` is still blocked.

- [ ] **TRD-007** (2h): Wrap each adapter's engine call so no exception escapes. An internal error on
  an ordinary command reports allow; an internal error on a command whose text mentions
  `git push` reports block, preserving the engine's existing fail-closed exception. [satisfies REQ-006] [depends: TRD-003, TRD-004, TRD-005] Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3
  - Implementation AC:
    - [ ] Given a guard that raises an internal error while evaluating an ordinary command, when the tool call is made, then the tool call proceeds and the host reports allow.
    - [ ] Given a command whose text mentions `git push` and an internal guard error, when the tool call is made, then the call is blocked, preserving the fail-closed exception.
    - [ ] Given a test that injects a crashing guard behind each adapter, when the adapter is exercised, then no exception escapes the adapter and the runtime does not lock the session.

- [ ] **TRD-007-TEST** (1h): Inject a crashing guard behind every adapter and prove none lets an
  exception escape, on both the allow path and the `git push` fail-closed path. [verifies TRD-007] [satisfies REQ-006] [depends: TRD-007] Validates PRD ACs: AC-006-1, AC-006-2, AC-006-3
  - Target Files: `packages/guards/tests/adapter-containment.test.js`, `packages/guards/tests/containment-mutants.test.js`, `packages/opencode/tests/bridge-containment.test.js`, `packages/pi-extension/tests/guard-containment-mutants.test.ts`
  - Test AC:
    - [ ] Scenario: internal error allows -- Given a crashing guard on an ordinary command, When the tool call is made, Then the call proceeds, proving AC-006-1.
    - [ ] Scenario: internal error fails closed -- Given a crashing guard and `git push` text, When the tool call is made, Then the call is blocked, proving AC-006-2.
    - [ ] Scenario: no escaped exception -- Given a crashing guard behind each adapter, When the adapter is exercised, Then no exception escapes and the session does not lock, proving AC-006-3.

### PR 7: DoD gate parity and honest coverage claims

**Shippable State:** The coverage documentation states, per runtime, exactly what is enforced, what is degraded, and what is not enforced — with no surface implying enforcement the parity probe did not demonstrate.

- [ ] **TRD-008** (4h): Deliver the DoD gate on each runtime that exposes a deny-capable stop
  boundary. Claude Code already has `stop-gate.js`. Report Pi as degraded, because
  `AgentBeforeSettleEventResult` can only request a continuation and cannot deny a stop.
  Report OpenCode as not enforced, because its bridge exposes tool-call events only and
  adding a session-stop surface is out of scope for this PRD. Depends on TRD-002 because the
  DoD gate reads the same project configuration and environment the off-switch delivers.
  [satisfies REQ-009] [depends: TRD-002, TRD-004] Validates PRD ACs: AC-009-1, AC-009-2, AC-009-3
  - Implementation AC:
    - [ ] Given a repository with an unaccepted DoD command, when the agent attempts to stop on a runtime with a deny-capable stop boundary, then the stop is refused and the gate's message is delivered.
    - [ ] Given a runtime whose stop boundary can only request a continuation, when enforcement status is reported, then it is reported as degraded rather than enforced.
    - [ ] Given OpenCode, when the parity suite reports DoD status, then OpenCode is reported as DoD-not-enforced and no session-stop surface is added.

- [ ] **TRD-009** (2h): Make the coverage documentation follow the parity result rather than the
  design. A row may claim enforcement active only where REQ-004 reported a passing adapter,
  naming its mechanism and citing the parity result; a runtime with no proven adapter may not
  be described as enforcing anywhere. [satisfies REQ-008] [depends: TRD-001, TRD-008] Validates PRD ACs: AC-008-1, AC-008-2, AC-008-3, AC-008-4
  - Implementation AC:
    - [ ] Given the coverage documentation, when REQ-004 reports a runtime passing, then that row states enforcement is active, names its mechanism, and cites the parity result.
    - [ ] Given a runtime with no adapter or one REQ-004 cannot prove, when the coverage documentation is read, then no surface states that runtime enforces guards.
    - [ ] Given a runtime whose stop boundary cannot deny, when the coverage documentation is read, then its DoD row states degraded rather than enforced.
    - [ ] Given a runtime on which OpenCode DoD parity was deferred, when the coverage documentation is read, then its DoD row states not enforced.

- [ ] **TRD-008-TEST** (2h): Prove the DoD gate refuses a stop where the boundary can deny, and that
  Pi and OpenCode report degraded and not-enforced respectively. [verifies TRD-008] [satisfies REQ-009] [depends: TRD-008] Validates PRD ACs: AC-009-1, AC-009-2, AC-009-3
  - Target Files: `packages/guards/tests/dod-status.test.js`, `packages/guards/tests/dod-status-mutants.test.js`
  - Test AC:
    - [ ] Scenario: stop refused -- Given an unaccepted DoD command, When the agent stops on a deny-capable runtime, Then the stop is refused and the message delivered, proving AC-009-1.
    - [ ] Scenario: degraded reporting -- Given a continuation-only boundary, When enforcement is reported, Then it is reported degraded, proving AC-009-2.
    - [ ] Scenario: OpenCode not enforced -- Given OpenCode, When the suite reports DoD status, Then OpenCode is reported not enforced, proving AC-009-3.

- [ ] **TRD-009-TEST** (1h): Assert every coverage claim is backed by a passing parity result, and
  that no surface overclaims. [verifies TRD-009] [satisfies REQ-008] [depends: TRD-009] Validates PRD ACs: AC-008-1, AC-008-2, AC-008-3, AC-008-4
  - Target Files: `packages/guards/tests/coverage-docs.test.js`, `packages/guards/tests/coverage-docs-mutants.test.js`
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
| REQ-005 | The Codex installer merges without clobbering | TRD-006 | TRD-006-TEST |
| REQ-006 | An adapter failure never escapes as an exception | TRD-007 | TRD-007-TEST |
| REQ-007 | Off-switch and project config work on every runtime | TRD-002 | TRD-002-TEST |
| REQ-008 | Claims of enforcement follow the parity result | TRD-009 | TRD-009-TEST |
| REQ-009 | DoD gate parity on runtimes with a stop boundary | TRD-008 | TRD-008-TEST |

## Design Readiness Scorecard

| Dimension | Score | Rationale |
|---|---|---|
| Architecture completeness | 5 | Every runtime has a named adapter location and a deny mechanism verified against installed types rather than docs: Claude Code `exit 2` + stderr, OpenCode tool-call cancel, Pi returning `{ block: true, reason }`, Codex stdout `permissionDecision: "deny"`. Three platform constraints are recorded with their source evidence, including the correction that Pi fails **open** on a throwing handler rather than blocking. |
| Task coverage | 5 | All 9 REQs have an implementation task and a test task; all 26 ACs appear in a `Validates PRD ACs:` field with a matching `Test AC:` scenario. |
| Dependency clarity | 3 | REQ-004 is ordered first as a truthful baseline and REQ-007 lands second, because REQ-002, REQ-003 and REQ-009 all depend on it. The graph is cycle-free with no orphan deps and no task declared after its dependents, and task order now matches the PRD Dependency Map in both directions — including TRD-005 depending on TRD-006, since Codex reads only `$CODEX_HOME/hooks.json` and the deny protocol cannot reach Codex until the installer has placed the hook there. **Phase 4.3 issue, flagged not smoothed over:** the critical path is **6 tasks deep** (TRD-001 → 002 → 004 → 008 → 009 → 009-TEST), which exceeds the review's depth-3 threshold. The depth is inherent, not incidental: REQ-008's documentation may only follow the parity probe, and REQ-009 follows the Pi adapter. Flattening it would mean writing the coverage claims before the probe proves them — the exact overclaim REQ-008 exists to prevent. Resolution: accepted with the constraint stated, and the score is held at 3 rather than 4 so the cost is visible. |
| Estimate confidence | 4 | All 18 tasks now carry an estimate derived from the PRD's complexity tags (High 6h, Medium 4h, Low 2h; test tasks at half their parent), totalling 48h. The score stays at 4 rather than 5: REQ-003 and REQ-005 are tagged High complexity by the PRD and carry the two riskiest ACs (clobber safety, and the `[INFERENCE]` deny protocol). TRD-005's test task requires a reachable remote — the exact condition the PRD records as why the earlier probe proved nothing — so its estimate depends on fixture setup succeeding, and both TRD-005 and TRD-005-TEST now carry explicit preconditions saying so. |

Overall: 4.25 (PASS)

**Checks not run.** `trd-task-check-families` — NOT RUN ("switch off"; `ENSEMBLE_TRD_CHECK_FAMILIES` unset). `trd-external-claims` — NOT RUN ("switch off"; `ENSEMBLE_TRD_EXTERNAL_CLAIMS` unset). Neither contributes a satisfied or a failed item to the four dimensions above; both are absent from the scorecard, and neither blocks it.

### Critical path decision

The critical path is **6 tasks deep** (TRD-001 → 002 → 004 → 008 → 009 → 009-TEST), over the
review's depth-3 threshold. **Decision: accept as-is.** The depth is inherent to the evidence
chain rather than an artifact of task decomposition: REQ-008's coverage claims may only be
written after REQ-004's parity probe has proved which adapters enforce, and REQ-009's DoD
report may only follow the adapters that REQ-004 verified. Flattening the chain would mean
claiming enforcement before the probe proves it, which is the failure mode REQ-008 exists to
prevent.

Parallelism is not lost: the PR boundaries let independent work proceed alongside the chain.
REQ-003's Codex deny path (TRD-005, gated only on TRD-006's installer) and REQ-005's installer
work (TRD-006) do not sit on the critical path, so two of the nine requirements can advance
while the parity chain runs.

## Reused Capabilities

None. The capability-reuse check (`trd-graph-cli capabilities docs/TRD`) found no
foundational TRD providing runtime guard adapters, so every task in this TRD is new work.

## Version History

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-26 | Initial TRD from PRD-2026-757ec9c9 v1.1.1. Architecture Option A selected: thin adapter per runtime, shared engine untouched. Parity probe placed in `packages/guards/tests/`. |
| 1.0.1 | 2026-12-26 | Review pass. Corrected the task dependency direction against the PRD Dependency Map: TRD-005 (Codex deny protocol) now depends on TRD-006 (installer), since Codex reads only `$CODEX_HOME/hooks.json` and the deny path cannot reach Codex until the installer has placed the hook there. Split TRD-006-TEST out of TRD-005-TEST so every implementation task has its own paired test task. Recorded the measured correction that Pi blocks by returning `{ block: true, reason }` and fails **open** on a throwing handler, which inverts the source PRD's stated rationale — the PRD was corrected to v1.1.2 to match. Wrote each `**Shippable State:**` as a single physical line, because the parser reads only the first line and was truncating all seven. Added one missing `Test AC:` scenario for AC-002-2 and split a scenario that covered two ACs. Dropped the `test_approach` frontmatter key, since BDD mode resolved from the repo rather than an explicit choice. Added a per-article Constitution Gate assessment. 18 tasks, 26/26 ACs traced, zero scenario mismatches. |
| 1.0.2 | 2026-12-26 | Refine pass applied four findings, each confirmed against the tooling before editing. **Hour estimates:** every task previously parsed as `hourEstimate: null`; all 18 now carry an estimate derived from the PRD's complexity tags (High 6h, Medium 4h, Low 2h, test tasks at half their parent), totalling 48h, with the total stated in the Master Task List. **TRD-001 root:** the sole task with no `[depends:]` now states that it is the intended root of the task graph, so the absence reads as intent rather than omission. **Critical path:** the 6-task-deep chain (TRD-001 → 002 → 004 → 008 → 009 → 009-TEST) exceeds the review's depth-3 threshold; recorded as an explicit accept-as-is decision under a new `### Critical path decision` heading, with the reason (REQ-008's claims may only follow the parity probe) and the parallelism that remains outside the chain. **Unverified ACs:** TRD-005 and TRD-005-TEST gained explicit precondition blocks stating that AC-003-1 cannot close without a reachable remote, that an unreachable remote produces a `git push` failure proving nothing, and that REQ-003's protocol proof remains a stub until driven end to end. Design Readiness re-scored: 4.25 (PASS) — Architecture completeness 5, Task coverage 5, Dependency clarity 3, Estimate confidence 4. The two default-off checks, `trd-task-check-families` and `trd-external-claims`, were not run (`ENSEMBLE_TRD_CHECK_FAMILIES` and `ENSEMBLE_TRD_EXTERNAL_CLAIMS` unset) and are therefore recorded as absent from the scorecard rather than satisfied. |

## Constitution Gate Assessment

Each article assessed against the draft, with the finding rather than a keyword count:

| Article | Finding |
|---|---|
| Rule 1 — No secrets in code | **Pass.** The Codex installer path writes a hook entry into `$CODEX_HOME/hooks.json` and reads nothing else; the existing `packages/codex/bin/install.js` contains no credential, token, or key handling, and the TRD adds none. The hook entry is a command path, not a secret. Credentials stay in the environment. |
| Rule 2 — Input validation at boundaries | **Pass.** Each adapter validates the inbound runtime payload before use: a missing or non-object stdin payload is a defined fail-open path, never an unhandled throw. This is the specific defect class behind the live OpenCode fail-open (REQ-001), and AC-005-5 makes the malformed-`hooks.json` case an explicit abort. |
| Rule 3 — Tests accompany features | **Pass.** Every implementation task has a paired `-TEST` task, including TRD-006, which previously had none. |
| Rule 4 — Ownership boundary preserved | **Pass.** The adapters evaluate one tool call and return a verdict. They schedule nothing, queue nothing, retry nothing, and dispatch nothing: no second dispatcher, no activation coordinator, no recovery loop. The DoD gate continues to be a stop-boundary check, not a scheduler. |
| Rule 5 — Governed boundary enforced at runtime | **Pass, and this TRD is its implementation.** Enforcement is decided by the harness at the tool-call boundary, never by prompt text. The Pi adapter denies by returning a value the host honours, not by instructing the model. |
| Rule 6 — Reachable from the product entry point | **Pass.** Each adapter is proven through its runtime's real activation path — OpenCode's plugin load, Pi's `activate()`, Codex's installed hook — and each test task asserts non-execution through the runtime, not around it. |
| Rule 7 — A verification must be able to fail | **Pass.** Every test task carries a mutation step: the probe must go red when the guarded behaviour is reverted, and green again when restored. Non-execution is asserted by marker file, so a check that silently stopped guarding would fail rather than pass vacuously. |
| Rule 8 — User-owned artefacts stay editable | **Pass.** No policy is hardcoded in adapter code. The protected-branch rule set and the DoD command remain in the repository's `.ensemble/guards.json` and in `ENSEMBLE_GUARDS`, both user-editable without a toolchain, rebuild, or release. Adapters only translate a runtime event into the guard's input; they never encode which branches are protected. |
| Rule 9 — A test asserts only the order the code owns | **Pass.** The parity probe asserts non-execution via a marker file and never pins the write order of an actor the runtime does not guarantee sequencing for. |
