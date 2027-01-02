---
document_id: TRD-2027-75b40e71
label: trd-feature-approval-gates
kind: trd
prd_reference: docs/PRD/PRD-2027-75b40e71-new-feature-approval-gates.md
version: 1.0.3
status: Draft
date: 2027-01-01
test_approach: standard
design_readiness_score: 4.3
Constitution compliance: passed
ensemble_implement_trd_beads:
  branch_name: feature/trd-2027-75b40e71-new-feature-approval-gates
  use_proposed: true
  stacked_prs: false
---

# TRD-2027-75b40e71: Operator approval gates in the feature workflow

Based on PRD: docs/PRD/PRD-2027-75b40e71-new-feature-approval-gates.md

## Architecture Decision

**Chosen approach (Option C, balanced):** two new stages in the fixed stage order, enforced by the run index, with the gate behavior itself written as skill prose.

- **Run index (code, because it is an enforcement boundary):** `Stage` and `STAGE_ORDER` in `packages/agent-core/src/new-feature/types.ts` gain `prd_approval` (between `prd_refine` and `trd_create`) and `trd_approval` (between `trd_refine` and `beads_plan`). `RunRecord` gains two nullable timestamps, `prdApprovedAt` and `trdApprovedAt`, and `run-index-cli` gains two patch ops, `setPrdApprovedAt` and `setTrdApprovedAt` (`"now"` or `null`), the same shape as `setImplementationApprovedAt`. A stage name outside the enum is already rejected when a run file is read and when `setStage` is validated, so no stage can be invented.
- **Workflow (prose, Constitution rule 8):** how a gate presents the document, what the three operator choices do, and what Foreman mode grants belong in the skill's phase files, because a maintainer would plausibly tune them. The stage-resolution phase gains the two dispatch entries and a staleness check; the execute phase gains a PRD Approval Checkpoint and a TRD Approval Checkpoint modeled on the existing Implementation Approval Checkpoint.
- **Approval is bound to a document version by time, not by a new field.** Exactly as the existing plan-change check compares `implementationApprovedAt` with the `recordedAt` of later `trd_refine`/`beads_plan` artifacts, the PRD gate compares `prdApprovedAt` with the `recordedAt` of every `prd_refine` artifact, and the TRD gate compares `trdApprovedAt` with every `trd_refine` artifact. A later artifact means the approval is stale and the gate is presented again (REQ-008).
- **Entering a stage records "not yet attempted".** Today the execute phase advances with `setStageOutcome success` followed by `setStage <next>`, which leaves the new stage marked `success`; stage resolution reads `success` as "run the stage after this one". For the gates that would skip the gate. So the gate entry patch ends with `setStageOutcome approval_wait`, and every advance records `approval_wait` with a "<stage> not yet attempted" detail, which is exactly what run creation already does. The existing sentences stay as they are; a new bullet states the effect.
- **Change request** is `[setPrdApprovedAt null, setStage prd_refine, setStageOutcome approval_wait detail "changes requested: <reason>"]` (TRD equivalent for `trd_refine`). The reason becomes the input of the re-run refinement; an empty reason is rejected before any write.
- **Abandon** uses the existing `abandon` subcommand with a reason naming the gate stage; nothing new is needed and the lock is released by the store.
- **Foreman mode** grants the gate itself in one mutate call (`setPrdApprovedAt now`, `setStage trd_create`, `setStageOutcome approval_wait` with a detail that says it was granted by Foreman policy with no human present and names `FOREMAN_SOURCE`), the same pattern as `implementation_approval`. Non-Foreman runs never self-grant; `CI` and `ENSEMBLE_NON_INTERACTIVE` do not imply Foreman.
- **Legacy runs:** run files written before this change have neither new field. The reader does not require them, the ops treat a missing value as `null`, and gate checks only happen when a run is at a gate stage, so a legacy run parked at an attempted stage continues as before. A legacy run that finished `prd_refine` or `trd_refine` with outcome `success` reads as "run the stage after this one" and so reaches the new gate, which is intended: its approval field is absent and the operator is asked. A run at `trd_create` or `beads_plan` whose approval field is present and `null` skipped its gate, so stage resolution sends it back to that gate.

