---
document_id: PRD-2026-757ec9c9
label: prd-cross-runtime-guard-parity
version: 1.1.2
status: Draft
date: 2026-12-26
scale_depth: LIGHT
total_requirements: 9
readiness_score: 4.25
design_readiness_score: null
---

# PRD-2026-757ec9c9: Cross-Runtime Guard Parity

## PRD Health Summary

- **Risk flags:** REQ-003, REQ-004, REQ-005, REQ-006, REQ-008, REQ-009
- **Dependencies:** 5 cross-requirement dependencies (see Dependency Map). The draft
  stated 6; that count predated the merge of the former tenth requirement into REQ-008 and was never corrected.
- **Priorities:** 7 Must, 2 Should, 0 Could, 0 Won't
- **Acceptance criteria:** 26, all Given/When/Then; every Must REQ has ≥2, every Should ≥1
- **Unresolved clarification markers:** 0 (all four answered; see Resolved Clarifications)
- **Constitution compliance:** not assessed (LIGHT depth, Draft)

## Product Summary

**Problem:** Ensemble's guards exist to stop an agent pushing to a protected branch, self-accepting its own trust record, or skipping the DoD gate. They are enforced only on Claude Code. On Pi, Codex and OpenCode the same repository carries the same intended protections, but nothing enforces them, so a protected branch is protected only when the operator happens to be working in Claude Code. OpenCode is worse than unenforced: its bridge delivers tool events to the guards through environment variables while the guards read only stdin JSON, so every guarded command is silently allowed.

**Users:** The repository operator, who works across Claude Code, Pi, Codex and OpenCode against the same repositories.

**Outcome:** A shared parity-probe suite in which the same guard test cases block identically on every supported runtime, backed by one thin adapter per runtime.

## User Analysis

**Who.** One primary user: the repository operator. This PRD adds no new persona and no
end-user-facing surface. The operator is the person who decides whether a guard fires, and
they move between Claude Code, Pi, Codex and OpenCode across the same working day against
the same repositories.

**Current behavior by runtime.**

| Runtime | Tool-call enforcement | Stop/DoD enforcement | Notes |
|---|---|---|---|
| Claude Code | yes | yes | The reference implementation every other runtime is measured against |
| OpenCode | **no — fail-open** | no | Bridge passes env vars; guards read stdin, so every guarded command is allowed |
| Pi | no | no (cannot deny stop) | `agent_before_settle` can only request a continuation |
| Codex | no | unproven | Reads only `$CODEX_HOME/hooks.json`; deny needs stdout JSON, not `exit 2` |

**What the operator actually needs.** Not four separate guard systems, but one verdict per
command that holds regardless of which runtime issued it. Today that guarantee is
incidental: it holds only when the operator is in Claude Code. The failure is quiet — a
protected branch looks protected because it is protected in the repository the operator
prefers, and the same branch is unprotected in the three they also use.

**Operator constraints that shape the design.**

1. Their `~/.codex/hooks.json` holds working personal hooks (Orca, atuin). Any installer
   that clobbers it destroys a working setup, and the damage is invisible — enforcement
   silently stops while everything still looks installed.
2. They accept client-side guards as advisory, not authoritative. Server-side branch
   protection is the real boundary; these guards exist to stop an agent walking into a
   rejected push, not to defend against a hostile one.
3. They will run anything invasive personally. Nothing in this PRD may write to personal
   config as a side effect of a build, test or install step.

## Scope

**In scope:** Delivering the existing guard verdict logic to Pi, Codex and OpenCode, and a parity-probe suite that proves per-runtime enforcement.

**Out of scope:** Changing the guard rules themselves. `packages/guards/lib/guards.js` is already runtime-agnostic — it reads stdin JSON and returns a verdict. Nothing in this effort alters that logic. Server-side branch protection is out of scope; client-side guards remain advisory.

## Evidence Base

Findings below were verified by probe this session, not inferred from documentation.

