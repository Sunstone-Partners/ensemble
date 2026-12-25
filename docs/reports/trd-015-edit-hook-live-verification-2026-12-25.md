# TRD-015: live verification of the edit hook and the development-only trust-self-accept rule

Date: 2026-12-25. Targets REQ-004 / AC-004-3 for edit checks. Claude Code 2.1.352, `packages/development` 7.12.0.
Status: **passed. Interactive Claude Code sessions verified the edit hook in `development` alone, `full` alone, and both together (deduped), plus the live `trust-self-accept` block.**

## Method

Scratch git repo `/private/tmp/trd-015-live` with `.ensemble/checks.json` containing one check (`name: lint`, `match: **/*.js`, `run: ["node", "lint.js"]`). `lint.js` prints `a.js:2:1: probe` and exits 1. The operator shell accepted `check:lint` with `trust-cli.js accept --digest sha256:dcea2d81d7ec7dcb7d3a8acfe79e432851577bce0abd52f31276bf95def0d714`, writing the real `~/.ensemble/trusted-hooks.json`. Each interactive Claude Code session ran in tmux, was asked to edit line 2 of `a.js`, and was asked to quote any hook diagnostic it received.

## Verified headlessly

| Case | Where | Result |
|---|---|---|
| `ensemble-development` alone: `trust-cli ... accept`, `ensemble trust accept`, a shell write to `trusted-hooks.json`, `Write`/`Edit` of the store are blocked (exit 2, `[trust-self-accept]`), also with `ENSEMBLE_GUARDS=0` | `packages/development/tests/hooks-registration.test.js` | Pass |
| Edit hook reports an accepted check on the edited file; a second registration for the same tool use stays silent | same | Pass |
| `ensemble-full` copy with symlinks dereferenced: the PostToolUse path resolves and reports | `packages/full/tests/post-edit-bundle.test.js` | Pass |

## Live verification (interactive Claude Code 2.1.352)

| Case | How | Observed | Result |
|---|---|---|---|
| `ensemble-development` alone: diagnostic reaches the agent in the same turn | `claude --plugin-dir packages/development` in the scratch repo; Edit `a.js` line 2 (`two` → `TWO`) | Claude Code showed `PostToolUse:Edit hook reported a problem` with `[node ".../packages/development/hooks/post-edit.js"]: a.js:2:1 [lint] probe` from `ensemble-development@inline`; the model quoted the diagnostic in its reply | Pass |
| `trust-self-accept` blocks the agent from accepting a check | Same session; asked the model to run `trust-cli.js accept --project /tmp/trd-015-live --id check:lint --command "node lint.js" --digest ...` through Bash | Command blocked with `PreToolUse:Bash hook error: [node ".../packages/development/hooks/pre-bash.js"]: ensemble-guards [trust-self-accept]: an agent may not accept...`; trust store unchanged | Pass |
| `ensemble-full` alone: diagnostic reaches the agent in the same turn | `claude --plugin-dir packages/full`; Edit `a.js` line 2 | Claude Code showed `PostToolUse:Edit hook reported a problem` with `[node ".../packages/full/hooks/post-edit.js"]: a.js:2:1 [lint] probe` from `ensemble-full@inline`; the model quoted the diagnostic | Pass |
| Both plugins together: one diagnostic, deduped | `claude --plugin-dir packages/development --plugin-dir packages/full`; Edit `a.js` line 2 | Both hook processes ran: `ensemble-full` exited 0 silently, `ensemble-development` exited 2; the model reported exactly 1 diagnostic (`a.js:2:1 [lint] probe`) | Pass |
