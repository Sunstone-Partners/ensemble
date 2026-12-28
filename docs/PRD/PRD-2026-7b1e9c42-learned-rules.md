---
document_id: PRD-2026-7b1e9c42
label: prd-learned-rules
version: 1.3.1
status: Locked
date: 2026-12-25
scale_depth: STANDARD
total_requirements: 12
readiness_score: 4.0
design_readiness_score: null
---

# PRD-2026-7b1e9c42: Learned Rules from Sessions

## PRD Health Summary

- **Requirements:** 12 (Must 5, Should 6, Could 1)
- **Acceptance criteria coverage:** 100% (every requirement has at least one criterion)
- **Risk flags:** REQ-003, REQ-010, REQ-012
- **Dependencies:** 11 cross-requirement dependencies and 1 external dependency (see Dependency Map)
- **Unresolved clarification markers:** 0
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9)

## Product Summary

**Problem:** A debugging fix or a user correction does not become a rule for later work. Standards injection today runs only when a user types it.

**Solution:** A user approves lessons from a session as learned rules in the standards index. Code-changing workflows inject them, and reviews count when a lesson repeats.

**Value:** Less repeated debugging and re-explaining.

**Source:** Split from PRD-2026-4550f62d. The idea comes from a comparison with `worldflowai/everything-claude-code`; version 1.3.0 adds ideas from its continuous-learning v2 (bead br-wl07m). Terms are defined in `CONTEXT.md`.

## User Analysis

| Role | Need | Pain today |
|---|---|---|
| Developer using Ensemble daily | Not repeat a lesson | It lives only in the conversation |
| Team sharing a repository | The same rules and ranking for everyone | Corrections stay with one person |

**Success metric:** a lesson approved in one session is applied by a later code-changing workflow without the user restating it.

## Goals and Non-Goals

### Goals

- Lessons become reviewable rules that later work uses.
- Rules that keep mattering stay in context.
- A user can see how well a lesson is evidenced before approving it, and weak or one-off candidates never reach them.
- A lesson that is never decided on expires, and a lesson that keeps repeating can become an enforced guard rule.

### Non-Goals

- Saving a rule's text without user approval.
- Injecting learned rules into ad-hoc sessions automatically.
- Letting learned rules influence a review's judgement.
- Creating or changing a guard rule without a separate approval of the drafted rule.
- Ranking injected rules by evidence count; ranking stays by use count (REQ-003).

## Requirements by Feature Area

### Feature area: Learning from sessions

### REQ-001: Propose lessons from the current session (Must)

A user can ask Ensemble to extract reusable lessons from the session: error resolutions, user corrections, workarounds and project conventions. It is reachable through the standards dispatcher (`/ensemble:standards learn`).

- AC-001-1: Given a session in which the user corrected the agent, when the user runs the command, then a proposal states the rule, when it applies and the evidence from the session.
- AC-001-2: Given a session with nothing reusable, when the command runs, then it says so and writes nothing.

### REQ-002: Nothing is saved without approval (Must)

Approval covers a rule's text. Its use count is updated automatically.

- AC-002-1: Given proposed lessons, when the user rejects one, then no file contains it.
- AC-002-2: Given an approved lesson, when it is saved, then the user is told which file changed.
- AC-002-3: Given a lesson containing a credential, token or personal data, when it is proposed, then the value is removed before it is shown or saved.

### REQ-003: Saved lessons reach later sessions (Must) [RISK: counts lag until a later code change, and a recorded repeat must be counted exactly once]

Lessons are stored in the standards index. Code-changing workflows (implement-trd-tasks, beads-build, implement-bead, fix-issue and pr-merge fixes) inject every learned rule, up to a size limit (project and personal rules each have their own), so the user does not have to ask. Ad-hoc sessions get them only when standards are injected by hand.