| Runtime | Pre-tool hook | Fires | Block mechanism | Status today |
|---|---|---|---|---|
| Claude Code | `hooks.json` `PreToolUse` | yes | `exit 2` + stderr | enforced (shipped) |
| Codex 0.180.0 | `PreToolUse`, `matcher: "^Bash$"` | yes | stdout `permissionDecision: "deny"`; **`exit 2` is ignored** | unenforced |
| Pi | `tool_call` → `{block, reason}` | yes | `result.block === true` | unenforced |
| OpenCode | plugin `tool.execute.before` | yes | `output.cancel` | **fail-open** |

Verified facts that constrain the design:

1. **Codex ignores `exit 2`.** A probe exiting 2 let the command run. Deny requires stdout JSON `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`.
2. **Codex reads only `$CODEX_HOME/hooks.json`.** A project-level `.codex/hooks.json` never fired, even with `--dangerously-bypass-hook-trust`. Generating a hooks file into the repository would ship a no-op.
3. **Codex delivers the Claude Code stdin contract** (`tool_name`, `tool_input.command`, `cwd`, `session_id`, `tool_use_id`, `hook_event_name`), captured byte-for-byte from a real run.
4. **OpenCode fail-opens today.** Reproduced: with `TOOL_NAME`/`TOOL_INPUT` set and stdin empty, the guard exits `0` on `git push origin main`.
5. **Pi tool names are lowercase** (`bash`, `edit`, `write`); the guards expect `Bash`, `Edit`, `Write`.
6. **Pi blocks when a `tool_call` handler throws** (`agent-session.js:245-265`), which is the opposite of the guards' documented fail-open contract.
7. **Pi's `SHELL_ENV_ALLOWLIST` excludes `CLAUDE_PROJECT_DIR` and `ENSEMBLE_GUARDS`**, so a Pi adapter would lose project config lookup and the operator off-switch.

## Functional Requirements

### REQ-001: OpenCode bridge delivers the guard's stdin contract
**Priority:** Must | **Complexity:** Low

The OpenCode hook bridge writes the tool event to the guard hook's stdin as JSON in the shape the guards already read, in addition to the environment variables it sends today.

- AC-001-1: Given a guarded repository with a protected-branch rule, when OpenCode invokes a `git push` to the protected branch, then the guard receives a stdin JSON payload and the tool call is cancelled.
- AC-001-2: Given a permitted command such as `ls -la`, when OpenCode invokes it, then the guard allows the call and produces no user-visible output.

### REQ-002: Pi extension enforces guards through its tool_call hook
**Priority:** Must | **Complexity:** Medium

The Pi extension registers a `tool_call` handler that translates the Pi event into the guard's stdin contract, runs the guard, and blocks the tool when the guard returns a non-zero status.

- AC-002-1: Given a guarded repository, when Pi invokes a `git push` to the protected branch, then the tool call is blocked and the guard's reason is surfaced to the operator.
- AC-002-2: Given a permitted command, when Pi invokes it, then the tool call proceeds unimpeded.
- AC-002-3: Given a Pi tool named `bash`, `edit` or `write`, when the guard evaluates it, then the handler maps the lowercase name to the casing the guard expects.

### REQ-003: Codex enforcement uses Codex's deny protocol
**Priority:** Must | **Complexity:** High

[RISK: Codex ignores `exit 2`, so a guard that blocks the Claude way would report a block while the command still runs — a guard that looks armed and enforces nothing.]

A Codex hook entry runs the guard and expresses a block using the stdout deny JSON Codex reads.