**Alternatives rejected:**

- **Option A, prose only (no new stages):** the gate as an extra question inside `trd_create`/`beads_plan`. Rejected: nothing in the run index would record that the gate was reached, a crash between the question and the stage would lose the decision, and resume-after-approval (REQ-007) would have no checkpoint to resume from.
- **Option B, a single generic `approvals` map plus a `setApproval` op:** more general, but it widens the record and the CLI for two gates and breaks the symmetry with `implementationApprovedAt`/`prApprovedAt` that the stage-resolution prose already relies on.

## Domain Analysis

- **Brownfield.** Touches four areas: the run-index store (agent-core TypeScript and its generated copies), the run-index CLI (shared with fix-issue; only new-feature passes the new ops), the `ensemble-new-feature` skill (SKILL.md and three phase files; `new-feature.yaml` is a manifest that points at the skill), and tests/evals/docs that pin the stage order.
- **Generated output:** `npm run generate` rebuilds `packages/development/lib/run-index/new-feature/*.js` from the TypeScript (`scripts/generate-run-index-lib.js`), and the Pi, Codex and OpenCode packages mirror skills and vendored libs. Those are regenerated, never hand-edited.
- **No companion artifacts:** no persistence schema beyond two nullable fields and no comparative vendor decision.

## Companion Artifacts

No companion artifacts generated.

## Reused Capabilities

None (no foundational TRD provides a needed capability).

## System Architecture

```
prd_create -> prd_refine -> [prd_approval] -> trd_create -> trd_refine -> [trd_approval]
   -> beads_plan -> implementation_approval -> implementation -> pr_approval -> pr_create -> done

at a gate (stage = *_approval, outcome = approval_wait):
  approve           -> setXApprovedAt now ; setStage <next> ; outcome approval_wait "not yet attempted"
  request changes   -> (reason required) setXApprovedAt null ; setStage <refine stage> ; outcome approval_wait "changes requested: <reason>"
  abandon           -> store.abandon(reason naming the gate)   (releases active.lock)
  Foreman mode      -> approve path, detail names the grant as Foreman policy, no question asked
  stale approval    -> any later refine artifact than X ApprovedAt -> setXApprovedAt null, gate shown again
```

**Components**

- `types.ts` / `run-index.ts`: stage enum, record fields, record initialisers (`createRun`, `createRunFromArtifact` write `null` for both new fields); the reader leaves a record without them valid.
- `run-index-cli-core.js` / `run-index-cli.js`: `setPrdApprovedAt`, `setTrdApprovedAt` validated and applied like `setImplementationApprovedAt`; offered through `extraOps` so the fix-issue CLI is unchanged.
- `ensemble-new-feature` phase 2 (stage resolution), phase 3 (checkpoints), phase 1 (`--status` report) and SKILL.md (fixed-order constraint).
- Regression surface: `new-feature-command.test.js`, `run-index-cli.test.js`, agent-core `run-index.test.ts`, the eval check and fixture, `docs/guides/user-guide.md`, `CHANGELOG.md`.

**Data contracts**

- `RunRecord.prdApprovedAt?: string | null`, `RunRecord.trdApprovedAt?: string | null` (optional in the type so legacy files still type-check; always written as `null` or an ISO time by new code).
- Patch ops: `{op:"setPrdApprovedAt", value:"now"|null}`, `{op:"setTrdApprovedAt", value:"now"|null}`.

## Master Task List

### PR 1: Operator approval gates in the feature workflow

**Shippable State:** A feature run halts after PRD refinement and after TRD refinement for operator approval (approve, request changes, or abandon), resumes correctly after approval, auto-grants the gates under Foreman, and leaves existing runs and stages unchanged; the generated outputs for every runtime match their sources.

