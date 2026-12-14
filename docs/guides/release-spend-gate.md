# Release spend gate

`scripts/release-spend-gate.js` compares two JSON reports without contacting a model provider. Each report may contain `totalCostUsd` and a `modelUsage` map whose entries contain `costUSD`, `inputTokens`, and `outputTokens`.

The default noise floor is the greater of `$1.00` and 5% of the previous release total. An increase above that floor emits `approval_required=true`; the release workflow routes that result to the `release-spend-approval` GitHub environment. A decrease or an increase within the floor does not require approval.

The reusable `.github/workflows/release-spend.yml` is required by both `release.yml` (tag releases) and `release-gate.yml` (the dev-to-main release PR). The paid loop runs only in the release-PR workflow, with a default `$25` cap, and the tag workflow downloads that completed report instead of running a second paid eval. It runs before the release job, so an increase holds at the `release-spend-approval` environment. The manually dispatched form accepts the same report inputs. Set `run_paid_eval` only when the operator has approved the spend. The loop uses `CLAUDE_CODE_OAUTH_TOKEN` from GitHub Actions secrets; the token is passed to the process but never written to a report or repository file. `EVALS_CLAUDE_BIN` may point to a wrapper that records usage JSONL, as in the local measurement workflow.

Keep the previous release aggregate as `evals/baselines/release-spend.json`, and upload the current aggregate as the workflow's `current_report`. This keeps comparisons repeatable across releases and avoids rerunning a baseline arm merely to compare a new version.

Repository configuration required before enabling the release workflows: add the `CLAUDE_CODE_OAUTH_TOKEN` Actions secret, and create the `release-spend-approval` environment with one or more required reviewers. The environment is only reached when the comparator reports an above-threshold increase.

Offline checks:

```sh
node --test scripts/tests/release-spend-gate.test.js
node scripts/release-spend-gate.js --baseline evals/baselines/release-spend.json --current evals/results/release-spend.json
```
