# Keeping a plugin checkout current

`ensemble plugin sync` keeps a checkout that sessions read in place on the latest `dev`, and says
what the running sessions must do about what changed. It needs no release: nothing is published,
and no version field is read.

## When to use it

A Claude Code local marketplace (`/plugin marketplace add <checkout>`) and a linked Codex install
(`npm run install:codex -- <project> --link`) both read the checkout directly. Merging to `dev`
changes nothing in them until the checkout itself moves. Run the command in that checkout (or pass
`--project-root`), from cron, a session preflight, or an orchestrator's periodic wake.

```bash
ensemble plugin sync --json          # fetch origin dev, fast-forward, report
ensemble plugin sync --check --json  # report only: moves nothing, records nothing
ensemble plugin sync --hold --json   # move and report, but do not record the new commit yet
ensemble plugin sync --ack --json    # record the checkout's commit as synced (after acting on a --hold report)
ensemble plugin sync --branch main --remote upstream
```

On Pi, `/ensemble-plugin-sync` (add `check` to only look) runs the same command in the repository and prints the reloads and restarts the other runtimes need. It exists wherever the checkout has the verb, and it sends nothing to any session. It holds the sync's record until the result has been shown, then acknowledges it, so a missed message is repeated by the next run.

## What it does and refuses

It fetches the branch, fast-forwards the checkout's own HEAD when it can, and records the synced
commit in the checkout's git directory (`ensemble-plugin-sync.json`), so a linked worktree keeps its
own record. It never overwrites uncommitted tracked changes and never moves a checkout that has
diverged from upstream. It sends nothing to any session.

| `status` | Meaning |
|---|---|
| `SYNCED` | Moved forward (or caught up to a move made earlier); `actions` and the flags below say what the sessions need. The first move of a new checkout is reported too: it is diffed from the commit the checkout started at. |
| `UNCHANGED` | Nothing new since the last sync. |
| `BASELINE` | First run and the checkout is already current: the commit was recorded; nothing to do. |
| `BEHIND` | `--check` only: upstream has newer commits. `actions` and the flags say what a sync would ask for. |
| `ACKED` | `--ack` only: the checkout's current commit was recorded as synced. Fetches and moves nothing. |
| `PENDING` | `--check` only: the checkout is current, but the last recorded sync is older, so a plain run would report changes. |

A plain run records the new commit as soon as it moves, so a second run reports `UNCHANGED`. A caller that must not lose a report if it crashes before acting (an orchestrator sending `/reload-plugins`) runs `--hold` instead, acts on the report, and then runs `--ack`; until it acks, every run reports the same change again. `--ack` cannot be combined with `--check` or `--hold`. It records the commit the checkout is at when it runs, so run it right after acting on the report, before anything else moves the checkout.

A run that could not do its job exits non-zero, with the full report in `error.details`, so a cron job or an orchestrator can tell it from a sync:

| Exit | `status` | Statuses (`error.code`) |
|---|---|---|
| 1 | `REFUSED` | `DIRTY`, `DIVERGED` (not moved; a person decides), `INVALID_REF` (a remote the checkout lacks, or a branch name git refuses), `INVALID_USAGE` (`--ack` with `--check` or `--hold`), `MERGE_FAILED`, `NOT_A_CHECKOUT` |
| 5 | `UNAVAILABLE` | `FETCH_FAILED` (the remote could not be reached, a branch it lacks, or git did not answer within two minutes) |

`--check` reports `DIRTY` and `DIVERGED` exactly as a real run would. `--remote` must name a remote the checkout already has, and `--branch` must be a valid branch name; neither may start with `-`.

## What a change asks of a session

`actions` lists slash commands to type into a Claude Code session; an orchestrator can send them to
an idle seat.

| Changed path | Result |
|---|---|
| `SKILL.md` text | `/reload-plugins` |
| a skill added, removed, renamed or moved out of `skills/` | `/reload-plugins` and `/reload-skills`; a rename also sets `restartClaude` |
| a skill's `name:` field | `restartClaude` |
| `agents/`, `commands/`, `hooks/`, `output-styles/`, `.claude-plugin/`, `.mcp.json`, `.lsp.json`, the root `.claude-plugin/marketplace.json`, or a plugin package deleted | `/reload-plugins` |
| anything under `packages/codex/`, its `package.json` included | `restartCodex` (Codex reads its files at session start) |
| a lockfile (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`), or a `package.json` whose `dependencies`, `peerDependencies` or `optionalDependencies` changed (a version bump alone does not) | `installDependencies` (an in-place plugin's dependencies are not installed for it) |
| `lib/`, `bin/`, `scripts/`, tests, docs | nothing: those files are read when used |

Reloading is the caller's job. A session that is mid-turn should be left alone and retried.