- [ ] **TRD-001** Add the two gate stages and approval fields to the run-index store (`packages/agent-core/src/new-feature/types.ts`, `run-index.ts`) [satisfies REQ-003] (2h)
  - Validates PRD ACs: AC-003-1, AC-003-2
  - Implementation AC:
    - [ ] Given `types.ts`, when `STAGE_ORDER` is read, then it is `prd_create, prd_refine, prd_approval, trd_create, trd_refine, trd_approval, beads_plan, implementation_approval, implementation, pr_approval, pr_create, done` and the `Stage` union matches it
    - [ ] Given a new run or an adopted-PRD run, when it is created, then `prdApprovedAt` and `trdApprovedAt` are `null`
    - [ ] Given a run file written before this change (no such fields) parked at any existing stage, when it is loaded, then it loads without `RUN_INDEX_CORRUPT` and keeps its stage

- [ ] **TRD-001-TEST** Store order and legacy-record behavior [Verifies TRD-001] [Satisfies REQ-003] [Depends: TRD-001] (2h)
  - Validates PRD ACs: AC-003-1, AC-003-2
  - Test AC:
    - [ ] Scenario: order is fixed -- Given `STAGE_ORDER`, When read, Then it equals the twelve-stage list with `prd_approval` after `prd_refine` and `trd_approval` after `trd_refine`
    - [ ] Scenario: a legacy run that finished refinement reaches the gate -- Given a run file without the new fields at `prd_refine` with outcome `success`, When stage resolution reads it, Then the eligible stage is `prd_approval`
    - [ ] Scenario: legacy run loads -- Given a run file without the new fields parked at `trd_create`, When loaded and mutated, Then it loads, keeps `trd_create`, and continues without being sent back to a gate

- [ ] **TRD-002** Add the approval patch ops to the run-index CLI (`packages/development/lib/run-index-cli.js`, `run-index-cli-core.js`) [satisfies REQ-004] [satisfies REQ-008] [Depends: TRD-001] (2h)
  - Validates PRD ACs: AC-004-1, AC-004-3, AC-008-1, AC-008-2
  - Implementation AC:
    - [ ] Given a `mutate` with `setPrdApprovedAt now`, when applied, then `prdApprovedAt` is an ISO time stamped by the CLI and `trdApprovedAt` is untouched (and the reverse for `setTrdApprovedAt`)
    - [ ] Given `value` is neither `"now"` nor `null`, when validated, then the op is rejected before anything is written
    - [ ] Given the fix-issue CLI, when its ops are listed, then it does not offer the two new ops

- [ ] **TRD-002-TEST** CLI ops [Verifies TRD-002] [Satisfies REQ-004] [Depends: TRD-002] (2h)
  - Validates PRD ACs: AC-004-1, AC-004-3, AC-008-1, AC-008-2
  - Test AC:
    - [ ] Scenario: approval is recorded with a time -- Given a run at `prd_approval`, When `setPrdApprovedAt now` is mutated, Then the run holds an ISO `prdApprovedAt` and the revision advanced
    - [ ] Scenario: approvals are independent -- Given `prdApprovedAt` set, When the TRD gate is reached, Then `trdApprovedAt` is still `null`
    - [ ] Scenario: a later PRD artifact stales the approval -- Given `prdApprovedAt` earlier than a new `prd_refine` artifact, When the run is loaded, Then the two timestamps allow the comparison the skill uses and `setPrdApprovedAt null` clears it
    - [ ] Scenario: a later TRD artifact stales the approval -- Given `trdApprovedAt` earlier than a new `trd_refine` artifact, When the run is loaded, Then `setTrdApprovedAt null` clears it