- AC-003-1: Given a saved lesson, when standards are injected in a new session, then the lesson is included, whatever the task.
- AC-003-2: Given learned rules, when standards are injected, then they do not take places from the conventions selected for the task.
- AC-003-3: Given an existing standards index, when a lesson is added, then every existing rule is preserved.
- AC-003-4: Given a saved lesson, when a code-changing workflow starts a task, then the lesson is injected without the user running a command.
- AC-003-5: Given learned rules that exceed the size limit, when a new lesson is approved, then it is saved, part of the limit is kept for the most recently approved rules and the rest is filled by use count, and each injection names the rules left out.
- AC-003-6: Given an existing learned rule, when the user or a review hits the same lesson again, then that rule's use count rises. Outside the part kept for the newest rules, "least used" means the lowest count; among equal counts the rule saved or repeated longest ago is left out first.
- AC-003-7: Given an unattended review that hits a learned rule again, when it finishes, then the repeat is recorded in the review result with no approval step, and the review changes no file on the pull request branch.
- AC-003-8: Given a code review, when it judges a change, then learned rules are not in its context; it reads them only afterwards, to count repeats among its findings.
- AC-003-9: Given a project with no standards index, when a lesson is approved, then the index is created; and when a workflow starts with no index and no personal rules, then it continues without an error.
- AC-003-10: Given a recorded repeat not yet counted, when the next code-changing workflow (including a pr-merge fix) commits, then the count in the standards index rises once, in that commit, and the run reports it.

### REQ-004: Duplicates and contradictions are surfaced (Should)

A lesson that an existing rule already states is not proposed (REQ-011). This requirement covers a lesson that partly overlaps an existing rule or contradicts it.

- AC-004-1: Given a lesson that partly overlaps or contradicts an existing rule, when proposed, then the existing rule is shown and the user chooses to update, keep or replace it.

### REQ-005: A user can keep personal rules across projects (Must)

On approval, the user chooses whether a lesson is for this project or personal. Personal rules are stored in the user's own configuration, outside any repository.

- AC-005-1: Given a proposed lesson, when the user approves it, then they choose project or personal before it is saved.
- AC-005-2: Given a personal rule saved in one project, when standards are injected in another project, then the rule is included.
- AC-005-3: Given a personal rule, when git status is read in any project, then no file contains it as a change to commit.
- AC-005-4: Given a personal rule that contradicts a project rule, when standards are injected, then the project rule applies.
- AC-005-5: Given any number of personal rules, when standards are injected, then the project rules injected are the same as for a user with none.

### Feature area: Cross-cutting

### REQ-006: Runtime coverage is stated (Should)

- AC-006-1: Given Pi, when the learn command runs, then it behaves as in Claude Code.
- AC-006-2: Given a behaviour unsupported on a runtime, when its documentation is read, then the gap is stated.
- AC-006-3: Given a runtime without guard hooks, when the documentation for promoting a lesson to a guard rule is read, then it states that the rule is not enforced there.

### REQ-007: Reachable, tested and generated from sources (Must)

- AC-007-1: Given each behaviour, when its acceptance test runs, then it goes through the product entry point.
- AC-007-2: Given each behaviour, when it is deliberately broken, then its test fails.
- AC-007-3: Given the sources, when generation and validation run, then generated output is current.

### Feature area: Evidence, scope and lifecycle of lessons

### REQ-008: Each lesson shows how well it is evidenced (Should)

A proposed lesson carries an evidence count: the number of separate events in the session that support it (a correction, a failed attempt followed by a fix, a repeated instruction). A confidence label follows from the count: Low for 1, Medium for 2, High for 3 or more. The user sees both before deciding.

- AC-008-1: Given a session in which the user gave the same correction twice, when a lesson is proposed from it, then the proposal shows an evidence count of 2 and the label Medium.
- AC-008-2: Given an approved lesson, when it is saved, then its evidence count is saved with it and the user is told that the count is stored.
- AC-008-3: Given learned rules with different evidence counts, when standards are injected, then which rules are injected and in what order depend on use count and recency only (REQ-003), not on evidence count.

### REQ-009: A user can promote a rule between project and personal scope (Should)

