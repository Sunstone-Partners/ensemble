---
document_id: TRD-2026-07eb21b0
label: trd-version-bump-collisions
prd_reference: docs/PRD/PRD-2026-07eb21b0-factory-version-bump-collisions.md
version: 1.0.1
status: Draft
date: 2026-12-28
design_readiness_score: 4.25
kind: trd
Constitution compliance: passed
Source-Issue: bead br-y9qji
ensemble_implement_trd_beads:
  branch_name: feature/trd-2026-07eb21b0-factory-version-bump-collisions
  use_proposed: true
  stacked_prs: false
---

# TRD-2026-07eb21b0: Release-Time Version Bumps And Collision Reporting

## Architecture Decision

**Chosen: Option C — compute every bump once, in a release-preparation step, and report overlap between open PRs; keep today's checks that guard the release.**

Today a contributor bumps version fields by hand in each PR into `dev`. Only one gate demands a bump:
`.github/workflows/release-gate.yml` runs `scripts/validate-release-bump.js`, and it runs only on pull requests into `main`. The checks that run on
pull requests into `dev` (`validate.yml`, `pi-generate.yml`, `generated-drift.yml`) either check that version fields agree with each other, or, for the Pi package, expect its
auto-bump (`scripts/bump-pi-version-if-changed.js`, run by `postgenerate:pi`) to be committed with the generated output. `generated-drift.yml` also runs the whole generate chain and fails on any resulting diff, so the Pi auto-bump must be committed there too. So concurrent PRs collide on a convention plus the Pi
auto-bump, not on a rule. This design removes the convention.

Alternatives considered:

- **Option A — changesets-style intent files.** Each PR adds a small file saying "patch" or "minor" and a script consumes them. Rejected: it adds a new file type and a second place to keep in step with what changed, while the repo can already work out "what changed" from its history.
- **Option B — overlap detection in the dispatcher.** Rejected for this work: it lives in the OpenRig dark-factory rig, which this worker must not edit (PRD non-goal). Its repo-side half is kept as the overlap report (TRD-006).
- **Option C (chosen) — bump at release time, computed from the diff since the last release.** One script, no new file type, reuses the change-detection rule `validate-release-bump.js` already encodes.

### Components