- [ ] **TRD-003** Write the gate stages into stage resolution and the execute phase (`packages/development/skills/ensemble-new-feature/references/phase-2-stage-resolution.md`, `phase-3-execute-stage.md`, `SKILL.md`) [satisfies REQ-001] [satisfies REQ-002] [satisfies REQ-004] [satisfies REQ-005] [satisfies REQ-006] [satisfies REQ-007] [satisfies REQ-008] [satisfies REQ-009] [satisfies REQ-011] [Depends: TRD-001, TRD-002] (6h)
  - Validates PRD ACs: AC-001-1, AC-001-2, AC-001-3, AC-002-1, AC-002-2, AC-002-3, AC-004-1, AC-004-2, AC-004-3, AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-006-1, AC-006-2, AC-007-1, AC-007-2, AC-008-1, AC-008-2, AC-009-1, AC-009-2, AC-009-3, AC-011-1, AC-011-2
  - Implementation AC:
    - [ ] Given SKILL.md, when the fixed-order constraint is read, then it lists the twelve-stage order with both gates, and `--skip-refine` is still rejected
    - [ ] Given SKILL.md's Run Index CLI section, when its patch ops are read, then it lists `setPrdApprovedAt` and `setTrdApprovedAt` with their `value` field, so the op list equals the CLI's `PATCH_OPS` and `OP_FIELDS` (an existing parity test pins this)
    - [ ] Given phase 2, when `prd_approval` or `trd_approval` is the eligible stage, then dispatch goes to the PRD or TRD Approval Checkpoint, and the staleness check clears an approval older than the latest refine artifact of that document and shows the gate again
    - [ ] Given phase 3, when any stage advances (including `prd_create` to `prd_refine` and `trd_create` to `trd_refine`, and a refine stage to its gate), then the patch ends with `setStageOutcome approval_wait` so the stage just entered is the eligible stage and is not skipped; approval patches end the same way for the next stage
    - [ ] Given phase 2, when `trd_create` or `beads_plan` (or `prd_approval` or `trd_approval`) is the eligible stage and the matching approval field is a timestamp, then the staleness check runs and clears an approval older than the latest refine artifact; a record without the field is not checked
    - [ ] Given phase 2, when `trd_create` (or `beads_plan`) is the eligible stage and the matching approval field is present but `null`, then the gate was skipped and the same patch as the staleness check returns the run to the gate; a record without the field is not checked
    - [ ] Given a gate, when it presents, then it names the document (path, document id, version) via AskUserQuestion with the three choices approve, request changes, abandon; a bare resume repeats the same gate and changes nothing
    - [ ] Given request changes, when the reason is empty, then nothing is written; otherwise the patch clears the approval and re-enters the matching refine stage with the reason as its input, leaving earlier stages' artifacts untouched
    - [ ] Given abandon, when chosen, then the existing abandon is called with a reason naming the gate stage
    - [ ] Given Foreman mode, when a gate is reached, then no question is asked and one mutate call grants the approval with the Foreman-policy detail (`FOREMAN_SOURCE` named); when not in Foreman mode the gate never self-grants

