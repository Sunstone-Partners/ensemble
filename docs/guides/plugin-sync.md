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
ensemble plugin sync --branch main --remote upstream
```

## What it does and refuses

It fetches the branch, fast-forwards the checkout's own HEAD when it can, and records the synced
commit in the checkout's git directory (`ensemble-plugin-sync.json`), so a linked worktree keeps its
own record. It never overwrites uncommitted tracked changes and never moves a checkout that has
diverged from upstream. It sends nothing to any session.

| `status` | Meaning |
|---|---|
| `SYNCED` | Moved forward; `actions` and the flags below say what the sessions need. |
| `UNCHANGED` | Nothing new since the last sync. |
| `BASELINE` | First run for this checkout: the current commit was recorded; nothing to do. |
| `BEHIND` | `--check` only: upstream has newer commits. |
| `DIRTY`, `DIVERGED` | Not moved. A person decides. |
| `FETCH_FAILED`, `MERGE_FAILED`, `NOT_A_CHECKOUT` | Nothing changed; `note` names the cause. |

## What a change asks of a session

`actions` lists slash commands to type into a Claude Code session; an orchestrator can send them to
an idle seat.

| Changed path | Result |
|---|---|
| `SKILL.md` text | `/reload-plugins` |
| a skill added, removed or renamed | `/reload-plugins` and `/reload-skills`; a rename also sets `restartClaude` |
| a skill's `name:` field | `restartClaude` |
| `agents/`, `commands/`, `hooks/`, `output-styles/`, `.claude-plugin/` | `/reload-plugins` |
| anything under `packages/codex/` | `restartCodex` (Codex reads its files at session start) |
| a `package.json` or lockfile | `installDependencies` (an in-place plugin's dependencies are not installed for it) |
| `lib/`, `bin/`, `scripts/`, tests, docs | nothing: those files are read when used |

Reloading is the caller's job. A session that is mid-turn should be left alone and retried.
