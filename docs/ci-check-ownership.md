# Which check runs where, and who owns it

Bead br-259kp.3. This page says which local and hosted commands overlap, which run is the authoritative one, and the one local rerun that is skipped.

## Ownership

Hosted CI is the authoritative, required check for a pull request. Nothing below disables, narrows or conditions a hosted job. The local runs exist to find a failure before the push, not to replace hosted CI.

| Check | `npm run ci:local` step | Local CI gate (`.ensemble/local-ci.yaml`) | Hosted job (required unless noted) | Owner of the verdict |
|---|---|---|---|---|
| Install | `install` | `install` | `test (22)`, `test (24)`, `validate` | hosted |
| Build-script tests | `scripts-tests` | `scripts-tests` | `validate` | hosted |
| Manifest, version and model-id validation | `validate` | `validate` | `validate` | hosted |
| Generated markdown validation | `generate-validate` | `generate-validate` | `validate` | hosted |
| Generated output has no drift | `generated-drift` | `generated-drift` | `generate`, `drift` | hosted |
| Workspace test suites | `test` | `test` | `test (22)`, `test (24)` (tiered, see [CI test tiers](ci-test-tiers.md)), plus the group jobs `test-<node>-<group>` they aggregate (the `development` group runs five shards per Node version) | hosted |
| Engine entry evals, kata-absent leg, lint, CodeQL, secrets | none | the gate runs the engine entry evals | `test` job step, `test-no-kata`, `runner / *`, `CodeQL`, `gitleaks` | hosted |

`ci:local` and the gate reproduce the committed head in a clean clone. They never read hosted results and hosted CI never reads them.

## The one local rerun that is skipped

Running `ci:local` again on the same commit repeats work that already passed: a push that was rejected and retried, a message-only `git commit --amend`, a rebase that changes no content. `ci:local` records each step that PASSED, keyed by the committed tree (`HEAD^{tree}`), the Node major (or the `--node` request), the step name and the exact command, in `~/.ensemble/ci-local-passes.json` (override with `ENSEMBLE_CI_LOCAL_PASSES`). A step with a matching record is printed as `SKIPPED` with the reason and left out; `install` is kept while any other step runs, because every step needs the clean clone's `node_modules`.

What always runs:

- any step whose tree, Node, or command changed, which includes every real edit;
- any step that failed last time (failures are never recorded);
- every step under `npm run ci:local -- --rerun`;
- every hosted job, always.

Anything unreadable in the record means nothing is known to have passed, so everything runs. A step that passed is trusted to pass again on identical input; a flaky step that passed once is the cost, and `--rerun` is the answer.

## Before pushing an ordinary change

1. Run the focused regression tests for what you changed (`npx jest <path>`), and `npm run validate` for repository-wide rules (it chains plugin and marketplace validation, the test-tier check, version sync, model-id and provider-reference lint, taxonomy coverage, the generated contract docs, and skill validation).
2. Run `npm run ci:local` when you want clean-clone parity. Steps that already passed on this exact commit are skipped.
3. Push. Hosted CI runs everything and decides.
