# CI test tiers

Issue #665. A pull request waits for the fast tier. The full suite runs where a release is decided.

## The tiers

The tier definition lives in the repository, in `scripts/test-tiers.json` and `scripts/lib/test-tiers.js`, not in workflow YAML.

- **integration**: the test files listed in `scripts/test-tiers.json`. They spawn real CLIs or git and took 8 s or more in a full run of `packages/development` (62 files, about 88% of its test time).
- **fast**: every other test file.

A file is in exactly one tier by construction: listed means integration, anything else means fast. `scripts/tests/test-tiers.test.js` (and `npm run check:test-tiers`) reject an entry that is duplicated, is not a test file, or no longer exists, so a rename cannot leave a stale entry that quietly moves a test into the fast tier.

To move a file, add or remove its path in the list. Keep the list sorted.

## Which tier a run uses

Tiering is **opt-in**. Only the `test` job of `.github/workflows/test.yml` sets `ENSEMBLE_CI_TIERING=1`; the jest configs (`jest.config.js`, `packages/development/jest.config.js`) then call `resolveTier` in `scripts/lib/test-tiers.js`. The workflow's step commands do not change, because the local CI gate matches them verbatim. Without the opt-in the answer is `full`, so `release-gate`, `release` and local `npm test` run everything. `node scripts/ci-test-tier.js` prints the answer for the current environment.

With the opt-in the answer is `full` unless **all** of these hold:

1. the event is `pull_request`;
2. the changed files (`git diff origin/<base>...HEAD`) are known and not empty;
3. no changed file is under a path that always runs the full suite (below), and none is an integration test.

Anything that cannot be decided (no base ref, a failed `git diff`, an unknown event, an exception) is `full`. `ENSEMBLE_TEST_TIER=fast` is an explicit local request for the fast tier.

Paths that always run the full suite (`FULL_PATHS` in `scripts/lib/test-tiers.js`):

| Path | Why |
|---|---|
| `packages/development/lib/engine/` | the engine is what the integration tests exercise |
| `.github/` | CI and release workflows |
| `scripts/` | release, generation, validation and the tier list itself |
| `package.json`, `package-lock.json` (root) | dependencies and scripts |
| `jest.config.js`, `packages/*/jest.config.js` | test configuration |
| `packages/development/tests/helpers/`, `.../fixtures/` | shared by the integration tests |

A PR that changes an integration test file also runs the full suite.

## Where each tier runs

| Run | Tier |
|---|---|
| `test (22)`, `test (24)` on a pull request with no full-suite path | fast (the three engine entry evals are left out by `jest.config.js`; the step still runs and succeeds) |
| `test (22)`, `test (24)` on a pull request that touches a full-suite path | full |
| `test (22)`, `test (24)` on every push to `dev` and `main` | full |
| `release-gate` (the `dev` to `main` PR) and `release` (before a GitHub Release is created) | full: they run `npm test` and never opt in |
| `test-no-kata` | unchanged: the kata-guarded test files |

## What this does not cover

A PR that changes `packages/development/lib/` outside `engine/` (for example a pr-review CLI) runs the fast tier, so an integration test that exercises that code does not run on the PR. The full run on `dev` after the merge catches it before the release does. Add the path to `FULL_PATHS` if a class of such changes proves risky.

## Local CI gate

The required job keeps its name, its steps, their commands and their order. No step is conditional: on the fast tier jest runs fewer files (the evals step finds none to run and passes), so `local-ci-gate` still sees every step succeed (`packages/development/tests/local-ci-hosted-steps.test.js`).
