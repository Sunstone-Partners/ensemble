---
document_id: PRD-2027-75b40e71
label: prd-feature-approval-gates
version: 1.0.1
status: Locked
date: 2027-01-01
scale_depth: STANDARD
total_requirements: 12
readiness_score: 4.1
design_readiness_score: null
---

# PRD-2027-75b40e71: Operator approval gates in the feature workflow

## PRD Health Summary

- **Risk flags:** REQ-003, REQ-006
- **Dependencies:** 22 cross-requirement dependencies (see Dependency Map)
- **Unresolved clarification markers:** 0
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9)

## Product Summary

**Problem:** The feature workflow (`/ensemble:feature new`, backed by `new-feature`) moves from a refined PRD straight into TRD creation, and from a refined TRD straight into bead planning, with no pause. The only human checkpoint sits after bead planning (`implementation_approval`), by which point the PRD and TRD have already been generated, refined and turned into a bead plan. A bad or incomplete spec therefore costs a full TRD, a TRD refinement and a bead plan before anyone can say "stop".

**Who feels it:** Operators who start feature runs and want to judge the PRD and TRD before more work is built on them; maintainers who pay for the compute spent on specs that cascade into implementation.

**Solution:** Add two operator approval gates to the fixed stage order: one after PRD refinement and before TRD creation, and one after TRD refinement and before bead planning (the start of implementation planning). At each gate the run halts and presents the document for review. The operator can approve (the run advances), request changes (the run re-enters refinement of that document), or abandon (the run ends). Resuming a halted run after approval continues with the next stage.

**Success:** A feature run never creates a TRD from a PRD, or plans beads from a TRD, that the operator has not approved; a change request sends the run back through refinement; and an unattended `--foreman` run is not blocked by a gate that nobody can answer.

**Source:** Kata issue ensemble#4a6z, "Add operator approval gate before create-trd and implement-trd stages in feature workflow".

