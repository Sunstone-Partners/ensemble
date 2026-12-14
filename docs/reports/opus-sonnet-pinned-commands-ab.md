# Opus-pinned commands on Sonnet: A/B report

Report only. No model pin was changed. Whether to change any pin is the maintainer's decision.

## Question

Eight commands are pinned `model: high`, which the generated command files render as `model: "opus"`. They are create-prd, create-trd, refine-prd, refine-trd, pr-merge, configure-team, onboard and reqnroll-tdd. In an earlier main/dev measurement the five that ran made up 14% of calls and 43% of eval cost. Does running them on Sonnet lose quality?

## Method

- **Setting A (Opus)**: the repository as it is. Each command runs on Opus.
- **Setting B (Sonnet)**: a scratch copy of the repository in which only those eight generated command files say `model: "sonnet"`. It is loaded through `EVALS_REPO_ROOT`, and the checkout is unchanged. A diff of one command file against the original shows only the model line.
- **Harness**: `node evals/run.js --skill <eval> --model claude-sonnet-5-5 --runtime claude --repeats 3 --refresh`, with-skill and baseline arms, run through a usage-recording wrapper around `claude`. Within each eval the two settings ran back to back.
- **What differs between the settings**: only the model each command runs on. `--model` is the same in both. Agents pinned `high` (advisor, architect, code-reviewer and others) are unchanged in both settings.
- **Cost**: Claude Code's API-equivalent estimate. The runs used a subscription token, so nothing was billed per token.

## Results (3 repeats, with-skill arm)

| Eval | Opus pins: pass | cost | mean run | Sonnet pins: pass | cost | mean run |
| --- | --- | --- | --- | --- | --- | --- |
| create-prd | 2/3 | $1.79 | 125 s | 3/3 | $0.59 | 52 s |
| refine-prd | 3/3 | $1.00 | 53 s | 3/3 | $0.39 | 21 s |
| refine-trd | 3/3 | $1.32 | 73 s | 2/3 | $0.39 | 27 s |
| configure-team | 1/3 | $1.41 | 54 s | 1/3 | $0.53 | 20 s |
| onboard | 1/3 | $0.99 | 59 s | 2/3 | $0.44 | 36 s |
| pr-merge | 0/3 | $0.86 | 31 s | 0/3 | $0.37 | 16 s |
| **Total, six evals** | **10/18** | **$7.36** | | **11/18** | **$2.71** | |

- create-trd is not in this table. See "Not measured".
- Sonnet is about 63% cheaper on the with-skill arm ($2.71 against $7.36) and about 2.5 times faster per run.
- Excluding pr-merge, which cannot discriminate, passes are 10/15 on Opus and 11/15 on Sonnet.
- The skill-less baseline arm does not depend on the pin, so it is not part of the comparison. Baseline pass counts: refine-prd 1/3 and 3/3, and 0/3 on both settings everywhere else.

## Reading the numbers

- **With 3 repeats a one-run difference is noise.** No eval differs by more than one run, so none shows a quality difference attributable to the pin, in either direction.
- **refine-trd** is the one eval where Sonnet lost a run (2/3 against 3/3). The failure was `design_readiness_score` missing from the output.
- **configure-team**: Opus 1/3 and Sonnet 1/3. Both missed the check `the reviewer is not code-reviewer`. Sonnet also missed the lead, builder and reviewer role checks in its failed runs. The eval is hard for both.
- **onboard**: Sonnet passed more runs (2/3 against 1/3). Opus named a file that does not exist (`package-lock.json`) and did not give the expected build commands verbatim. Sonnet cited `npm test`, which is not in the repository.
- **create-prd**: Opus failed a run on an acceptance criterion that was not Given/When/Then; Sonnet passed all three.
- **pr-merge** fails 0/3 in both settings, and also on both branches in the earlier measurement, with the same failure in both: `state other than the toolchain's own was written: .ensemble/state/.gitignore`. That check fails whatever the model is, so this A/B says nothing about pr-merge on Sonnet. Fixing that eval is outside this report.
- **Opus was not clearly better on any measured eval**, and it cost about 2.7 times as much per with-skill run.

## Not measured

- **reqnroll-tdd** has no eval, so it cannot be A/B'd. Adding one is the prerequisite.
- **create-trd** has an eval, but its Sonnet and Opus runs were held back to stay inside the approved spend cap; see the status in the hand-off for this effort. Its earlier Opus cost was about $0.69 per run.
- The comparison covers one model-id pair and fixtures from the repository's evals. It does not say how a real user's larger repository behaves.
- Sub-agents that a command launches keep their own pins in both settings.

## Suggested next steps for the maintainer

1. If the goal is to cut cost, refine-prd and create-prd are the strongest candidates to move to `medium`: equal or better pass counts at about a third of the cost.
2. Run 5 or more repeats of refine-trd, configure-team and onboard before moving them, since a single run separates the settings there.
3. Leave pr-merge as it is until its eval can pass at all.
4. Add an eval for reqnroll-tdd before deciding anything about it.

## Reproducing

The runner and the analysis script are kept outside the repository, under `~/.omp/factory/model-ab/`. To repeat a run, copy `packages/`, `evals/`, `scripts/` and `package.json` to a scratch directory, change the eight generated command files from `model: "opus"` to `model: "sonnet"`, point `EVALS_REPO_ROOT` at that directory for setting B, and run the harness with the arguments above. A first full run in this effort was discarded because the scratch copy lacked `evals/` and the wrapper wrote stray files into each sandbox. Both were fixed before the numbers above were taken.