- [ ] **TRD-003-TEST** Skill behavior [Verifies TRD-003] [Satisfies REQ-001] [Satisfies REQ-002] [Satisfies REQ-004] [Satisfies REQ-005] [Satisfies REQ-006] [Satisfies REQ-007] [Satisfies REQ-008] [Satisfies REQ-009] [Satisfies REQ-011] [Depends: TRD-003] (4h)
  - Validates PRD ACs: AC-001-1, AC-001-2, AC-001-3, AC-002-1, AC-002-2, AC-002-3, AC-004-1, AC-004-2, AC-004-3, AC-005-1, AC-005-2, AC-005-3, AC-005-4, AC-006-1, AC-006-2, AC-007-1, AC-007-2, AC-008-1, AC-008-2, AC-009-1, AC-009-2, AC-009-3, AC-011-1, AC-011-2
  - Test AC:
    - [ ] Scenario: PRD gate follows refinement -- Given phase 3, When read, Then a successful `prd_refine` advances to `prd_approval` with `approval_wait` and `trd_create` is not dispatched
    - [ ] Scenario: gate names the PRD -- Given the PRD Approval Checkpoint, When read, Then it presents path, document id and version
    - [ ] Scenario: gate unreachable before refinement -- Given phase 2, When read, Then `prd_approval` is only eligible from a run whose `prd_refine` is complete
    - [ ] Scenario: every advance enters its stage -- Given phase 3, When any advance patch is read, Then it ends with `setStageOutcome approval_wait` for the stage entered, so `prd_create` is followed by `prd_refine` and not by a gate
    - [ ] Scenario: staleness check is reachable -- Given phase 2, When `trd_create` is the eligible stage and `prdApprovedAt` is older than the latest `prd_refine` artifact, Then the approval is cleared and the PRD gate is shown again
    - [ ] Scenario: a skipped gate is denied -- Given phase 2, When `trd_create` is the eligible stage and `prdApprovedAt` is present but `null`, Then the run returns to the PRD gate; a record without the field is left alone
    - [ ] Scenario: TRD gate follows refinement -- Given phase 3, When read, Then a successful `trd_refine` advances to `trd_approval` and `beads_plan` is not dispatched
    - [ ] Scenario: gate names the TRD and the approved PRD -- Given the TRD Approval Checkpoint, When read, Then it presents the TRD reference beside the approved PRD
    - [ ] Scenario: TRD gate follows the PRD gate -- Given the stage order, When read, Then `trd_approval` is reached only through `prd_approval` and `trd_create`, and a legacy run whose record lacks `prdApprovedAt` continues unchanged
    - [ ] Scenario: approve advances -- Given an approval at either gate, When its patch is read, Then it sets the approval, sets the next stage and ends with `approval_wait` in one mutate call
    - [ ] Scenario: no decision changes nothing -- Given the gate steps, When read, Then an absent or declined decision makes no mutate call
    - [ ] Scenario: approvals are per gate -- Given the TRD gate, When read, Then it requires `trdApprovedAt` and ignores `prdApprovedAt`
    - [ ] Scenario: change request re-enters refinement -- Given the gate steps, When read, Then a change request clears the approval, sets the matching refine stage and records the reason
    - [ ] Scenario: new version is reviewed again -- Given phase 2, When read, Then a refine artifact newer than the approval clears it and the gate is shown again
    - [ ] Scenario: earlier stages are not re-run -- Given the TRD change request, When read, Then only `trd_refine` is re-entered
    - [ ] Scenario: empty reason is rejected -- Given the change-request step, When read, Then an empty reason makes no mutate call and leaves the run at the gate
    - [ ] Scenario: abandon ends the run -- Given the gate steps, When read, Then abandon calls the store abandon and the lock is released
    - [ ] Scenario: abandon records the stage -- Given the abandon reason, When read, Then it names the gate stage
    - [ ] Scenario: resume repeats the gate -- Given phase 2, When read, Then a bare resume at a gate presents the same gate and nothing else
    - [ ] Scenario: resume after approval does not re-ask -- Given an approval at least as new as every refine artifact, When resumed, Then the run proceeds to the next stage without asking
    - [ ] Scenario: stale PRD approval is cleared -- Given the staleness check, When a newer `prd_refine` artifact exists, Then the PRD gate is presented again
    - [ ] Scenario: stale TRD approval is cleared -- Given the staleness check, When a newer `trd_refine` artifact exists, Then the TRD gate is presented again
    - [ ] Scenario: Foreman grants without asking -- Given Foreman mode, When a gate is reached, Then no question is asked and the detail records Foreman policy and `FOREMAN_SOURCE`
    - [ ] Scenario: no self-grant otherwise -- Given a run that is not in Foreman mode, When a gate is reached, Then it is parked, and `CI` or `ENSEMBLE_NON_INTERACTIVE` do not grant it
    - [ ] Scenario: refinement still runs under Foreman -- Given Foreman mode, When the stage order is read, Then `prd_refine` and `trd_refine` run before their gate
    - [ ] Scenario: the rest is unchanged -- Given the pre-existing checkpoints, single-active-run rule and mandatory refinement, When read, Then their text is unchanged and the existing suites pass without edits to their pinned sentences
    - [ ] Scenario: op list matches the CLI -- Given SKILL.md's Run Index CLI section and the CLI's `PATCH_OPS`/`OP_FIELDS`, When compared, Then they are equal, including the two new ops
    - [ ] Scenario: skip-refine still rejected -- Given Entry Step 1, When read, Then `--skip-refine` and equivalents are rejected before any run is created

