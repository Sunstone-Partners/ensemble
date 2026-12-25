# TRD-015: live verification of the edit hook and the development-only trust-self-accept rule

Date: 2026-12-25. Targets REQ-004 / AC-004-3 for edit checks. Status: **held, no live session has been run for this feature.**

## What was verified without a live session

These are hook-process tests with real PostToolUse and PreToolUse payload shapes. They are not live evidence.

| Case | Where | Result |
|---|---|---|
| `ensemble-development` alone: `trust-cli ... accept`, `ensemble trust accept`, a shell write to `trusted-hooks.json`, `Write`/`Edit` of the store are blocked (exit 2, `[trust-self-accept]`), also with `ENSEMBLE_GUARDS=0` | `packages/development/tests/hooks-registration.test.js` | Pass |
| Edit hook reports an accepted check on the edited file; a second registration for the same tool use stays silent | same | Pass |
| `ensemble-full` copy with symlinks dereferenced: the PostToolUse path resolves and reports | `packages/full/tests/post-edit-bundle.test.js` | Pass |

## Not run, and why

| Case | Why | Effect on release |
|---|---|---|
| Interactive Claude Code session (tmux) with a configured check: edit a file, observe the diagnostic reach the agent | This work was done by a headless worker. A check only runs after the user accepts its command, which writes the user's real `~/.ensemble/trusted-hooks.json`; the guard rule blocks an agent from doing that, and the session's permission check declined the scratch setup | Held: no live evidence |
| Headless `claude -p` session with a configured check | Same acceptance step | Held |

## How to record the run

1. In a scratch git repo, add `.ensemble/checks.json` with one check whose command prints `a.js:2:1: probe` and exits 1.
2. In your own terminal, accept it: `node packages/guards/lib/trust-cli.js accept --project <repo> --id check:<name>`.
3. Start an interactive session with `claude --plugin-dir packages/development` (then again with `packages/full`), ask it to edit `a.js` line 2, and note whether the diagnostic reaches the agent in the same turn.
4. Add the result rows above, with the Claude Code version.

The edit-check feature must not be released until a passing interactive run is recorded here.