A user can move an existing learned rule from project to personal or from personal to project (`/ensemble:standards learn --promote <rule>`). The move is a copy followed by a removal, each shown to the user, and nothing changes until the user approves. The rule keeps its use count and evidence count.

- AC-009-1: Given a project rule, when the user promotes it to personal and approves, then it is stored in the user's own configuration, removed from the project's standards index, and the user is told which two files changed.
- AC-009-2: Given a personal rule, when the user promotes it to project and approves, then it is added to the project's standards index as a change to commit, and the user is told which file changed.
- AC-009-3: Given a promotion the user does not approve, when the command ends, then no file has changed.
- AC-009-4: Given a promotion that would duplicate or contradict a rule at the destination, when it is shown, then REQ-004 applies and the user chooses update, keep or replace.
- AC-009-5: Given a project rule that names a path, host, credential or other value specific to the repository, when it is promoted to personal, then the user is shown those values and may edit the text before approving; AC-002-3 applies to the saved text.

### REQ-010: Deferred lessons expire (Should) [RISK: a deferred lesson is rule text saved before approval, so storage and expiry must keep REQ-002 true]

A user may defer a proposed lesson instead of approving or rejecting it. A deferral is an explicit choice; a lesson that is not deferred is never kept. A deferred lesson is a pending lesson. It is stored in the user's own configuration, outside any repository and outside the standards index, and is never injected, counted or shown to a review. A pending lesson that is not approved within N days (default 30, user-configurable) is removed.

- AC-010-1: Given a proposed lesson the user rejects or ignores without choosing defer, when the command ends, then no file contains it.
- AC-010-2: Given a deferred lesson, when git status is read in any project, then no file contains it as a change to commit.
- AC-010-3: Given a pending lesson, when standards are injected or a review runs, then the lesson is not in context.
- AC-010-4: Given a pending lesson older than N days, when `/ensemble:standards learn` next runs, then it is removed before anything is proposed, and the user is told how many were removed and which.
- AC-010-5: Given a pending lesson, when the user approves it, then it is saved as a learned rule under REQ-002 and removed from the pending list.
- AC-010-6: Given a pending lesson containing a credential, token or personal data, when it is deferred, then the value is removed before it is stored (AC-002-3).

### REQ-011: Candidates are checked before they are proposed (Should)

Before showing any proposal, the learn command checks each candidate and drops those that fail: not reusable beyond this session, not specific enough to act on, already covered by an existing rule (REQ-004 then applies only to partial overlaps), or with no supporting event in the session (evidence count 0). The user is told how many candidates were dropped and why. The check reads the session and the existing rules; it does not read pending lessons.

- AC-011-1: Given a candidate that only describes a one-off fact about this session, when the command runs, then it is dropped and the summary names the reason "not reusable".
- AC-011-2: Given a candidate that an existing rule already states, when the command runs, then it is dropped with the reason "already covered", the existing rule is named, and the user may record it as a repeat of that rule, which raises its use count (AC-003-6).
- AC-011-3: Given candidates that were dropped, when the command ends, then no file contains their text.
- AC-011-4: Given a session in which every candidate is dropped, when the command runs, then it says so and writes nothing (AC-001-2).
- AC-011-5: Given a fixed set of example candidates, some reusable and some not, when the check runs, then it keeps and drops them as the examples state.

### REQ-012: A recurring lesson can become an enforced guard rule (Could) [RISK: depends on project-defined guard rules (bead br-yav1f.3), which is not built]

When a learned rule's use count reaches T (default 3), and the project supports project-defined guard rules, the learn command offers to draft a guard rule for it. An offer is made only for a rule that can be checked mechanically from a tool call or a path; for any other rule the command says why it cannot be enforced. The drafted guard rule is shown, and nothing is created until the user approves it. The learned rule stays as it is.