- [ ] **TRD-004** Report the gate in `--status` and keep resume read-only (`packages/development/skills/ensemble-new-feature/references/phase-1-entry-point-resolution.md`) [satisfies REQ-003] [satisfies REQ-007] [Depends: TRD-003] (1h)
  - Validates PRD ACs: AC-003-3, AC-007-3
  - Implementation AC:
    - [ ] Given `--status` on a run at a gate, when the report prints, then it names the gate stage and whether the approval is granted, and makes no mutate call
    - [ ] Given a bare invocation on a run at a gate, when Entry Step 4 runs, then it proceeds to Stage Resolution with no retry prompt (the outcome is `approval_wait`, not `failure`)

- [ ] **TRD-004-TEST** Status and read-only behavior [Verifies TRD-004] [Satisfies REQ-003] [Satisfies REQ-007] [Depends: TRD-004] (1h)
  - Validates PRD ACs: AC-003-3, AC-007-3
  - Test AC:
    - [ ] Scenario: status names the gate -- Given the `--status` step, When read, Then it prints the gate stage and whether approval is granted
    - [ ] Scenario: status is read-only -- Given the `--status` step, When read, Then it stops before Stage Resolution and calls no mutate

- [ ] **TRD-005** Pin the new stage order in the existing tests and add the regression guards (`packages/development/tests/new-feature-command.test.js`, `run-index-cli.test.js` (including its expected op list for the new-feature CLI), `packages/agent-core/tests/new-feature/run-index.test.ts`, `evals/checks/ensemble-new-feature.js`, eval fixture) [satisfies REQ-012] [Depends: TRD-003] (3h)
  - Validates PRD ACs: AC-012-1, AC-012-2
  - Implementation AC:
    - [ ] Given `FIXED_STAGE_ORDER` in the tests and the eval check, when updated, then they equal the twelve-stage order
    - [ ] Given the new tests, when a gate is deleted from the order, or a stage is made runnable without its approval, then at least one test fails
    - [ ] Given the new tests, when resume-after-approval stops advancing, or a change request stops re-entering refinement, then at least one test fails

- [ ] **TRD-005-TEST** Checks can fail [Verifies TRD-005] [Satisfies REQ-012] [Depends: TRD-005] (2h)
  - Validates PRD ACs: AC-012-1, AC-012-2
  - Test AC:
    - [ ] Scenario: removing a gate fails a test -- Given the suites, When `prd_approval` is removed from `STAGE_ORDER` Then the twelve-stage order test and the dispatch test in `new-feature-approval-gates.test.js` fail; these tests assert the order and the gate steps directly, and a break-and-revert check was run once by hand as supporting evidence only
    - [ ] Scenario: broken resume or change request fails a test -- Given the suites, When the approve patch or the change-request patch is removed from its checkpoint step Then the approve-patch and change-request pins in `new-feature-approval-gates.test.js` fail; a break-and-revert check was run once by hand as supporting evidence only

- [ ] **TRD-006** Regenerate every runtime's output and validate (`npm run generate`, generated run-index libs, Pi/Codex/OpenCode skill mirrors) [satisfies REQ-010] [Depends: TRD-001, TRD-002, TRD-003, TRD-004, TRD-007] (1h)
  - Validates PRD ACs: AC-010-2
  - Implementation AC:
    - [ ] Given the edited sources, when `npm run generate` and the runtime generators run, then generated libs and skill mirrors carry both gates and the new ops
    - [ ] Given the result, when `npm run generate:validate` and `npm run validate` run, then they pass

- [ ] **TRD-006-TEST** Generated output matches sources [Verifies TRD-006] [Satisfies REQ-010] [Depends: TRD-006] (1h)
  - Validates PRD ACs: AC-010-2
  - Test AC:
    - [ ] Scenario: generation is in sync -- Given the repo after regeneration, When `npm run generate:validate` runs, Then it reports no drift

