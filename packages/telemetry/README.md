# ensemble-telemetry

Local, opt-in usage telemetry: which Ensemble commands, skills and agents do you actually use?

## Enable

Off by default. Opt in with `ENSEMBLE_TELEMETRY=1` or create `.ensemble/telemetry/enabled` in your project.

## What is recorded

One line per use in `.ensemble/telemetry/usage.jsonl`: `{ts, session_id, kind, name, outcome}`, where `outcome` is `ok` or `error`. A failed skill or agent call (`PostToolUseFailure`) records only those five fields: never the error message, and never prompt text, tool inputs/outputs, tokens, or paths. Rows written before `outcome` existed are read as `ok`. Nothing leaves your machine; delete the file anytime.

## Report

```bash
node bin/ensemble-stats.js            # usage ranking
node bin/ensemble-stats.js --inventory --repo <ensemble-root>   # plus zero-use components
node bin/ensemble-stats.js --json
```

## Health

```bash
node bin/ensemble-stats.js --health                       # failure rate and unused skills/agents
node bin/ensemble-stats.js --health --unused-days 30      # change the unused window (default 90)
node bin/ensemble-stats.js --health --inventory --repo <ensemble-root>   # plus never-used skills/agents
node bin/ensemble-stats.js --health --json
```

`--health` adds to the normal report. For each skill and agent it shows errors, uses and the failure rate (worst first), then the skills and agents whose last recorded use is more than `--unused-days` days ago. With `--inventory` it also lists inventory components that were never recorded. Use it as evidence when pruning: a component is only "unused" for the period telemetry has been on (the report prints the date of the earliest row). A user interrupt is not recorded as a failure.
