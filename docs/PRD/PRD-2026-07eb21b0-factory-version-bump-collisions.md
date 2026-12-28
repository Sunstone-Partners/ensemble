---
document_id: PRD-2026-07eb21b0
label: prd-version-bump-collisions
version: 1.0.1
status: Locked
date: 2026-12-28
scale_depth: STANDARD
total_requirements: 14
readiness_score: 4.2
design_readiness_score: null
Source-Issue: bead br-y9qji
---

# PRD-2026-07eb21b0: Concurrent PRs No Longer Collide On Version Bumps And Bundle Rebuilds

## PRD Health Summary

- **Risk flags:** REQ-003, REQ-007, REQ-014
- **Dependencies:** 12 cross-requirement dependencies (see Dependency Map)
- **Unresolved clarification markers:** 1
- **Constitution compliance:** passed (`docs/standards/constitution.md`, Non-Negotiable Rules 1-9)
- **Source:** bead br-y9qji (factory review of 2026-12-28, `~/.omp/factory-review-2026-12-28/report.md`)

## Product Summary

**Problem:** Several pull requests are open into `dev` at the same time, and each one bumps the same version fields and rebuilds the same generated bundle. On 2026-12-28, #726 and #730 both rebuilt the lifecycle-claude bundle and both set lifecycle-claude 7.1.5, development 7.12.3 and full 10.7.4. #732 also set full 10.7.4 and #740 set development 7.12.3. Whichever merges first forces every other one to re-bump and rebuild, and the contributor (often an unattended agent) does that work again for no change in meaning.

**Solution:** Change how version bumps and generated-bundle rebuilds are decided so two open PRs do not invalidate each other, while every package that ships changed content still ships under a new version.

**Value:** Fewer red PRs and fewer repeat rebuilds, parallel work that merges in any order, and no loss of the guarantee that consumers who update get the changed content.

**Target users:** Maintainers merging into `dev`; contributors and unattended agents opening PRs; consumers who install the plugins and rely on the version string to receive updates.

## User Analysis

- **Contributor or agent opening a PR:** wants to change one package and not redo the bump because someone else merged first.
- **Maintainer merging:** wants to merge ready PRs in any order, and wants the release PR to be reliable.
- **Plugin consumer:** gets updated content only when the version string changes; a stale or repeated version silently serves old content.
- **Success metrics:** a repeat re-bump or re-rebuild caused only by another PR's version or bundle change drops to zero in the next batch of concurrent PRs; no release goes out with changed content on an unchanged version.

## Goals and Non-Goals

### Goals
- Two open PRs that touch version fields or the generated bundle do not force each other to redo work.
- The release set stays consistent and every changed package ships on a new version.
- A contributor learns about a likely collision before merge.

### Non-Goals
- Changing the OpenRig dark-factory dispatcher or any other part of the rig. That is where bead option (b) (the dispatcher detecting overlapping file sets between open PRs) would live, and this work must not touch it; only repo-side outcomes are in scope.
- Running, scripting or changing a release or publish action.
- Changing which packages exist or how they are versioned semantically.

## Requirements

### Feature Area: Parallel contribution without collisions

### REQ-001: PRs touching different packages merge in any order — Must

Two open PRs that change different packages can merge into `dev` in either order without either one needing a new bump or rebuild only because of the other.

- AC-001-1: Given two open PRs that change different packages, when the first merges, then the second needs no version change or bundle rebuild that it did not need before.
- AC-001-2: Given the same two PRs, when they merge in the opposite order, then the result is the same.

### REQ-002: PRs touching the same package merge in any order — Must

Two open PRs that change the same package do not produce a version-field conflict that a person must resolve by hand.

- AC-002-1: Given two open PRs that both change one package, when the first merges, then the second can merge without a manual edit to any version field.
- AC-002-2: Given the same two PRs, when the second is the first to merge instead, then the outcome is the same.
- AC-002-3: Given the two PRs have both merged, then the package's version is higher than before either, and no version value was reused for different content.

### REQ-003: Generated bundle rebuilt once per change to its source, not once per PR — Must [RISK: today a committed bundle must match a fresh build, so deferring the rebuild changes that guard]

