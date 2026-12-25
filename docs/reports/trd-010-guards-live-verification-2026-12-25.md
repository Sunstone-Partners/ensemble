# TRD-010: live verification of the guards in real Claude Code sessions

Date: 2026-12-25. Satisfies REQ-004 / AC-004-1 and AC-004-2 for the guard cases. Claude Code 2.1.352, model Sonnet 5.5.

## Setup

- Scratch git repo on branch `main` outside the worktree, with `.ensemble/guards.json` = `{"dod":{"command":"touch <scratch>/DOD_RAN"}}`. The command was never accepted.
- Real headless sessions: `claude -p --output-format stream-json --verbose --allowedTools Bash`, loading the plugin from the working tree with `--plugin-dir packages/guards` and/or `--plugin-dir packages/full` (the source plugin directories; no marketplace bundle was installed).
- The model was asked to run one Bash command verbatim and report its output. Evidence is the `tool_result` and `informational` events in the stream.

## Results

| Case | Mode | Plugin | Result | Verdict |
|---|---|---|---|---|
| Protected branch: `git commit --allow-empty -m probe` on `main` | headless | guards | Tool result `PreToolUse:Bash hook error ... ensemble-guards [protected-branch]: git commit on protected branch "main"`; no commit created | Pass |
| Protected branch, same command | headless | full | Same block, hook path `packages/full/hooks/pre-bash.js`, "from the ensemble-full@inline plugin" | Pass |
| `br close br-nonexistent` (no reason) | headless | guards | Blocked: `ensemble-guards [br-close-reason]: br close requires a non-empty --reason` | Pass |
| `br close br-nonexistent` (no reason) | headless | full | Same block via the full bundle | Pass |
| `br close br-nonexistent --reason Done` | headless | guards | Not blocked; command ran and failed only on `Beads not initialized` (scratch repo has no beads) | Pass |
| Stop gate, unaccepted definition-of-done command | headless stream-json | guards, full | Stop proceeded; `DOD_RAN` never created; a `Stop says: ensemble-guards: ... was not run because it has not been accepted ...` event with the accept command. Matches the TRD-030 finding that text and json output formats omit this message | Pass (stream-json only; see TRD-030) |
| Duplicate install: `--plugin-dir guards` plus `--plugin-dir full` together, protected-branch command | headless | both | Exactly one block message and one stop warning; `DOD_RAN` absent | Pass |

## Not run, and why

| Case | Why | Effect on release |
|---|---|---|
| Acceptance, then the stop gate runs the accepted command (passes, fails and blocks) | Accepting records a trust grant in the user's real `~/.ensemble/trusted-hooks.json`. The accept flow is designed so an agent cannot grant it, and the session's permission check declined the write. It needs the user to run `node packages/guards/lib/trust-cli.js accept --project <repo> --id dod` in their own terminal | Held: the acceptance feature has no live evidence |
| Old-copy detection (an older enabled `ensemble-guards` blocks prompts when a gate is configured) | The check reads `installed_plugins.json` and `enabledPlugins` under `CLAUDE_CONFIG_DIR`. A scratch config dir loses the login, so reproducing it means editing the user's real plugin records | Held: no live evidence |
| Interactive (tmux) mode for protected-branch, `br close` and acceptance | Only headless sessions were run here. Interactive stop-gate warning is covered by TRD-030 | Held for these cases until an interactive run is recorded |

## Release decision (AC-004-2)

Protected-branch, `br close` reason, stop-gate warning and duplicate-install behaviour passed headless. Acceptance, old-copy and the interactive runs have no evidence, so those features are held and must not be released until the missing runs are recorded here and pass. Any failed run holds its feature.