- [ ] **TRD-007** Document the gates and bump versions (`docs/guides/user-guide.md`, `packages/development/CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json` and `marketplace.json` entries of changed packages) [satisfies REQ-010] [Depends: TRD-003] (1h)
  - Validates PRD ACs: AC-010-1
  - Implementation AC:
    - [ ] Given the user guide, when it describes the feature workflow, then it lists the stage order with both gates and the three operator choices
    - [ ] Given the changed packages, when versions are bumped, then `package.json`, `plugin.json` and `marketplace.json` agree (`scripts/validate-version-sync.js`)

- [ ] **TRD-007-TEST** Docs and version sync [Verifies TRD-007] [Satisfies REQ-010] [Depends: TRD-007] (1h)
  - Validates PRD ACs: AC-010-1
  - Test AC:
    - [ ] Scenario: guide names the gates -- Given the user guide, When searched, Then both gate names and the approve / request changes / abandon choices appear
    - [ ] Scenario: versions agree -- Given the bumped packages, When `npm run validate` runs, Then version sync passes

## Sprint Planning

Single PR; suggested order of work: TRD-001 and TRD-002 (store and CLI, with tests first), then TRD-003 and TRD-004 (skill prose), then TRD-005 (regression guards), then TRD-007 (docs, versions) and TRD-006 (generation, validation, last). Informational only.

## Dependency Mapping and PR Boundary Design

- TRD-002 depends on TRD-001; TRD-003 depends on TRD-001 and TRD-002; TRD-004 on TRD-003; TRD-005 on TRD-003; TRD-006 on TRD-001, TRD-002, TRD-003, TRD-004 and TRD-007 (regeneration runs last); TRD-007 on TRD-003.
- Longest chain: TRD-001 -> TRD-002 -> TRD-003 -> TRD-004 -> TRD-006 (5 deep; each step is small and sequential by nature).
- One PR: the stage order, CLI ops, skill prose and tests pin each other, so a partial PR would leave the existing order test or the generation check failing. Generated files are in the same PR.

## Acceptance Criteria Traceability

| REQ | Description | Implementation Tasks | Test Tasks |
|-----|-------------|----------------------|------------|
| REQ-001 | PRD approval gate follows PRD refinement | TRD-003 | TRD-003-TEST |
| REQ-002 | TRD approval gate follows TRD refinement | TRD-003 | TRD-003-TEST |
| REQ-003 | Stage order fixed; existing stages keep meaning | TRD-001, TRD-004 | TRD-001-TEST, TRD-004-TEST |
| REQ-004 | Operator can approve | TRD-002, TRD-003 | TRD-002-TEST, TRD-003-TEST |
| REQ-005 | Operator can request changes | TRD-003 | TRD-003-TEST |
| REQ-006 | Operator can abandon | TRD-003 | TRD-003-TEST |
| REQ-007 | Halted run resumes correctly | TRD-003, TRD-004 | TRD-003-TEST, TRD-004-TEST |
| REQ-008 | Approval valid only for the version approved | TRD-002, TRD-003 | TRD-002-TEST, TRD-003-TEST |
| REQ-009 | Unattended runs not blocked | TRD-003 | TRD-003-TEST |
| REQ-010 | Docs and front door describe the gates | TRD-006, TRD-007 | TRD-006-TEST, TRD-007-TEST |
| REQ-011 | Existing behavior outside gates unchanged | TRD-003 | TRD-003-TEST |
| REQ-012 | The gate checks can fail | TRD-005 | TRD-005-TEST |

Traceability check: 12 requirements covered, 0 uncovered, 0 orphaned annotations.

## Adversarial Review and Design Gate

**Issues found and resolved in the draft**