When several PRs change the source of a generated bundle, the bundle is not rebuilt and committed independently by each. The bundle is rebuilt once, together with the version bump, in the release-preparation step (REQ-013). [NEEDS CLARIFICATION: May the freshness check that today fails a PR whose committed bundle differs from a fresh build be relaxed on PRs into `dev` and enforced only on `dev` after merge and on the release PR? A stale bundle once reached `dev` when that check was skipped, so this loosens a guard on purpose and needs the maintainer's yes.]

- AC-003-1: Given two open PRs that both change the source of one bundle, when both have merged, then the bundle on `dev` matches a fresh build of the merged source.
- AC-003-2: Given a PR that changes bundle source, when another unrelated PR merges first, then the PR does not need to rebuild the bundle again.

### Feature Area: Integrity of what ships

### REQ-004: Release-set version agreement always holds — Must

The release version checks stay green on `dev` after every merge, and on the release PR.

- AC-004-1: Given any merge into `dev`, then `scripts/validate-version-sync.js` exits successfully.
- AC-004-2: Given a change that breaks agreement between the release-set version fields, then that check fails.

### REQ-005: Changed packages never ship on an unchanged version — Must

A package whose content changed since the last release carries a new version when it ships.

- AC-005-1: Given a package whose files changed since the last release, when the release PR is checked, then it fails unless that package's version changed.
- AC-005-2: Given a package whose version changed with no content change in the release, then the check reports it rather than failing silently. A version change with no content change is reported as a warning, not a failure (best-effort default).

### REQ-006: Version values are never reused for different content — Must

A consumer that already holds a given version of a package never receives different content under the same version.

- AC-006-1: Given two PRs that would each have set the same new version, when both have merged, then they end on different versions, or on one version that holds both changes together.
- AC-006-2: Given a published version, then no later merge into `dev` reuses it for different content.

### Feature Area: Visibility and guidance

### REQ-007: A contributor sees a likely collision before merging — Should [RISK: needs a view of other open PRs]

Before merge, a contributor can see whether their PR's version or bundle changes are likely to collide with another open PR. Only repo-side behaviour counts; the dispatcher is out of scope.

- AC-007-1: Given two open PRs that both change the same version field or bundle, when a contributor asks, then the report names both PRs and the files that overlap.
- AC-007-2: Given no overlap, then the report says there is none.

### REQ-008: The contributor guide explains the flow — Should

The repository's contributor documentation states who bumps versions and rebuilds bundles, and when.

- AC-008-1: Given the contributor guide, then it states at which point a version bump and a bundle rebuild happen and who does them.

### REQ-009: Open PRs that already bump keep working during the change — Should

PRs opened before the change that still carry bumps are not rejected, and do not break the checks.

- AC-009-1: Given a PR opened under the old flow, when the new flow is live, then the checks still pass or tell the contributor exactly what to remove.

### REQ-013: One release-preparation step computes every bump — Must

Before a release, one step computes the new version of every package that changed since the last release, plus the release set, and writes all version fields consistently.

- AC-013-1: Given packages that changed since the last release, when the step runs, then each changed package's version fields agree and are higher than before, and unchanged packages keep their version.
- AC-013-2: Given any changed package, then the release set (root, full and the ensemble-full marketplace entry) is also higher and agrees.
- AC-013-3: Given the step has run, then `scripts/validate-version-sync.js` and the release-bump check pass.
- AC-013-4: Given the step is run a second time with no new change, then it changes nothing.

### REQ-014: Checks on PRs into dev stop requiring a per-PR bump — Must [RISK: the Pi package's checks today expect its bump to be committed with the generated output on each PR]

The checks that run on PRs into `dev` do not fail because a version field was not bumped, or was bumped by another PR, while the release-preparation step still produces it.

- AC-014-1: Given a PR into `dev` that changes package content and leaves its version alone, then no check fails for that reason alone.
- AC-014-2: Given a PR that still carries a bump made under the old flow, then no check fails for that reason (see REQ-009).
- AC-014-3: Given the release PR into `main`, then the bump checks still fail when a changed package has no new version.

### Non-Functional Requirements

### REQ-010: The new checks can fail — Must

Every new check that gates a change is shown to fail when the thing it guards is broken (constitution rule 7).

- AC-010-1: Given each new check, when the thing it guards is deliberately broken in a test, then the check fails.

### REQ-011: Works for packages added later — Should

A package added after this change takes part without per-package edits to the mechanism.

- AC-011-1: Given a new package directory, then the mechanism covers it with no code change to the mechanism.

### REQ-012: Failures say what to do — Could

When a check fails because of a collision, the message names the file and the next step.

- AC-012-1: Given a collision, then the message names the conflicting file and the action to take.

## Approvals and Decision Ownership

- **Approver:** the repository maintainer (role), for the choice between moving bumps to merge or release time and keeping them per PR; they judge it against REQ-001 to REQ-006 and the release gate's intent.
- **Decision taken in refinement (approach):** option (a) in a release-time form, plus the repo-side overlap report of REQ-007. Option (b) is not built here because the dispatcher is in the rig. Why: the only gate that demands a bump (`release-gate.yml`, running `validate-release-bump.js`) runs only on PRs into `main`, so a per-PR bump into `dev` is a convention, not a rule, and it is the convention that makes concurrent PRs collide. The bump can therefore be computed once, from what changed since the last release, with no intent files to keep in step. The maintainer may still overturn this when approving.

## Entry and Exit Criteria

- **Entry:** `scripts/validate-version-sync.js` and the release gate pass on `dev` as it stands; the factory review evidence is available.
- **Exit:** the Must requirements have tests, `npm run validate` passes, the contributor guide is updated, and a PR into `dev` exists and has been reviewed by a human. No release or publish step has been run.

## Dependency Map

- REQ-002 depends on REQ-001.
- REQ-003 depends on REQ-001.
- REQ-006 depends on REQ-002.
- REQ-004 depends on REQ-002 and REQ-003.
- REQ-005 depends on REQ-004.
- REQ-007 depends on REQ-001.
- REQ-009 depends on REQ-002 and REQ-003.
- REQ-013 depends on REQ-004 and REQ-005; REQ-003 and REQ-006 are met through REQ-013.
- REQ-014 depends on REQ-013; REQ-009 depends on REQ-014.
- REQ-010 applies to REQ-004, REQ-005, REQ-007, REQ-013 and REQ-014.
- Cluster: REQ-013, REQ-014, REQ-001, REQ-002, REQ-003 and REQ-006 ship together; REQ-007 and REQ-008 follow.

## Readiness Scorecard

Completeness 4.5, Testability 4.5, Clarity 4, Feasibility 4. Overall 4.2 (PASS; was 3.9). One [NEEDS CLARIFICATION] remains, on relaxing the bundle freshness check for PRs into `dev`; it is a maintainer decision with no safe default.

## Changelog

- **1.0.1 (2026-12-28):** Refined with `--foreman`. Approach decided (release-time bump, computed from what changed, plus the REQ-007 overlap report; rationale in Approvals). Added REQ-013 (one release-preparation step) and REQ-014 (no per-PR bump check on PRs into `dev`). Settled the empty-bump case as a warning. One marker left on the bundle freshness check. Readiness 3.9 to 4.2. Status set to Locked.
