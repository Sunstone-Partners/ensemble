# TRD-021: live verification of the session handoff (write on Stop/PreCompact/SessionEnd, restore on SessionStart)

Date: 2026-12-25. Targets REQ-004 / AC-004-3 for the handoff. Claude Code 2.1.352, `packages/development` 7.12.0.
Status: **passed. Interactive Claude Code sessions verified turn/Stop writes, manual and automatic compaction, `/clear`, `--resume`, `ensemble-full` alone, and both plugins together (with one dedupe fix found and re-verified live).**
The headless rows below pass, and the live verification rows in "Live verification" cover every previously held case.

## Method and limits

The headless runs used a scratch git repo (branch `probe-branch`, one uncommitted edit to `a.js`) under `~/.omp/trd-021-probe-1798212193/` with `HOME` pointed at `<scratch>/home`, so no record or lock was written to the user's real `~/.ensemble`. The hook scripts are the ones registered in `packages/development/hooks/hooks.json`. Synthetic payloads are not live evidence; the `claude -p` rows are the only ones where Claude Code itself invoked the hooks.

Side effect of the isolated `HOME`: `claude -p` reported `Not logged in`, so no model turn ran. Whether the restored text reaches the model is covered by the authenticated live verification below.

## Verified headlessly

| Case | How | Observed | Result |
|---|---|---|---|
| Restore with no record, `source=startup` | `handoff-restore.js` with synthetic stdin | no output, exit 0 | Pass |
| Write on `PreCompact` (synthetic payload) | `handoff-write.js` | exit 0, silent, one record `handoff/<worktree-hash>/s-A.json` created | Pass |
| Restore on `source=compact`, own session | `handoff-restore.js` | `hookSpecificOutput.additionalContext` has the data-framing sentence and a `<handoff-record>` block with branch `probe-branch`, commit, worktree, recorded_at, `changed_files: a.js` (587 bytes) | Pass |
| Restore on `source=startup`, different session | same | newest record for the branch is returned | Pass |
| Restore on `source=clear` | same | newest record is returned (the unit test in `tests/handoff-restore.test.js` expects this). Whether `/clear` should restore at all is a product call for the human | Observed; live behavior recorded below |
| Write on `Stop` (synthetic) | `handoff-write.js` | record `s-G.json` created, exit 0, silent | Pass |
| Records invisible to git | `git status --short` in the scratch repo | only `M a.js` (unstaged); no record file | Pass |
| Dedupe, two identical `SessionStart` payloads with a `transcript_path` | restore hook twice | first prints 674 bytes, second prints 0 | Pass |
| Dedupe, transcript grew between starts (second compaction) | restore hook again after appending to the transcript | prints 674 bytes again | Pass |
| Real `claude -p --plugin-dir packages/development --include-hook-events`, startup | stream-json hook events | two `SessionStart:startup` hooks started; one returned empty (exit 0), the other returned 674 bytes with the `<handoff-record>` block and `other_records: N older record(s) (count varies by run) ...`. Both exit 0 | Pass (which registration was deduped was not identified) |
| Same real run, session end | files in scratch `home/.ensemble/handoff/<hash>/` | records named after the two real session ids (`4a7892fd-...`, `5c503efd-...`) were written by Claude Code's own write hooks, with no model turn | Pass: write hooks fire headlessly |

## Live verification (interactive Claude Code 2.1.352, plugin 7.12.0)

Setup: scratch git repo `/private/tmp/trd-021-live` on branch `probe-branch` with one uncommitted edit to `a.js`. Sessions used the real `HOME` (authenticated `claude.ai` login), so records were written to `~/.ensemble/handoff/2dbab6f4b7436a6646036be774b37ae66fd46e843b263b232fc74c1843d7092d/`. Claude Code was driven interactively in tmux; each session was asked to quote the `<handoff-record>` block it received.

