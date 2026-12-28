# Runtime coverage: guards, edit checks and handoff

Inline enforcement (guards), post-edit checks and the session handoff record are delivered through Claude Code hooks. Other runtimes do not run them. This page states what each runtime does so a gap is never a surprise.

| Runtime | Guards (`protected-branch`, `bypass-flags`, `br-close-reason`, `config-protection`, `sensitive-paths`, `destructive-commands`, `project-rules`, `dod`) | Edit checks (post-edit) | Handoff (write, restore after compaction) |
|---|---|---|---|
| Claude Code | Supported (`ensemble-guards`, bundled in `ensemble-full`) | Supported (`ensemble-development`, bundled in `ensemble-full`) | Supported (`ensemble-development`, bundled in `ensemble-full`) |
| Pi | Not supported. The Pi extension registers no guard hook; the prose rules still apply | Not supported. Not required for the first release | Not supported. Not required for the first release |
| Codex | Not supported. No hook behaviour is generated for Codex | Not supported | Not supported |
| OpenCode | Not supported. The OpenCode bridge maps only PreToolUse and PostToolUse, passing TOOL_* environment variables rather than the stdin JSON the guards and edit checks read, and it skips SessionStart and PreCompact. Guards and edit checks are untested and unsupported there, and the handoff has no hook | Not supported | Not supported |

## What this means

- On Pi, Codex and OpenCode the rules that guards enforce remain prompt-only requests. Do not rely on them to block a protected-branch push, a `--no-verify` flag, a `br close` without a reason, an edit that weakens lint, type or test configuration (`config-protection`), a write to secrets, keys or workflows (`sensitive-paths`), or a destructive command such as `rm -rf` outside the worktree or `git reset --hard` (`destructive-commands`), or a rule you defined in `.ensemble/guards.json` (`project-rules`, including `/ensemble:guard-rule`).
- No edit check runs after a file change, and no handoff record is written or restored, outside Claude Code. After a compaction or `/clear` on those runtimes, state is not restored.
- Handoff restore on Claude Code depends on `SessionStart` context injection; `PreCompact` output is not used to restore.
- `ENSEMBLE_GUARDS=0` disables guards; this has no effect on runtimes that do not run them.

Pi support for edit checks and handoff may follow where its extension events allow. New hook behaviour for Codex and OpenCode is out of scope for this release.
