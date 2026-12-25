---
document_id: PRD-2026-7b1e9c42
label: prd-learned-rules
version: 1.2.0
status: Draft
date: 2026-12-25
scale_depth: STANDARD
total_requirements: 7
readiness_score: 4.0
design_readiness_score: null
---

# PRD-2026-7b1e9c42: Learned Rules from Sessions

## PRD Health Summary

- **Risk flags:** REQ-003
- **Dependencies:** 5 cross-requirement dependencies (see Dependency Map)
- **Unresolved clarification markers:** 0
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9)

## Product Summary

**Problem:** A debugging fix or a user correction does not become a rule for later work. Standards injection today runs only when a user types it.

**Solution:** A user approves lessons from a session as learned rules in the standards index. Code-changing workflows inject them, and reviews count when a lesson repeats.

**Value:** Less repeated debugging and re-explaining.

**Source:** Split from PRD-2026-4550f62d. The idea comes from a comparison with `worldflowai/everything-claude-code`. Terms are defined in `CONTEXT.md`.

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

### Non-Goals

- Saving a rule's text without user approval.
- Injecting learned rules into ad-hoc sessions automatically.
- Letting learned rules influence a review's judgement.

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

- AC-004-1: Given a lesson matching or contradicting an existing rule, when proposed, then the existing rule is shown and the user chooses to update, keep or replace it.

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

### REQ-007: Reachable, tested and generated from sources (Must)

- AC-007-1: Given each behaviour, when its acceptance test runs, then it goes through the product entry point.
- AC-007-2: Given each behaviour, when it is deliberately broken, then its test fails.
- AC-007-3: Given the sources, when generation and validation run, then generated output is current.

## Approvals and Decision Ownership

The repository maintainers approve this PRD, judged on: no rule text persists without consent, and learned rules never bias review judgement.

## Entry and Exit Criteria

**Entry:** The TRD defines where a review result keeps an uncounted repeat so that a later run can find it.

**Exit:** All Must requirements hold on the dev branch, and `npm test`, `npm run validate` and generation validation pass.

## Dependency Map

- REQ-002 depends on REQ-001
- REQ-003 depends on REQ-002
- REQ-004 depends on REQ-003
- REQ-005 depends on REQ-002, REQ-003

## Readiness Scorecard

| Dimension | Score | Note |
|---|---|---|
| Completeness | 4 | Capture, storage, injection, cap and repeats covered |
| Testability | 4 | "Same lesson" is a model judgement and needs fixed examples to test |
| Clarity | 4 | The open question is answered |
| Feasibility | 4 | Builds on the existing standards skills |
| **Overall** | **4.0** | PASS |

## Version History

- 1.2.0 (2026-12-25): stress test: part of the limit is kept for the newest rules; project and personal rules have separate limits.
- 1.1.0 (2026-12-25): review repeats are recorded in the review result and counted by the next code-changing workflow.
- 1.0.0 (2026-12-25): split from PRD-2026-4550f62d 1.1.0, including the decisions from the grilling session.