- `scripts/lib/package-changes.js` (new): discovers packages from `packages/*` and returns, for a base ref, which packages have **content** changes (version files `package.json` and `.claude-plugin/plugin.json` do not count). `validate-release-bump.js` is refactored to use it, behaviour unchanged.
- `scripts/release-prep.js` (new): the base ref is `origin/main` by default (what `validate-release-bump.js` uses), so "changed" means changed since the last release; `--base` overrides. For each content-changed package, bumps `packages/<name>/package.json`, `packages/<name>/.claude-plugin/plugin.json`, and that package's entry in both `marketplace.json` and `.claude-plugin/marketplace.json`; then bumps the release set once (root `package.json`, `packages/full/package.json`, `packages/full/.claude-plugin/plugin.json`, top-level `marketplace.json` version, the `ensemble-full` entry) and `package-lock.json`. Default level is patch (`--level` overrides). Idempotent: a second run with no new change writes nothing. `--check` reports without writing. It reports a version change with no content change as a warning. For `packages/pi` it runs the existing Pi bump script with `ENSEMBLE_RELEASE_PREP=1` rather than duplicating its logic. It rebuilds the lifecycle-claude bundle when anything the bundle is built from changed: `packages/lifecycle-claude/src/`, `packages/lifecycle-claude/scripts/build.mjs`, `packages/lifecycle-claude/bundle/BUN_VERSION`, `packages/agent-core` (the lifecycle-hooks part) and the Pi gate logic that `scripts/build.mjs` bundles.
- `packages/lifecycle-claude/tests/helpers/bundle-freshness-policy.js` (new): decides whether the "committed bundle equals a fresh build" test must compare. Policy `always` (the default, today's behaviour) or `release`. The default stays `always` until the maintainer answers the open question in the PRD (REQ-003); `release` compares only on merges to `dev`/`main` and on PRs into `main`.
- `scripts/pr-overlap.js` (new): lists open PRs into `dev` with `gh pr list --json number,title,files`, classifies overlapping paths (version files, generated bundle, generated mirrors such as `packages/pi`, `packages/codex`, `packages/opencode`, marketplace files), and prints the PRs and files that overlap with the current branch's changes. Informational; exit 0.
- Script wiring: `postgenerate:pi` runs `scripts/bump-pi-version-if-changed.js` only when `ENSEMBLE_RELEASE_PREP=1`, which only `release-prep.js` sets. Because `pi-generate.yml` and `generated-drift.yml` both run the same generate chain, no workflow file needs a behavior change (`pi-generate.yml` got a comment and message edit only): a PR into `dev` no longer produces a version diff, and a release PR already carries the bump from `release-prep`.
- Docs: `CONTRIBUTING.md` "Versioning a Plugin" and a new `docs/guides/release-prep.md`.

### Data flow

1. Contributors change content and do not bump (a bump made under the old flow is tolerated, see TRD-005).
2. When a release is cut, a maintainer or agent runs `npm run release:prep` on a branch from `dev`. It computes every bump, rebuilds the bundle if needed, and leaves one commit. The maintainer merges that branch into `dev`, then opens the `dev` to `main` release PR (`release-gate.yml` accepts a PR into `main` only from `dev`).
3. The release PR runs the existing `release-gate.yml` unchanged: bumps present, versions in sync, validation, tests.

### Failure and recovery

- `release-prep.js` refuses to write when the working tree has uncommitted version-file edits it did not make, and prints the files. `--check` never writes.
- A failed bundle rebuild stops the run before any version file is written.
- If `gh` is unavailable or unauthenticated, `pr-overlap.js` prints a clear message and exits 0 so it never blocks a contributor.

### Security

No credentials, no network exposure beyond the read call `gh` already makes for a contributor. No threat model section is needed (no authentication, PII, payments, upload or new third-party integration). Paths come from repository history output and are joined under the repository root, never from free text.

## Master Task List

### PR 1: Release-time bumps, bundle policy and overlap report

**Shippable State:** A maintainer can run `npm run release:prep` to compute and write every package and release-set bump in one step, contributors no longer have to bump per PR into `dev`, and anyone can run `npm run pr:overlap` to see which open PRs touch the same version or generated files.

- [ ] **TRD-001** (3h): Create `scripts/lib/package-changes.js`: discover packages from `packages/*` (no hard-coded list) and return the packages with content changes against a base ref, ignoring `package.json` and `.claude-plugin/plugin.json` edits. Refactor `scripts/validate-release-bump.js` to use it with unchanged output and exit codes. [satisfies REQ-011] [satisfies REQ-005]
  - Validates PRD ACs: AC-011-1
  - Implementation AC:
    - [ ] Given a new directory under `packages/`, when changes are listed, then it is covered with no edit to the helper.
    - [ ] Given a change that touches only a package's version files, when content changes are listed, then that package is not reported.
    - [ ] Given the refactor, when `validate-release-bump.js` runs against the same refs as before, then its output and exit code are unchanged.

- [ ] **TRD-001-TEST** (2h): Cover the helper and the refactored gate, including that the gate still fails on a stale version. [verifies TRD-001] [satisfies REQ-011] [satisfies REQ-005] [depends: TRD-001] Validates PRD ACs: AC-011-1, AC-005-1
  - Target Files: `scripts/tests/package-changes.test.js`, `scripts/tests/validate-release-bump.test.js`
  - Test AC:
    - [ ] Scenario: a new package is covered -- Given a new directory under `packages/`, When changes are listed, Then it is reported with no change to the helper, proving AC-011-1.
    - [ ] Scenario: stale version still fails the release gate -- Given a package whose files changed and whose version did not, When the release-bump check runs against the base ref, Then it exits non-zero, proving AC-005-1.

- [ ] **TRD-002** (6h): Create `scripts/release-prep.js` as described in the Components section: compute the bump for each content-changed package, write all version fields and the release set once, keep it idempotent, support `--level` and `--check`, warn on a version change with no content change, and refuse to write over unrelated uncommitted version edits. Add `release:prep` and `release:prep:check` npm scripts. [satisfies REQ-013] [satisfies REQ-004] [satisfies REQ-006] [satisfies REQ-005] [depends: TRD-001]
  - Validates PRD ACs: AC-013-1, AC-013-2, AC-013-3, AC-013-4
  - Implementation AC:
    - [ ] Given packages that changed since the base ref, when the script runs, then each changed package's four version fields agree and are higher, and unchanged packages keep their version.
    - [ ] Given any changed package, when the script runs, then the release set agrees and is higher.
    - [ ] Given the script has run, when `scripts/validate-version-sync.js` and `scripts/validate-release-bump.js` run, then both pass.
    - [ ] Given a second run with no new change, then no file is written.
    - [ ] Given a package with a version change and no content change, then the script prints a warning and does not fail.

- [ ] **TRD-002-TEST** (4h): Run `release-prep.js` against a fixture repository with several changed packages and assert on the written files; run it twice; break each guarded input and confirm the checks fail (a fresh mismatch in the release set, a skipped package). [verifies TRD-002] [satisfies REQ-013] [satisfies REQ-004] [satisfies REQ-005] [satisfies REQ-006] [satisfies REQ-010] [depends: TRD-002] Validates PRD ACs: AC-013-1, AC-013-2, AC-013-3, AC-013-4, AC-004-1, AC-004-2, AC-005-2, AC-006-1, AC-006-2, AC-010-1
  - Target Files: `scripts/tests/release-prep.test.js`
  - Test AC:
    - [ ] Scenario: changed packages are bumped, others are not -- Given a fixture with two changed and one unchanged package, When release-prep runs, Then the two changed ones are higher and agree in all four fields and the third is untouched, proving AC-013-1.
    - [ ] Scenario: release set moves together -- Given any changed package, When release-prep runs, Then the root, full and ensemble-full fields agree and are higher, proving AC-013-2.
    - [ ] Scenario: the existing gates pass afterwards -- Given release-prep has run, When the version-sync and release-bump checks run, Then both pass, proving AC-013-3 and AC-004-1.
    - [ ] Scenario: idempotent -- Given release-prep has run, When it runs again with no new change, Then it writes nothing, proving AC-013-4.
    - [ ] Scenario: agreement check can fail -- Given one release-set field edited to a different value, When the version-sync check runs, Then it fails, proving AC-004-2 and AC-010-1.
    - [ ] Scenario: empty bump is a warning -- Given a version change with no content change, When release-prep runs, Then it warns and exits zero, proving AC-005-2.
    - [ ] Scenario: two same-package PRs end on distinct versions -- Given two branches that each set the same new version for one package, When both are merged and release-prep runs, Then the package ends on one version that holds both changes and no earlier version is reused, proving AC-006-1 and AC-006-2.

- [ ] **TRD-003** (3h): Teach `release-prep.js` to rebuild `packages/lifecycle-claude/bundle/lifecycle.cjs` once, with the bump, when that package's bundle source changed (it runs `npm run build --workspace @sunstone-partners/ensemble-lifecycle`, the package's own build script), and to stop before writing any version file if the build fails. [satisfies REQ-003] [depends: TRD-002]
  - Validates PRD ACs: AC-003-1
  - Implementation AC:
    - [ ] Given bundle source changed by two merged PRs, when release-prep runs, then the committed bundle equals a fresh build of the merged source.
    - [ ] Given the build fails, when release-prep runs, then no version file is written and the failure is printed.