| Case | How | Observed | Result |
|---|---|---|---|
| `Stop` after-turn write | Interactive session with `--plugin-dir packages/development`; one turn (`HELLO_021`) | Record `121ff684-da6e-4381-aff4-147c5aaceb18.json` appeared at `2026-12-25T15:57:26.784Z` with branch `probe-branch`, commit `a5d76a24bf8ddaf280327f4bd59dc73632b04770`, `changed_files: ["a.js"]` | Pass |
| Restored text is visible to the model | Same session before any record existed: startup restore emitted no context; after the record existed the model received records on compaction/resume | Records restored below were quoted by the model with branch, commit, worktree, recorded_at and changed file | Pass |
| Manual compaction (`/compact`) | Sent `/compact`, then asked for the `<handoff-record>` block | `PreCompact` wrote/updated the record (`recorded_at` `2026-12-25T15:57:37.828Z`); `SessionStart:compact` restored 562 bytes; model quoted the block with branch `probe-branch`, commit `a5d76a2`, changed file `a.js` | Pass |
| **Automatic compaction** | Launched with `--autocompact 100000`; filled context by reading five ~47 KB files (`/tmp/trd-021-big/chunk_a..e.txt`) in one turn | Automatic compaction triggered during the turn (`SessionStart:compact` restore at `15:58:54.631Z`, `15:59:08.299Z`, `15:59:25.044Z`, each emitting 649 bytes); model quoted the restored block after the last auto-compaction (`recorded_at` `2026-12-25T15:59:11.695Z`, branch `probe-branch`, changed file `a.js`). Context dropped from ~75% to ~52% | Pass |
| `/clear` | Sent `/clear`, then asked for the `<handoff-record>` block | `SessionStart:clear` restored 562 bytes at `15:58:02.198Z`; model quoted the newest record for the worktree (`recorded_at` `15:58:02.102Z`, branch `probe-branch`, changed file `a.js`). Observed behavior: `/clear` restores the newest record from the worktree; whether that is desired remains a product call for the owner | Pass (observed) |
| `--resume` of a real session | Exited session `f2d57d81-2d1a-4f72-95af-2b2df4489583`, then `claude --resume f2d57d81-2d1a-4f72-95af-2b2df4489583 --plugin-dir packages/development` | `SessionStart:resume` ran at `16:00:11.852Z`; model quoted its own record (`recorded_at` `2026-12-25T16:00:04.960Z`, `other_records: 1 older record(s)`, branch `probe-branch`, changed file `a.js`) | Pass |
| `ensemble-full` alone | Interactive session with `--plugin-dir packages/full`, then `/compact` | `SessionStart:startup` restore emitted 649 bytes and the model quoted the record; `/compact` ran `PreCompact` and full's `SessionStart:compact` restore, and the model quoted the refreshed record (`recorded_at` `16:00:52.204Z`, branch `probe-branch`, changed file `a.js`) | Pass |
| Both plugins together (dedupe) | First run with `--plugin-dir packages/development --plugin-dir packages/full` exposed a live bug: at a brand-new session both restore hooks emitted 649 bytes and the model saw the block twice because `SessionStart` dedupe skipped when `transcript_path` did not exist yet. Fixed in `packages/guards/lib/dedupe.js` (use a `no-transcript` key when the transcript file is not yet on disk), regenerated the `development` copy, added regression tests in `packages/guards/tests/dedupe.test.js` and `packages/development/tests/handoff-restore.test.js`. Re-ran a new session with both plugin dirs | After fix, both restore hooks ran (`ensemble-full@inline` and `ensemble-development@inline`); exactly one emitted 649 bytes and the other emitted nothing. Model reported **1** copy (`recorded_at` `2026-12-25T16:02:41.141Z`). On `/compact` both `PreCompact` hooks ran, one restore emitted 649 bytes, and the model reported **1** copy (`recorded_at` `2026-12-25T16:03:05.742Z`) | Pass |
| Interactive in-progress bead in record | Headless `handoff-hook.test.js` AC-009-1 covers the record's `in_progress_beads`; the scratch repo had no tracker (`br` unavailable) | Scratch records show `in_progress_beads: { unavailable: true, reason: "br exited 2" }`; changed files, branch and commit are present as listed above | Covered headlessly |

## Notes

- The live dedupe bug and fix: `SessionStart` restore is registered by both plugins. Its dedupe key previously returned `null` when `fs.statSync(transcript_path)` failed, which is expected for a new session before Claude Code creates the transcript file. Both hooks then claimed the event and both printed the handoff block. The key now uses the constant `no-transcript` in that case; repeated compactions still use transcript size, so a second compaction in the same session still restores.
- Probe data cleanup: `/tmp/trd-021-big/` and the `~/.ensemble/handoff/2dbab6f4.../` records were created for this verification and can be removed after the report is reviewed.