[INFERENCE: Codex's deny protocol was proven with a stub script emitting deny JSON, not with the real guard behind it. The one end-to-end run never reached a clean block because the probe repository had no remote configured. "Codex blocks when wired to the real guard" is unverified and AC-003-1 exists to verify it.]

**Sequencing decision (from the operator):** REQ-003 is not claimed complete on the strength
of its design. A TRD task must execute AC-003-1 against the real guard end-to-end before
this requirement may be marked done, and no documentation may describe Codex as enforcing
until that task's evidence exists.

- AC-003-1: Given a guarded repository whose remote is reachable, when Codex invokes a `git push` to the protected branch, then the command does not execute, no commit lands on the protected branch, and the deny reason is reported.
- AC-003-2: Given a permitted command, when Codex invokes it, then the command executes normally and the hook emits no deny JSON.

**Verified constraint behind AC-003-1:** the earlier probe could not reach a clean block
because its scratch repository had no remote, so the push failed for an unrelated reason and
the assertion proved nothing. AC-003-1 therefore requires a reachable remote, which is why
this REQ stays [INFERENCE] until a TRD task supplies one.

### REQ-004: A shared parity-probe suite proves per-runtime enforcement
**Priority:** Must | **Complexity:** Medium

[RISK: without this, a runtime can be documented as guarded while its adapter is not loaded — the exact failure mode that produced the OpenCode fail-open]

No parity harness exists in `packages/guards/` today, so this is new work rather than an extension of existing tooling. It is ordered first and shippable on its own: a harness with no adapter present reports every runtime as not enforcing, which is the truthful baseline each adapter then improves.

One suite, written against the guard's stdin contract rather than any host API, runs the same cases against every supported runtime and reports a per-runtime verdict.

- AC-004-1: Given the suite with no adapter installed, when it runs against any runtime, then that runtime is reported as not enforcing rather than passing vacuously.
- AC-004-2: Given the suite and one runtime with a working adapter, when it runs, then that runtime's every guard case blocks identically to the Claude Code result while the remaining runtimes still report not enforcing.

### REQ-005: The Codex installer merges without clobbering
**Priority:** Must | **Complexity:** High

[RISK: the operator's `~/.codex/hooks.json` holds Orca and atuin entries; a clobber destroys working personal configuration]

Because Codex reads only `$CODEX_HOME/hooks.json`, enabling Codex enforcement requires an installer that merges a `PreToolUse` entry into that file. It must preserve every existing entry, be idempotent across repeated runs, and be reversible by a corresponding uninstall.

**Absent and malformed targets are distinct cases, and conflating them was a defect in this draft.** `~/.codex/hooks.json` is the operator's personal config, outside the repository, so a clean machine legitimately has no such file. Treating "absent" as a reason to abort would make Codex enforcement uninstallable and un-installable for every new user, which defeats the requirement entirely. The three states are therefore handled separately: **absent** creates the file containing only the ensemble entry; **unreadable or not a JSON object** aborts with a clear message and writes nothing, because there is content the installer cannot be trusted to understand.

- AC-005-1: Given an existing `hooks.json` containing unrelated hook entries, when the installer runs, then every pre-existing entry is present and unchanged afterwards, and the ensemble entry is added.
- AC-005-2: Given the installer has already run once, when it runs again, then no duplicate ensemble entry is added.
- AC-005-3: Given the installer has run, when the uninstall runs, then the ensemble entry is removed and no other entry is affected.
- AC-005-4: Given `$CODEX_HOME/hooks.json` absent, when the installer runs, then it creates the file containing only the ensemble entry and exits zero.
- AC-005-5: Given `$CODEX_HOME/hooks.json` present but unreadable, or present and not a JSON object containing a `hooks` object, when the installer runs, then it exits non-zero with a message naming the problem and leaves the file byte-identical.

### REQ-006: An adapter failure never escapes as an exception
**Priority:** Must | **Complexity:** Medium

[RISK: the host's treatment of a throwing handler differs by runtime, and neither direction can be assumed. Measured on Pi 1.2.0: the extension runner catches a throwing `tool_call` handler and reports it through `onError` without blocking the call, so a throw there fails **open** — the opposite of this draft's original assumption. The requirement is unchanged in substance but its rationale is corrected: "no exception may escape" is required because each runtime must observe an explicit verdict rather than an accident of the host's error handling, not because a throw would block. The adapter converts every internal error itself — allow, or block for the `git push` case — so the fail-open verdict is what the host observes.]

An adapter that cannot evaluate a guard allows the tool call. The adapter must contain every internal error itself and return an explicit verdict, so the fail-open decision is the one the host observes. Where the host treats a throwing handler as a block rather than an error, the same containment is what prevents the crash; where it treats a throw as an error, the containment is what prevents a silent fail-open.

- AC-006-1: Given a guard that raises an internal error while evaluating an ordinary command, when the tool call is made, then the tool call proceeds and the host reports allow.
- AC-006-2: Given a command whose text mentions `git push` and an internal guard error, when the tool call is made, then the call is blocked, preserving the guards' existing fail-closed exception.
- AC-006-3: Given a test that injects a crashing guard behind each adapter, when the adapter is exercised, then no exception escapes the adapter and the runtime does not lock the session.

### REQ-007: Off-switch and project config work on every runtime
**Priority:** Should | **Complexity:** Low

Each runtime supplies the environment the guards depend on for the `ENSEMBLE_GUARDS=0` off-switch and for locating project configuration, so the operator can disable guards uniformly.

**Priority note.** REQ-007 is tagged Should, but REQ-002, REQ-003 and REQ-009 all depend on
it, so in practice it must land first or those Musts cannot pass. The Should tag reflects
that no runtime is worse off if it ships alone; it does not license deferring it below its
dependents. Treat REQ-007 as a scheduling prerequisite, not optional work.

- AC-007-1: Given `ENSEMBLE_GUARDS=0` set, when any supported runtime invokes a guarded command, then the guard allows it.
- AC-007-2: Given a repository with a `.ensemble/guards.json` rule, when any supported runtime invokes a matching command, then the guard reads that project configuration.

### REQ-008: Claims of enforcement follow the parity result
**Priority:** Should | **Complexity:** Low

[RISK: this is the failure mode that produced the OpenCode fail-open — a runtime reading as armed while nothing enforces anything. Stating enforcement merely because adapter source exists would re-introduce the very overclaim this requirement exists to prevent.]

`docs/guides/runtime-coverage.md` and `packages/guards/README.md` state, per runtime, whether enforcement is demonstrated and how, replacing a blanket "not supported on Pi, Codex or OpenCode" that reads as a runtime incapability. A runtime is described as enforced only where REQ-004's suite has shown it; documentation, status output and coverage tables follow the probe result, not the presence of adapter source.

- AC-008-1: Given the coverage documentation, when REQ-004 reports a runtime passing, then that row states enforcement is active, names its mechanism, and cites the parity result.
- AC-008-2: Given a runtime with no adapter, or an adapter REQ-004 cannot prove, when the coverage documentation is read, then no surface states that runtime enforces guards.
- AC-008-3: Given a runtime whose stop boundary cannot deny a stop, when the coverage documentation is read, then the DoD row for that runtime states degraded rather than enforced. This AC governs documentation only; AC-009-1 governs the runtime's actual stop behavior. Where the two apply to the same runtime, AC-009-1 decides what the runtime does and AC-008-3 decides what the docs may claim about it.
- AC-008-4: Given a runtime on which OpenCode DoD parity was deferred (see Resolved Clarifications), when the coverage documentation is read, then its DoD row states not enforced, and no surface implies the DoD gate is armed there.

### REQ-009: DoD gate parity on runtimes with a stop boundary
**Priority:** Must | **Complexity:** Medium

[RISK: `stop-gate.js` is a second guard hook. A runtime that enforces tool calls but not the DoD gate still lets an agent finish work without running the acceptance command, and half-parity is easier to mistake for full parity.]

The DoD gate fires on session stop rather than per tool call, so it needs its own delivery on each runtime that exposes a stop boundary.

- AC-009-1: Given a repository with an unaccepted DoD command, when the agent attempts to stop on a runtime with a deny-capable stop boundary, then the stop is refused and the gate's message is delivered.
- AC-009-2: Given a runtime whose stop boundary can only request a continuation rather than deny a stop, when enforcement status is reported, then it is reported as degraded rather than enforced, and the documentation names the difference.
- AC-009-3: Given OpenCode, which has no session-stop hook wired today and whose DoD parity was deferred by operator decision, when the parity suite reports DoD status, then OpenCode is reported as DoD-not-enforced and no work in this PRD adds a session-stop surface to OpenCode.

**Verified constraint behind AC-009-2:** Pi's `agent_before_settle` can append entries and request one continuation; it cannot deny a stop, and an unconditional continuation loops. Pi therefore cannot offer Claude-equivalent stop denial, and REQ-009 requires that limitation to be reported rather than papered over.

**Verified constraint behind AC-009-3:** OpenCode's bridge exposes tool-call events only.
Adding a session-stop surface is new plugin work beyond wiring the existing guards through,
so it is out of scope here and the coverage table must say so rather than implying parity.

## Dependency Map

| REQ | Depends On | Notes |
|---|---|---|
| REQ-001 | — | Independent; closes the live fail-open |
| REQ-002 | REQ-007 | Needs env allowlist entries before the off-switch works on Pi |
| REQ-003 | REQ-005 | Codex deny protocol only reaches Codex through the installer |
| REQ-004 | — | Ships first as a truthful baseline; each adapter turns one runtime green |
| REQ-005 | — | Prerequisite for Codex enforcement |
| REQ-006 | REQ-002 | Pi's throw-blocks behavior is the concrete conflict |
| REQ-007 | — | Prerequisite for REQ-002, REQ-003 and REQ-009 |
| REQ-008 | REQ-004 | Enforcement claims follow the probe result |
| REQ-009 | REQ-007 | Stop-boundary parity needs working env delivery per runtime |

**Requirement clusters:** {REQ-004} ships first as the truthful baseline.
{REQ-001} is independent and closes the live fail-open. {REQ-002, REQ-006,
REQ-007} form the Pi cluster. {REQ-003, REQ-005} form the Codex cluster.
{REQ-008, REQ-009} are the verification-and-claims tail and cannot be fully
satisfied before adapters exist.

## Resolved Clarifications

The four markers below were put to the operator and answered. They are recorded here as
decisions rather than deleted, because each one closed a real ambiguity and each is the
reason a requirement reads the way it does now.

- **REQ-005 — is writing `~/.codex/hooks.json` acceptable as a shipped `scripts/` step?**
  **Decision: operator-self, shipped but never run unattended.** The installer ships in
  `scripts/` and the operator runs it deliberately; no build, test or install step invokes
  it. This keeps the blast radius on personal config bounded by a human action, and it is
  why REQ-005 specifies merge-and-abort rather than overwrite semantics.
- **REQ-009 — is a degraded DoD gate acceptable on Pi, or does that disqualify Pi?**
  **Decision: degraded, reported, and explicitly not equivalent.** Pi's
  `agent_before_settle` can request a continuation but cannot deny a stop, so the Pi DoD
  gate is weaker than Claude Code's `exit 2`. Reporting it as "enforcing" would be the
  overclaim REQ-008 exists to prevent, so AC-009-2 requires the documentation to name the
  difference instead of counting Pi as full parity.
- **REQ-009 — OpenCode has no session-stop hook today; is adding one acceptable, or is
  OpenCode DoD parity deferred?** **Decision: defer OpenCode DoD parity.** Adding new
  plugin surface for this PRD is scope growth beyond wiring the existing guards through,
  and REQ-008's coverage table must therefore show OpenCode as tool-call-enforcing with
  DoD not enforced.
- **REQ-004 — must the parity suite run in CI, or is a local script sufficient to call a
  runtime "supported"?** **Decision: local script suffices for "supported"; CI is not
  required.** The claim the documentation is allowed to make is that enforcement was
  demonstrated by the probe against the real adapter path. Pinning it to CI would not
  strengthen that claim, and would add a CI dependency this PRD does not otherwise need.

## Resolved During Review

- **DoD gate scope:** in scope (REQ-009 added).
- **Pi fail-open:** strengthened — no exception may escape the adapter, with a
  crashing-guard test as AC-006-3.
- **REQ-004 framing:** restated as greenfield and ordered first as a truthful
  baseline.
- **REQ-003 evidence:** marked [INFERENCE]; AC-003-1 exists to verify it.
- **REQ-005 absent vs malformed:** split into AC-005-4 (absent creates) and AC-005-5
  (malformed aborts). The draft's single "absent, unreadable, or not a JSON object → abort"
  rule was a defect: `~/.codex/hooks.json` is personal config outside the repo, so a clean
  machine has none, and aborting on absent would make Codex enforcement impossible to
  install for every new user.
- **Duplication with a former tenth requirement:** merged into REQ-008; that requirement removed.

## Refined in v1.1.0

Seven findings from the refine pass, all applied:

1. **Health Summary dependency count corrected** from 6 to 5. The stale figure predated the
   merge of the former tenth requirement into REQ-008.
2. **AC-008-3 now states its boundary against AC-009-1.** The two govern different
   things: AC-008-3 governs what the docs may claim, AC-009-1 governs what the runtime
   does. The earlier draft left the reader to guess which governs which.
3. **AC-008-4 added** so the deferred-OpenCode decision is verified, not just recorded.
   Without it, nothing asserted OpenCode reports DoD as not enforced.
4. **Complexity tags added to all nine REQs** (2 High, 4 Medium, 3 Low), pairing with the
   existing RISK markers as the create-prd convention expects.
5. **REQ-003's sequencing decision recorded in the requirement itself**, not only in the
   clarification section, so a TRD inherits it. AC-003-1 now also requires a reachable
   remote, which is the specific reason the earlier probe could not prove a clean block.
6. **REQ-007's Should tag annotated** as a scheduling prerequisite. It is a Must in practice
   because REQ-002, REQ-003 and REQ-009 all depend on it.
7. **Version bumped to 1.1.0** — the absent/malformed split changed a Must requirement's
   observable behavior, which 1.0.0 no longer describes.

## Implementation Readiness Gate

Re-scored after the v1.1.0 refinement. History of this score, in order: the original draft
self-scored 4.0 (PASS) before its own findings existed, which was not trustworthy; the
post-clarification pass scored 4.0; this pass scores 4.25 on the strength of seven applied
refinements.

| Dimension | Score | Rationale |
|---|---|---|
| Completeness | 4 | DoD gate covered (REQ-009); OpenCode and Pi DoD limits are verified ACs (AC-008-4, AC-009-3), not just recorded decisions |
| Testability | 5 | REQ-004 is a falsifiable baseline ordered first; AC-006-3 injects a real crash; AC-003-1 now names the reachable-remote condition the earlier probe was missing |
| Clarity | 4 | No open markers; install behavior split into separate ACs; AC-008-3/AC-009-1 boundary stated |
| Feasibility | 4 | Mechanisms verified by probe; Codex install is operator-run, never unattended |

**Overall: 4.25 (PASS)** — above the 4.0 threshold. Three conditions travel with that score
and none is resolved by it:

1. REQ-003 remains [INFERENCE]. Its deny protocol was proven with a stub, not with the real
   guard behind it. AC-003-1 must be executed with a reachable remote before REQ-003 is
   called done — this is now stated inside the requirement, so a TRD inherits it.
2. The score assumes REQ-005's absent/malformed split. That rule was wrong in the draft and
   is only correct now; if a future revision reintroduces "absent → abort", the score is
   invalid again.
3. REQ-007 is tagged Should but is a scheduling prerequisite. A TRD that honours the tag
   literally will order it after its dependents and fail REQ-002, REQ-003 and REQ-009.

## Adversarial Review Findings

Raised during self-critique. Items 3 and 5 were resolved by the clarifications above; items
1, 2, 4 and 6 remain open and are not settled by the 4.0 score.

1. **REQ-004 overstates an existing capability.** No parity harness exists in
   `packages/guards/` today, so REQ-004 is greenfield work written as though it
   extends something. It also cannot satisfy AC-004-2 until an adapter exists,
   so it is not independently shippable as drafted.

2. **REQ-003's evidence is weaker than the Evidence Base implies.** The Codex
   deny protocol was proven with a stub script emitting deny JSON, not with the
   real guard behind it, and the one end-to-end run never reached a clean block
   (the probe repo had no remote configured). "Codex blocks when wired to the
   real guard" is [INFERENCE], not verified.

3. **REQ-005 does not specify behavior for a malformed target file.** ~~If
   `~/.codex/hooks.json` is absent, unreadable, or not a JSON object, the
   installer's required behavior is unstated. AC-005-1 assumes a well-formed
   file containing unrelated entries.~~ **Resolved.** The finding was correct,
   and the draft's answer was worse than unstated: it specified abort for all
   three cases, which is wrong for absent. Now split into AC-005-4 (absent
   creates) and AC-005-5 (malformed aborts); see Resolved During Review.

4. **REQ-006 and REQ-007 conflict on Pi.** REQ-006 requires fail-open; Pi's host
   blocks a tool when the handler throws. Satisfying REQ-006 on Pi means no
   exception may ever escape the adapter, which is stronger than "fail open"
   and was not stated in the draft. **Resolved in REQ-006's wording**, which now
   states the stronger rule outright rather than inheriting "fail open", verified by a
   crashing-guard test (AC-006-3).

5. **No requirement covers the Stop/DoD gate off Claude Code.** The guards ship
   two hooks: `pre-bash.js` (covered here) and `stop-gate.js`, the DoD gate.
   This PRD covers only the first without saying so. Either the DoD gate is
   deliberately out of scope — unstated — or coverage is incomplete for a
   stated goal of runtime parity.

6. **REQ-008 risks re-introducing the overclaim it fixes.** It requires docs to
   state enforcement is active once an adapter ships, with no requirement that
   the claim be backed by REQ-004's parity result. Docs could therefore claim
   parity no probe has demonstrated.

## Version History

| Version | Date | Change |
|---|---|---|
| 1.0.0 | 2026-12-26 | Initial draft. Self-scored 4.0 (PASS) before its own adversarial findings existed. The operator then resolved all four clarifications, during which REQ-005's absent-vs-malformed install behavior split into AC-005-4 and AC-005-5 — correcting a defect that would have made Codex enforcement uninstallable for a new user. Re-scored 3.75 (CONCERNS) → 4.0 (PASS). |
| 1.1.0 | 2026-12-26 | Refine pass applied seven findings: dependency count corrected, AC-008-3/AC-009-1 boundary stated, AC-008-4 and AC-009-3 added, complexity tags on all nine REQs, REQ-003 sequencing decision recorded in-requirement, REQ-007 annotated as a scheduling prerequisite, and User Analysis plus Version History sections added. Re-scored 4.0 → 4.25 (PASS). |
| 1.1.1 | 2026-12-26 | Tooling-readability pass during TRD Phase 1: moved MoSCoW priority and complexity tags out of the REQ headings onto dedicated `**Priority:** … / **Complexity:** …` lines (the inline form resolved to `null` and silently disabled the Must/Should coverage gate); re-wrapped two prose mentions so no line begins with an AC id, which had been overwriting the AC-009-1, AC-008-3 and AC-006-3 definitions; added the missing `when` clause to AC-005-4, AC-005-5, AC-008-2 and AC-009-2. All 9 REQs and 26 ACs now parse complete with priorities intact. No scope or requirement change. |
| 1.1.2 | 2026-12-26 | Corrected REQ-006's stated rationale. The draft asserted that Pi blocks a tool when a `tool_call` handler throws. Measured against the installed host, the extension runner catches a throwing handler and reports it through `onError` without blocking, so a throw on Pi fails **open**. The requirement is unchanged in substance — the adapter must still contain every internal error and return an explicit verdict — but the reason is now that each runtime must observe a deliberate verdict rather than an accident of the host's error handling. Found while authoring the TRD; the TRD was written to the measured mechanism, not to the assertion. |