- [ ] **TRD-003-TEST** (2h): Cover the rebuild-once and failed-build paths with a stubbed build command in the fixture repository. [verifies TRD-003] [satisfies REQ-003] [depends: TRD-003] Validates PRD ACs: AC-003-1
  - Target Files: `scripts/tests/release-prep-bundle.test.js`
  - Test AC:
    - [ ] Scenario: bundle rebuilt once from merged source -- Given two PRs that changed bundle source and both merged, When release-prep runs, Then the bundle matches a fresh build of the merged source, proving AC-003-1.
    - [ ] Scenario: failed build writes nothing -- Given a build that fails, When release-prep runs, Then no version file changed, proving the failure path of AC-003-1.

- [ ] **TRD-004** (3h): Add `packages/lifecycle-claude/tests/helpers/bundle-freshness-policy.js` and use it in `packages/lifecycle-claude/tests/lifecycle.test.js`. Policy `always` keeps today's comparison on every run; policy `release` compares only on merges to `dev` or `main` and on PRs into `main`. The default is `always`; switching to `release` is one setting and needs the maintainer's answer recorded in the PRD (REQ-003 open question). [satisfies REQ-003] [depends: TRD-003]
  - Validates PRD ACs: AC-003-2
  - Implementation AC:
    - [ ] Given policy `release` and a PR into `dev` that changes bundle source, when another PR merges first, then this PR's test run does not require a rebuilt bundle.
    - [ ] Given policy `always`, then behaviour is exactly as today.
    - [ ] Given a merge into `dev` or a PR into `main`, then the bundle is compared whatever the policy.

- [ ] **TRD-004-TEST** (2h): Test the policy decision for each combination of policy and event, and prove the comparison can still fail. [verifies TRD-004] [satisfies REQ-003] [depends: TRD-004] Validates PRD ACs: AC-003-2
  - Target Files: `packages/lifecycle-claude/tests/bundle-freshness-policy.test.js`
  - Test AC:
    - [ ] Scenario: a PR into dev under policy release does not compare -- Given policy release and an event that is a PR into dev, When the policy is asked, Then it says do not compare, proving AC-003-2.
    - [ ] Scenario: the comparison still fails when due -- Given a merge into dev and a stale committed bundle, When the freshness test runs, Then it fails.

