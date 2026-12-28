# Hooks Guide

Claude Code runs hooks at lifecycle events (`UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, ...).

## Protocol

- The hook command receives a JSON event on **stdin** (e.g. `tool_name`, `tool_input`, `prompt`). There are no `TOOL_NAME`-style env vars.
- Exit `0`: success; stdout may carry JSON output (decisions, added context).
- Exit `2`: blocking; stderr is fed back to Claude.
- Other exit codes: non-blocking error.

## hooks.json

The file needs a top-level `hooks` wrapper. `matcher` applies to tool events; omit it for others.

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/hooks/permitter.js\"", "timeout": 100 }
        ]
      }
    ]
  }
}
```

Plugins reference scripts via `${CLAUDE_PLUGIN_ROOT}`; scripts must be executable.

Wrap the path in escaped quotes inside the JSON string (`"\"${CLAUDE_PLUGIN_ROOT}/hooks/permitter.js\""`) so an install path containing a space is exec'd as one word instead of exiting 127.

## Hooks Ensemble registers

Defined in `packages/full/hooks/hooks.json`:

| Event | Script | Purpose |
|-------|--------|---------|
| `PermissionRequest` (Bash) | `hooks/permitter.js` (100s timeout) | Permission decisions for Bash commands |
| `PreToolUse` (Bash, Write, Edit, MultiEdit) | `hooks/pre-bash.js` | `protected-branch`, `bypass-flags`, `br-close-reason`, `trust-self-accept` |
| `PostToolUse` (Edit, Write, MultiEdit) | `hooks/post-edit.js` | Runs the accepted checks for the edited file |
| `Stop`, `SubagentStop` | `hooks/stop-gate.js` | Opt-in Definition-of-Done (`dod`) gate |
| `Stop`, `PreCompact`, `SessionEnd` | `hooks/handoff-write.js` | Writes the session handoff record |
| `SessionStart` | `hooks/handoff-restore.js` | Restores the per-worktree session handoff record |
| `UserPromptSubmit`, `SessionStart` | `hooks/old-guards-check.js` | Old-copy detection: warns (or blocks) while an old `ensemble-guards` is enabled and a gate command is configured |

### Session handoff settings

The handoff is on by default. Settings are JSON files, each `{ "enabled": false, "noteMaxChars": 2000, "restoreMaxAgeDays": 7, "restoreMaxChars": 4000 }` (all keys optional):

- `<project>/.ensemble/handoff.json`
- `~/.ensemble/handoff.json`
- `<XDG config>/ensemble/handoff.json` (`$XDG_CONFIG_HOME/ensemble/handoff.json`, else `~/.config/ensemble/handoff.json`)

`enabled: false` in any of them turns the handoff off; for the other keys the project file wins, then `~/.ensemble`, then the XDG file. `ENSEMBLE_HANDOFF=0` also turns it off.

The record also lists unresolved edit-check failures and checks that were skipped (not verified), by file and check name only. A clean re-run of a check clears its entry. Notes (`ensemble handoff note "<text>"`) stay for the worktree and branch across sessions until `ensemble handoff note --clear`; the restored context tells the agent when to write one.

Sources live in `packages/permitter/` (permission decisions) and `packages/development/` (the rest).

## Guards, command acceptance and the trust store

`ensemble-guards` (bundled in `ensemble-full`) enforces rules that prompts only request.

The `dod` rule guards a command configured in `.ensemble/guards.json`. It does not run until **you** accept it on this machine — an agent can never accept it for itself:

```
node "<plugin root>/lib/trust-cli.js" accept --project <repo> --id dod
```

In an interactive terminal it asks for confirmation; non-interactively, pass `--digest <sha256:...>` (see the `digest` verb). Acceptance is keyed to `<realpath>::ensemble-command::<id>` in `~/.ensemble/trusted-hooks.json` (outside the repository); if the command's definition changes, acceptance is required again. An unaccepted command prints a visible warning and the stop proceeds (exit 0) — it never blocks. The `trust-self-accept` rule blocks an agent from running the accept command or writing the trust store, and is not disableable. On Codex the guard hook matches `Bash` only, so a file write to the trust store there does not reach this rule (see [runtime coverage](guides/runtime-coverage.md)).

Full rule reference: [`packages/guards/README.md`](../packages/guards/README.md). Runtime support (per-runtime mechanism and parity result): [`docs/guides/runtime-coverage.md`](guides/runtime-coverage.md).