- **Gate would be skipped (architecture):** advancing with `success` then reading `success` as "run the next stage" would have jumped over the gate. Resolved: the gate entry patch ends with `approval_wait` (TRD-003).
- **Approval binding (ambiguity):** how an approval stops counting after a new version. Resolved by reusing the timestamp comparison the plan-change check already uses, no new field.
- **Legacy records (missing path):** records without the new fields. Resolved: fields are optional on read and absent means `null`; checks only run at gate stages.
- **Shared CLI (dependency):** fix-issue shares the CLI core. Resolved: ops are offered through `extraOps` for new-feature only, with an AC that fix-issue does not offer them.
- **Pinned sentences (testability):** existing suites pin exact wording. Resolved: every prose change is additive (new steps, new bullets), and the existing suites must pass unedited except the stage-order constant.
- **Refinement (op-list parity):** an existing test compares SKILL.md's listed patch ops with the CLI's `PATCH_OPS` and `OP_FIELDS`, and `run-index-cli.test.js` pins the op list; the first draft missed both. Resolved: added to TRD-003, TRD-003-TEST and TRD-005.
- **Refinement (review round 1, PR #852):** the advance-records-success ambiguity turned out to matter for every stage, not only the gates (a `prd_create` success would land on the gate with refinement skipped), so TRD-003 now requires every advance patch to end with `approval_wait`; the staleness check also runs when `trd_create`/`beads_plan` is the eligible stage, because a run enters a gate with a null approval and the check would otherwise never fire; the CLI staleness tests claim only what they test (timestamps compare, null clears).

**Design Readiness Scorecard**

| Dimension | Score (1-5) |
|-----------|-------------|
| Architecture completeness | 4.5 |
| Task coverage | 4.5 |
| Dependency clarity | 4.0 |
| Estimate confidence | 4.0 |
| **Overall** | **4.3 (PASS)** |

## Quality Requirements

- Tests accompany every task (Constitution rule 3); the checks can fail (rule 7) and TRD-005-TEST proves it by breaking what they guard.
- The change is reachable from the product entry point (rule 6): the gates are exercised through the `ensemble-new-feature` skill and the `run-index-cli` that the skill calls, not only through the store.
- Test order: assert only the order the code owns (rule 9); the tests read files and records, they do not race spawned processes.
- No new dependencies, no secrets, no external input beyond the operator's free-text reason, which is validated as a string without NUL characters by the existing `detail` check.

## Risk Register

| Risk | Mitigation |
|------|------------|
| Stage order is a shared contract (tests, eval fixture, generated copies, status report) | One task updates every pin; `generate:validate` catches drift |
| An approval granted in one session is stale by the next | Timestamp comparison with the latest refine artifact at every entry to the gate |
| Foreman auto-grant surprises an operator who expected a stop | Decision recorded in the PRD (AC-009-3) and in the run detail; tunable in the skill prose (rule 8) |
| "Advance records success" ambiguity for non-gate stages | Mitigated: every advance patch ends with `approval_wait` (TRD-003) |

## Constitution Gate

Constitution Gate: running -> PASSED (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9).

## Changelog
| Date | Version | Changes |
|------|---------|---------|
| 2027-01-01 | 1.0.0 | Initial TRD |
| 2027-01-01 | 1.0.1 | Refinement (`--foreman`, auto-applied 2 findings): the skill's patch-op list and `run-index-cli.test.js` op list are pinned against the CLI, added to TRD-003/TRD-003-TEST/TRD-005; TRD-006 (regeneration) now runs after TRD-002 and TRD-007. Tasks 14 -> 14 (0%), estimate 29h unchanged. Design readiness 4.3 -> 4.3 (unchanged) |
| 2027-01-01 | 1.0.2 | Review round 1 of PR #852 (`--foreman`): TRD-003 now requires every advance patch to end with `approval_wait` and the gate staleness check to run from `trd_create`/`beads_plan`; scenarios added; risk register and TRD-005-TEST wording aligned. Tasks 14 -> 14, estimate 29h unchanged |
| 2027-01-02 | 1.0.3 | Review round 9 of PR #852 (`--foreman`): the legacy-run claim now says a legacy run that finished a refine stage reaches the new gate; stage resolution returns a run at `trd_create`/`beads_plan` whose approval field is present and `null` to its gate; scenarios added |