- [ ] **TRD-005** (3h): Make `postgenerate:pi` call `scripts/bump-pi-version-if-changed.js` only when `ENSEMBLE_RELEASE_PREP=1` is set, and have `release-prep.js` set it when it invokes the script. Leave the two workflows as they are: they run the same generate chain, so they stop seeing a Pi version diff on PRs into `dev`. A PR that already carries an old-flow bump still passes, because generation does not change files that are already bumped. [satisfies REQ-014] [satisfies REQ-009] [satisfies REQ-001] [satisfies REQ-002] [depends: TRD-002]
  - Validates PRD ACs: AC-014-1, AC-014-2, AC-014-3, AC-009-1
  - Implementation AC:
    - [ ] Given a content change under `packages/pi` sources and no bump, when `npm run generate:pi` runs, then no Pi version file changes.
    - [ ] Given a PR that already carries a Pi bump, when the generate chain runs, then it produces no diff.
    - [ ] Given a PR into `main` with changed content and no new version, then the release gate fails.
    - [ ] Given `release-prep.js` runs, then the Pi package is bumped once through the existing script.

- [ ] **TRD-005-TEST** (3h): Run the generate hook in a fixture with a Pi content change and assert no version file changes without the variable and one bump with it; run the release-bump check against a no-bump fixture to show it still fails for `main`. [verifies TRD-005] [satisfies REQ-014] [satisfies REQ-009] [satisfies REQ-010] [satisfies REQ-001] [satisfies REQ-002] [depends: TRD-005] Validates PRD ACs: AC-014-1, AC-014-2, AC-014-3, AC-009-1 Manually verified PRD ACs: AC-001-1, AC-001-2, AC-002-1, AC-002-2, AC-002-3 - they need two live PRs merging in both orders, which a fixture cannot show; the maintainer checks the next batch of concurrent PRs.
  - Target Files: `scripts/tests/pi-bump-wiring.test.js`
  - Test AC:
    - [ ] Scenario: no bump needed for dev -- Given a Pi content change and no ENSEMBLE_RELEASE_PREP, When the postgenerate hook runs, Then no version file changes, proving AC-014-1.
    - [ ] Scenario: old-flow bump tolerated -- Given a fixture with a bump already present, When the generate chain runs, Then it produces no diff, proving AC-014-2 and AC-009-1.
    - [ ] Scenario: main still demands a bump -- Given a fixture with changed content and no new version, When the release-bump check runs against main, Then it fails, proving AC-014-3.

- [ ] **TRD-006** (4h): Create `scripts/pr-overlap.js` and an `npm run pr:overlap` script: read open PRs into `dev` with `gh pr list --json number,title,files`, classify overlapping paths, print the PRs and files that overlap with the current branch's changed files (or "no overlap"), and print the next action for each overlap class. Exit 0 whatever the result, including when `gh` is missing. [satisfies REQ-007] [satisfies REQ-012] [depends: TRD-001]
  - Validates PRD ACs: AC-007-1, AC-007-2, AC-012-1
  - Implementation AC:
    - [ ] Given two open PRs that change the same version field or bundle, when the report runs, then it names both PRs and the overlapping files.
    - [ ] Given no overlap, then it says there is none.
    - [ ] Given an overlap, then the message names the file and the next step.
    - [ ] Given `gh` is missing or unauthenticated, then it prints a clear message and exits zero.

- [ ] **TRD-006-TEST** (2h): Feed the report a fake `gh` output through an injected function. [verifies TRD-006] [satisfies REQ-007] [satisfies REQ-012] [depends: TRD-006] Validates PRD ACs: AC-007-1, AC-007-2, AC-012-1
  - Target Files: `scripts/tests/pr-overlap.test.js`
  - Test AC:
    - [ ] Scenario: overlap is named -- Given two fake PRs that both change one version field, When the report runs, Then it names both PRs and the file, proving AC-007-1.
    - [ ] Scenario: no overlap -- Given fake PRs with disjoint files, When the report runs, Then it says there is none, proving AC-007-2.
    - [ ] Scenario: the message says what to do -- Given an overlap in a bundle, When the report runs, Then it names the file and the next step, proving AC-012-1.

