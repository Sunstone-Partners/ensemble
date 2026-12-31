# CI test tiers

Issue #665. A pull request waits for the fast tier. The full suite runs where a release is decided.

## The tiers

The tier definition lives in the repository, in `scripts/test-tiers.json` and `scripts/lib/test-tiers.js`, not in workflow YAML.

- **integration**: the test files listed in `scripts/test-tiers.json`. They spawn real CLIs or git and took 8 s or more in a full run of `packages/development` (62 files, about 88% of its test time).
- **fast**: every other test file.

A file is in exactly one tier by construction: listed means integration, anything else means fast. `scripts/tests/test-tiers.test.js` (and `npm run check:test-tiers`) reject an entry that is duplicated, is not a test file, or no longer exists, so a rename cannot leave a stale entry that quietly moves a test into the fast tier.

To move a file, add or remove its path in the list. Keep the list sorted.

## Which tier a run uses

Tiering is **opt-in**. Only the test group jobs (`test-<node>-<group>`) of `.github/workflows/test.yml` set `ENSEMBLE_CI_TIERING=1`; the jest configs (`jest.config.js`, `packages/development/jest.config.js`) then call `resolveTier` in `scripts/lib/test-tiers.js`. The tiering opt-in is job-level `env`, not a step command, so the group jobs and the local run agree. Without the opt-in the answer is `full`, so `release-gate`, `release` and local `npm test` run everything. `node scripts/ci-test-tier.js` prints the answer for the current environment.

With the opt-in the answer is `full` unless **all** of these hold:

1. the event is `pull_request`;
2. the changed files (`git diff origin/<base>...HEAD`) are known and not empty;
3. every changed file is on the inert list (below) and none is an integration test.

Anything that cannot be decided (no base ref, a failed `git diff`, an unknown event, an exception) is `full`. `ENSEMBLE_TEST_TIER=fast` is an explicit local request for the fast tier.

The fast tier is the exception. A pull request runs it only when **every** changed file is on the inert list (`INERT_PATHS` in `scripts/lib/test-tiers.js`): images and other assets (`png`, `jpg`, `gif`, `svg`, `ico`, `webp`), `LICENSE` and `.editorconfig`. Anything else (docs, skill, command, agent and hook sources, generated Pi, Codex and OpenCode output, config, `packages/development/lib/`, `scripts/`, workflows, build files, test files) runs the full suite, because the integration tests read files nobody listed. Three review rounds on #667 (issues #668, #669, #670) kept finding another one, so the rule is an inert list and not an allow-list of dependencies. `scripts/tests/test-tiers.test.js` refuses an inert pattern that matches a file an integration test names.

To make more PRs fast, add a path to `INERT_PATHS` after checking that no integration test reads it. That is a maintainer's call: it trades CI time for the chance that a regression shows only on the push to `dev`.

A PR that changes an integration test file also runs the full suite.

## Where each tier runs

| Run | Tier |
|---|---|
| `test (22)`, `test (24)` (aggregates of the group jobs) on a pull request whose every file is on the inert list | fast (the three engine entry evals are left out by `jest.config.js`; the step still runs and succeeds) |
| `test (22)`, `test (24)` on a pull request that touches any other file | full |
| `test (22)`, `test (24)` on every push to `dev` and `main` | full |
| `release-gate` (the `dev` to `main` PR) and `release` (before a GitHub Release is created) | full: they run `npm test` and never opt in |
| `test-no-kata` | unchanged: the kata-guarded test files |

## What this does not cover

A PR whose files are all on the inert list is rare by design. A docs-only or skill-prose-only PR runs the full suite.

## Test groups (br-259kp.2)

The required `test (22)` and `test (24)` checks are an aggregate. The tests run in six concurrent jobs, `test-<node>-<group>`, one per Node version and group in `scripts/test-groups.json` (`development`, `guards`, `other`); the `other` group also runs the three deterministic engine entry evals. Each job runs `node scripts/run-test-group.js <group>`, which is `npm run test --workspace=<w> ...` for that group's workspaces: the same `npm test` command narrowed to a subset. The `test` job (same id and matrix as before) `needs` all six, runs `if: always()`, and its single step fails unless every group job of its own Node version succeeded, so a failed, cancelled or skipped group is a red `test (NN)`.

`scripts/tests/test-groups.test.js` fails when a workspace with a `test` script is in no group or in two, when a listed workspace no longer exists, or when a group has no job in the workflow. Groups are workspace-level: the `development` workspace is about two thirds of the serial time and is the critical path; splitting it further needs `jest --shard` inside that workspace. Measure locally with `node scripts/bench-test-groups.js`; it is not a hosted-CI measurement.

The group jobs are written out (no matrix, no `name:`) because hosted-CI reuse in the local gate derives the name of every job a required job needs from its id.

## Local CI gate

The required job keeps its name (`test (22)`, `test (24)`) but is now one aggregate step, recorded in `.ensemble/local-ci.yaml` under `excluded_steps`; the local `test` and `engine-entry-evals` steps run what the group jobs run. Hosted-reuse acceptance also requires every group job it `needs` to be green (`packages/development/tests/local-ci-hosted-config.test.js`). On the fast tier jest runs fewer files (the evals step finds none to run and passes).
