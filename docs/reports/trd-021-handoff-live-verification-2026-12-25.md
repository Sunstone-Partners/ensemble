# TRD-021: live verification of the session handoff (write on Stop/PreCompact/SessionEnd, restore on SessionStart)

Date: 2026-12-25. Targets REQ-004 / AC-004-3 for the handoff. Claude Code 2.1.352, `packages/development` 7.12.0.
Status: **held. The headless parts below pass, but AC-004-3 requires an interactive session and an automatic compaction, and neither has been run.**
The handoff must not be released until the "Held" rows are recorded here as passing.

## Method and limits

All runs used a scratch git repo (branch `probe-branch`, one uncommitted edit to `a.js`) under `~/.omp/trd-021-probe-1798212193/` with `HOME` pointed at `<scratch>/home`, so no record or lock was written to the user's real `~/.ensemble`. The hook scripts are the ones registered in `packages/development/hooks/hooks.json`. Synthetic payloads are not live evidence; the `claude -p` rows are the only ones where Claude Code itself invoked the hooks.

Side effect of the isolated `HOME`: `claude -p` reported `Not logged in`, so no model turn ran. Whether the restored text reaches the model is therefore not observed (held below).

## Verified headlessly

| Case | How | Observed | Result |
|---|---|---|---|
| Restore with no record, `source=startup` | `handoff-restore.js` with synthetic stdin | no output, exit 0 | Pass |
| Write on `PreCompact` (synthetic payload) | `handoff-write.js` | exit 0, silent, one record `handoff/<worktree-hash>/s-A.json` created | Pass |
| Restore on `source=compact`, own session | `handoff-restore.js` | `hookSpecificOutput.additionalContext` has the data-framing sentence and a `<handoff-record>` block with branch `probe-branch`, commit, worktree, recorded_at, `changed_files: a.js` (587 bytes) | Pass |
| Restore on `source=startup`, different session | same | newest record for the branch is returned | Pass |
| Restore on `source=clear` | same | newest record is returned (the unit test in `tests/handoff-restore.test.js` expects this). Whether `/clear` should restore at all is a product call for the human | Observed, see held |
| Write on `Stop` (synthetic) | `handoff-write.js` | record `s-G.json` created, exit 0, silent | Pass |
| Records invisible to git | `git status --short` in the scratch repo | only `M a.js` (unstaged); no record file | Pass |
| Dedupe, two identical `SessionStart` payloads with a `transcript_path` | restore hook twice | first prints 674 bytes, second prints 0 | Pass |
| Dedupe, transcript grew between starts (second compaction) | restore hook again after appending to the transcript | prints 674 bytes again | Pass |
| Real `claude -p --plugin-dir packages/development --include-hook-events`, startup | stream-json hook events | two `SessionStart:startup` hooks started; one returned empty (exit 0), the other returned 674 bytes with the `<handoff-record>` block and `other_records: N older record(s) (count varies by run) ...`. Both exit 0 | Pass (which registration was deduped was not identified) |
| Same real run, session end | files in scratch `home/.ensemble/handoff/<hash>/` | records named after the two real session ids (`4a7892fd-...`, `5c503efd-...`) were written by Claude Code's own write hooks, with no model turn | Pass: write hooks fire headlessly |

## Held for a human

| Case | Why not run here | Needed for |
|---|---|---|
| Interactive session: restored text is visible to the model | Needs a logged-in session; an isolated `HOME` loses auth, and a real `HOME` would write records and locks into the user's `~/.ensemble` | AC-004-3 (interactive session) |
| Manual compaction (`/compact`) in a live session | Interactive, authenticated | AC-004-3 |
| **Automatic compaction** | Needs a session long enough to hit the context limit | AC-004-3 (explicitly required for the handoff) |
| `Stop` after-turn write after a real model turn | Needs an authenticated turn; the headless run showed writes at session end, the per-turn `Stop` event was not isolated | TRD-017 live check |
| `/clear` | Interactive. Confirm whether restoring after `/clear` is wanted | AC-010 behaviour |
| `--resume` of a real session | Needs a completed authenticated session | AC-010-5 |
| `ensemble-full` alone, and with `ensemble-development` together | Only the development plugin was loaded; the origin of the second registration seen in `claude -p` was not identified | Dedupe across plugins |

## Steps for the human

Run in your own terminal, in a scratch git repo on a feature branch with an uncommitted change (not in this repo's worktree). Note the Claude Code version.

1. `claude --plugin-dir <ensemble>/packages/development` (repeat with `packages/full`, then with both). Do one turn, then `ls ~/.ensemble/handoff/*/` and confirm a record for this session id appears after the turn (Stop write).
2. Run `/compact`. Ask: "Quote the `<handoff-record>` block you were given, or say NONE." Expect branch, commit and changed files, with one copy per compaction.
3. Fill the context until automatic compaction occurs (for example paste large files). After it, ask the same question. Expect the record. This row is required for release.
4. `/clear`, then ask the same question; record what happens and whether it is what you want.
5. Exit, then `claude --resume <session id>`; confirm the session's own record is restored.
6. Record each result in the table above with the date and version. Any failure keeps the handoff held.

Probe data in `~/.omp/trd-021-probe-1798212193/` can be deleted by the user.