- [ ] **TRD-007** (3h): Update `CONTRIBUTING.md` "Versioning a Plugin" to say contributors do not bump per PR into `dev` and that `npm run release:prep` does it at release time; add `docs/guides/release-prep.md` covering when to run it, what it writes, the bundle policy setting and `pr:overlap`. Note for the maintainer that `CLAUDE.md` "Versions" still says "Bump per changed package" and should be updated in the same release. [satisfies REQ-008] [depends: TRD-002, TRD-006]
  - Validates PRD ACs: AC-008-1
  - Implementation AC:
    - [ ] Given the contributor guide, then it states when a bump and a bundle rebuild happen and who does them.
    - [ ] Given `npm run lint:md`, then the new and changed documents add no new issue.

- [ ] **TRD-007-TEST** (1h): Assert the guide and CONTRIBUTING name the release-prep step, the `dev` rule and the `main` rule. [verifies TRD-007] [satisfies REQ-008] [depends: TRD-007] Validates PRD ACs: AC-008-1
  - Target Files: `scripts/tests/release-docs.test.js`
  - Test AC:
    - [ ] Scenario: the docs say who bumps and when -- Given CONTRIBUTING.md and docs/guides/release-prep.md, When their text is read, Then both state that release-prep bumps at release time and that PRs into dev need no bump, proving AC-008-1.

## Acceptance Criteria Traceability

| REQ-NNN | Description | Implementation Tasks | Test Tasks |
|---|---|---|---|
| REQ-001 | Different packages merge in any order | TRD-002, TRD-005 | TRD-002-TEST, TRD-005-TEST |
| REQ-002 | Same package merges in any order | TRD-002, TRD-005 | TRD-002-TEST, TRD-005-TEST |
| REQ-003 | Bundle rebuilt once | TRD-003, TRD-004 | TRD-003-TEST, TRD-004-TEST |
| REQ-004 | Release-set agreement holds | TRD-002 | TRD-002-TEST |
| REQ-005 | Changed packages never ship unbumped | TRD-001, TRD-002 | TRD-001-TEST, TRD-002-TEST |
| REQ-006 | No version reuse | TRD-002 | TRD-002-TEST |
| REQ-007 | Collision visible before merge | TRD-006 | TRD-006-TEST |
| REQ-008 | Contributor guide | TRD-007 | TRD-007-TEST |
| REQ-009 | Old-flow PRs keep working | TRD-005 | TRD-005-TEST |
| REQ-010 | New checks can fail | TRD-002 | TRD-002-TEST |
| REQ-011 | New packages covered | TRD-001 | TRD-001-TEST |
| REQ-012 | Failures say what to do | TRD-006 | TRD-006-TEST |
| REQ-013 | One release-preparation step | TRD-002 | TRD-002-TEST |
| REQ-014 | No per-PR bump check on dev | TRD-005 | TRD-005-TEST |

REQ-001 and REQ-002 hold because no PR into `dev` writes version fields any more (TRD-005); the same-package scenario of TRD-002-TEST shows the end state. Manually verified PRD ACs: AC-001-1, AC-001-2, AC-002-1, AC-002-2, AC-002-3 - they need two live PRs merging in both orders, which a fixture cannot show; the maintainer checks the next batch of concurrent PRs.

## Design Readiness Scorecard

| Dimension | Score | Note |
|---|---|---|
| Architecture completeness | 4.5 | Components, flow, failure paths stated and checked against the repo; the bundle policy default waits on one maintainer answer |
| Task coverage | 4.5 | Every REQ has an implementation and a test task; REQ-001 and REQ-002 are checked by hand |
| Dependency clarity | 4.0 | Linear chain, depth 3 |
| Estimate confidence | 4.0 | Release-prep against a fixture repository is the least certain part |
| **Overall** | **4.25** | PASS |

## Reused Capabilities

None. No foundational TRD provides version bumping or release preparation.

## Version History

- 1.0.0 (2026-12-28): created from PRD-2026-07eb21b0 1.0.1.
- 1.0.1 (2026-12-28): refined with `--foreman` after checking the repo. The Pi bump is controlled in the `postgenerate:pi` hook, not in two workflow files (both run the same generate chain); the lifecycle build command uses the real workspace name; the bundle's inputs and the release base ref are stated. Design readiness 4.1 to 4.25. Task count unchanged at 14.

## Constitution Gate Assessment

Checked against `docs/standards/constitution.md`: rule 3 (tests accompany every task, one test task each), rule 4 (nothing here schedules, retries or dispatches work; the dispatcher half is out of scope), rule 6 (`release:prep` and `pr:overlap` are npm scripts reachable from the repository root, and `release-prep` is named in the contributor guide), rule 7 (TRD-002-TEST and TRD-005-TEST break the guarded input and expect a failure). Constitution compliance: passed.
