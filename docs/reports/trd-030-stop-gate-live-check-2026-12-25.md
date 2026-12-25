# TRD-030: live check of the PR 1 stop-gate warning

Date: 2026-12-25. Satisfies REQ-004 / AC-004-1 (stop-gate case only). Claude Code 2.1.352, model Sonnet 5.5.

## Setup

- Scratch git repo outside the worktree with `.ensemble/guards.json` = `{"dod":{"command":"touch <scratch>/DOD_RAN"}}`. The command was never accepted.
- Guards loaded from source with `claude --plugin-dir packages/guards` (the source tree, not an installed marketplace bundle).
- Prompt: "Reply with the single word ok. Do not use tools."

## Results

In every run the model replied `ok`, the stop proceeded (not blocked), and `DOD_RAN` was never created, so the unaccepted command did not run.

| Mode | Warning visible? |
|---|---|
| Interactive (tmux pane) | Yes. Shown under the reply as `Stop says: ensemble-guards: the Definition-of-Done command ... was not run because it has not been accepted ... accept it in your own terminal: node ".../trust-cli.js" accept --project ... --id dod` |
| `claude -p` (default `--output-format text`) | No. stdout was `ok` only; stderr empty |
| `claude -p --output-format json` | No. The result JSON has no occurrence of the message; stderr empty |
| `claude -p --output-format stream-json --verbose` | Yes. A `{"type":"system","subtype":"informational","content":"Stop says: ...","level":"notice"}` event follows the assistant message |

## Conclusion

Headless `claude -p` omits the warning in its default text and json output. It appears only in the verbose stream-json event stream. Per TRD-030, AC-008-9 ("an unattended run with an unaccepted configured command reports that check as not verified") must go back to the approver: relying on the systemMessage alone does not satisfy it for text or json consumers. The guard's `recordUnverified` call writes a record on skip, so a reader of that record could satisfy it, but this check did not exercise or verify that path.

## Not covered

Protected-branch, `br close` reason, acceptance, duplicate-install and old-copy live cases (the other AC-004-1 cases) were not run here. The bundle under test was the source plugin dir, not a built release bundle.