- AC-012-1: Given a mechanically checkable learned rule whose use count reaches T, when `/ensemble:standards learn` runs, then it offers to draft a guard rule and shows the draft.
- AC-012-2: Given a drafted guard rule the user does not approve, when the command ends, then no file has changed and the offer is not repeated until the use count rises again.
- AC-012-3: Given a drafted guard rule the user approves, when it is saved, then the user is told which file changed.
- AC-012-4: Given a learned rule that cannot be checked mechanically, when its use count reaches T, then no guard rule is offered and the command states the reason.
- AC-012-5: Given a project without project-defined guard rules, when a use count reaches T, then no offer is made and the command continues without an error.

## Approvals and Decision Ownership

The repository maintainers approve this PRD, judged on: no rule text persists without consent, and learned rules never bias review judgement.

## Entry and Exit Criteria

**Entry:** The TRD defines where a review result keeps an uncounted repeat so that a later run can find it, where pending lessons are stored outside the repository, and how a lesson is judged "reusable" and "mechanically checkable" so that the examples in AC-011-5 are fixed.

**Exit:** All Must requirements hold on the dev branch (REQ-012 is Could and is held back until project-defined guard rules exist), and `npm test`, `npm run validate` and generation validation pass.

## Dependency Map

- REQ-002 depends on REQ-001
- REQ-003 depends on REQ-002
- REQ-004 depends on REQ-003
- REQ-005 depends on REQ-002, REQ-003
- REQ-008 depends on REQ-001
- REQ-009 depends on REQ-005
- REQ-010 depends on REQ-002
- REQ-011 depends on REQ-001, REQ-004
- REQ-012 depends on REQ-003
- REQ-012 depends externally on project-defined guard rules (bead br-yav1f.3)

## Readiness Scorecard

| Dimension | Score | Note |
|---|---|---|
| Completeness | 4 | Capture, evidence, storage, scope moves, expiry, injection, cap, repeats and guard promotion covered |
| Testability | 4 | "Same lesson", "reusable" and "mechanically checkable" are model judgements and need fixed examples to test |
| Clarity | 4 | The open question is answered |
| Feasibility | 4 | Builds on the existing standards skills; REQ-012 waits on guard-rule work |
| **Overall** | **4.0** | PASS |

## Version History

- 1.3.1 (2026-12-27): fixes review findings on PR #736 (issue #739). REQ-004 and AC-004-1 now record the narrowing made by REQ-011: a lesson that an existing rule already states is dropped before it is proposed, and REQ-004 covers partial overlaps and contradictions. AC-011-2 lets the user record such a dropped candidate as a repeat of the existing rule, so a repeat the user sees is still counted (AC-003-6). No other requirement changed. Still Locked.
- 1.3.0 (2026-12-27): refined with ideas from ECC continuous-learning v2 (bead br-wl07m), non-interactive (foreman mode, no stakeholder). Added REQ-008 evidence count and confidence, REQ-009 promote between project and personal scope, REQ-010 expiry of deferred lessons, REQ-011 self-evaluation before proposing, REQ-012 promotion to a guard rule. Existing requirements and IDs unchanged apart from AC-006-3. Locked. Decisions taken from the PRD's own constraints: (1) ECC's "global" scope is this PRD's personal scope, so no third scope was added; (2) a pending lesson exists only after an explicit defer and is kept outside the repository and the standards index, so REQ-002 holds; (3) evidence count never ranks injected rules, so use-count ranking and the review-bias rule are unchanged; (4) defaults N = 30 days and T = 3 uses; (5) guard-rule promotion is Could because project-defined guard rules are not built, and a guard rule is never created without its own approval. The cited research file docs/research/ecc-comparison-2026-12-27.md was not found in the repository; the bead's own list of five ideas was used.
- 1.2.0 (2026-12-25): stress test: part of the limit is kept for the newest rules; project and personal rules have separate limits.
- 1.1.0 (2026-12-25): review repeats are recorded in the review result and counted by the next code-changing workflow.
- 1.0.0 (2026-12-25): split from PRD-2026-4550f62d 1.1.0, including the decisions from the grilling session.