**Out of scope (Won't, this release):**
- Any change to Foreman, durable scheduling, retries or recovery (Constitution rule 4).
- Changing the existing `implementation_approval` and `pr_approval` checkpoints, beyond the fixed stage order now containing two more entries.
- Wiring the `implementation` stage, which remains unwired by design.
- Gates on any workflow other than the feature workflow (for example the issue-fix workflow).
- Adding a way to skip or bypass refinement (`--skip-refine` and equivalents stay rejected).

## Approvals and Decision Ownership

- **Approver:** The Ensemble repository owner (maintainer).
- **Acceptance criteria the approver judges against:** REQ-001 through REQ-012 below.

## Entry and Exit Criteria

**Entry:**
- The feature workflow's fixed stage order, run index and `--foreman` behavior exist as described in PRD-2026-1d3e0dd6 and TRD-2026-d6bbf322.
- Unrelated working-tree changes remain untouched.

**Exit:**
- The PRD-approval and TRD-approval gates behave as specified below, in every runtime the workflow ships to (Claude Code, Pi, Codex, OpenCode) with generated output in sync with its sources.
- Focused tests, `npm run validate`, `npm run generate:validate` and the affected package suites pass.
- The new tests can fail: removing a gate, or letting a stage run without a recorded approval, makes a test fail (Constitution rule 7).

## Requirements

### Stage order and gates

### REQ-001: A PRD approval gate follows PRD refinement (Must)

- AC-001-1: Given a run whose PRD refinement has completed successfully, when the run is next advanced, then it halts at a PRD approval gate and does not start TRD creation.
- AC-001-2: Given a run halted at the PRD approval gate, when the operator looks at the run, then the halt names the PRD document (path, document id, version) the operator is being asked to review.
- AC-001-3: Given a run that has not yet completed PRD refinement, when it is advanced, then the PRD approval gate is not reached and no approval can be recorded for it.

### REQ-002: A TRD approval gate follows TRD refinement (Must)

- AC-002-1: Given a run whose TRD refinement has completed successfully, when the run is next advanced, then it halts at a TRD approval gate and does not start bead planning.
- AC-002-2: Given a run halted at the TRD approval gate, when the operator looks at the run, then the halt names the TRD document (path, document id, version) being reviewed, alongside the approved PRD it derives from.
- AC-002-3: Given a run whose PRD has not been approved, when it is advanced, then the TRD approval gate is never reached.

### REQ-003: The stage order stays fixed and every existing stage keeps its meaning (Must) [RISK: the order is a shared contract read by stage resolution, the run index, status reporting, fixtures and generated runtime copies]

- AC-003-1: Given the new order `prd_create, prd_refine, prd approval, trd_create, trd_refine, trd approval, beads_plan, implementation_approval, implementation, pr_approval, pr_create, done`, when a run advances, then it visits stages only in that order and never skips or reorders them.
- AC-003-2: Given a run record written before this change and parked at any existing stage, when it is loaded and resumed, then it loads without error and continues from its recorded stage. A run already past a gate's position is not sent backwards: a legacy run parked at `trd_create` or `beads_plan` continues without being stopped at the new gate, because its PRD and TRD were produced under the old rules. (Decided in refinement; no marker remains.)
- AC-003-3: Given the status report (`--status`), when it shows a run, then it names the gate stage the run is at and whether the approval was granted, without advancing the run.

### REQ-004: The operator can approve (Must)

- AC-004-1: Given a run halted at a gate, when the operator approves, then the approval and its time are recorded in the run and the run advances to the next stage (TRD creation after the PRD gate, bead planning after the TRD gate).
- AC-004-2: Given a run halted at a gate and no approval, when the workflow is resumed with no decision, then nothing is recorded and the run stays halted at that gate.
- AC-004-3: Given an approval recorded for one gate, when the other gate is reached, then the earlier approval does not satisfy it. Each gate needs its own approval.

### REQ-005: The operator can request changes and the run re-enters refinement (Must)

- AC-005-1: Given a run halted at a gate, when the operator requests changes with a reason, then the run returns to refinement of the document under review (PRD refinement at the PRD gate, TRD refinement at the TRD gate), and the reason is recorded.
- AC-005-2: Given a change request, when refinement completes again, then the run reaches the same gate again and the operator reviews the new version; a previously recorded approval of an older version no longer counts.
- AC-005-3: Given a change request at the TRD gate, when the run re-enters TRD refinement, then the approved PRD and earlier stages are not re-executed.
- AC-005-4: Given a change request with no reason text, when it is submitted, then it is rejected, nothing is recorded, and the run stays halted at the gate, because refinement needs the operator's reason as its input. (Decided in refinement.)

### REQ-006: The operator can abandon from a gate (Must) [RISK: abandoning must release the run's single-active-run lock]

- AC-006-1: Given a run halted at a gate, when the operator abandons it, then the run is marked abandoned, the project can start a new run, and its documents and history remain readable through `--status`.
- AC-006-2: Given an abandon from a gate, when the run is inspected, then the stage at which it was abandoned is recorded.

### REQ-007: A halted run resumes correctly (Must)

- AC-007-1: Given a run halted at a gate in an earlier session, when the workflow is resumed with no arguments, then it presents the same gate again and takes no other action.
- AC-007-2: Given a run that was approved at a gate and then interrupted before the next stage ran, when it is resumed, then it continues with the next stage and does not ask for approval again.
- AC-007-3: Given a run that halted at a gate and then a later session runs `--status`, when the report is printed, then no stage is executed and no change is made to the run.

### REQ-008: An approval is valid only for the document version approved (Must)

- AC-008-1: Given an approval recorded for a PRD version, when a newer PRD version is produced for the run before TRD creation, then the approval no longer counts and the PRD gate is presented again.
- AC-008-2: Given an approval recorded for a TRD version, when a newer TRD version is produced before bead planning, then the approval no longer counts and the TRD gate is presented again.

### REQ-009: Unattended runs are not blocked by a gate nobody can answer (Must)

- AC-009-1: Given a run started with `--foreman` (or by a Foreman dispatch that sets the task title), when it reaches a gate, then it asks no question, grants the approval itself, and records in the run that it was granted by Foreman policy with no human present, naming how Foreman mode was entered.
- AC-009-2: Given a run that is not in Foreman mode, when it reaches a gate, then it never grants approval itself, whatever the environment says (`CI` and non-interactive settings never grant it).
- AC-009-3: Given Foreman mode, when a gate grants approval, then the PRD and TRD refinement stages still ran first; the gate never stands in for refinement. Auto-granting matches the existing `implementation_approval` and `pr_approval` behavior under `--foreman`, so an unattended run is not left waiting for an answer that cannot arrive. (Decided in refinement.)

### Documentation and regression

### REQ-010: The workflow's documentation and front door describe the gates (Should)

- AC-010-1: Given the feature workflow documentation and user guide, when they describe the stage order and the operator's checkpoints, then they name both new gates and the three operator choices.
- AC-010-2: Given the generated outputs for every runtime, when they are regenerated from their sources, then they carry the gates and pass the repository's generation and validation checks.

### REQ-011: Existing behavior outside the gates is unchanged (Must)

- AC-011-1: Given a run that is approved at every gate, when it runs to the end, then every existing stage behaves as it did before, including refinement being mandatory, the existing implementation approval, PR approval, single-active-run exclusivity and the refusal to start a second run.
- AC-011-2: Given `--skip-refine` or an equivalent, when it is passed, then it is still rejected before any run is created.

### REQ-012: The gate checks can fail (Must)

- AC-012-1: Given the new tests, when a gate is removed from the stage order, or a stage is allowed to run without the approval it needs, then at least one test fails.
- AC-012-2: Given the new tests, when resuming after approval no longer advances to the next stage, or a change request stops re-entering refinement, then at least one test fails.

## Dependency Map

- REQ-001 depends on REQ-003.
- REQ-002 depends on REQ-001 and REQ-003.
- REQ-004 depends on REQ-001 and REQ-002.
- REQ-005 depends on REQ-001 and REQ-002.
- REQ-006 depends on REQ-001 and REQ-002.
- REQ-007 depends on REQ-004.
- REQ-008 depends on REQ-004 and REQ-005.
- REQ-009 depends on REQ-004.
- REQ-010 depends on REQ-004, REQ-005, REQ-006 and REQ-009.
- REQ-011 depends on REQ-003.
- REQ-012 depends on REQ-004, REQ-005, REQ-007 and REQ-008.
- **Clusters implemented together:** {REQ-001, REQ-002, REQ-003} (stage order); {REQ-004, REQ-005, REQ-006, REQ-007, REQ-008} (operator decisions); {REQ-009} (Foreman mode); {REQ-010} (docs); {REQ-011, REQ-012} (regression and checks).
- **Circular dependencies:** none identified.

## Implementation Readiness Gate

| Dimension | Score (1-5) |
|-----------|-------------|
| Completeness | 4.0 |
| Testability | 4.5 |
| Clarity | 4.0 |
| Feasibility | 4.0 |
| **Overall** | **4.1 (PASS)** |

Re-scored after refinement: 4.0 -> 4.1 (improved). The Foreman auto-grant (AC-009-3) is an inference from the existing approval checkpoints, not something the source issue states; it is the decision to revisit first if an operator wants unattended runs to stop at the gates.

## Changelog

| Date | Version | Changes |
|------|---------|---------|
| 2027-01-01 | 1.0.0 | Initial PRD |
| 2027-01-01 | 1.0.1 | Refinement (`--foreman`, auto-applied 3 findings): AC-003-2 legacy runs continue without the new gate; AC-005-4 a change request needs a reason; AC-009-3 Foreman mode auto-grants the gates. All markers resolved; status Locked |
