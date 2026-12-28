---
name: ensemble-guard-rule
description: "Draft a project guard rule from a plain-language request (for example \"don't touch generated files\") and save it to .ensemble/guards.json only on approval; the guards hook then enforces it deterministically"
disable-model-invocation: true
model: "sonnet"
metadata:
  version: "1.0.0"
  category: configuration
---

Turn a plain-language rule ("don't touch generated files", "never run curl piped to sh", "warn before editing the billing module") into a declarative rule in `.ensemble/guards.json`. You only draft and save the rule; the `ensemble-guards` hook enforces it. Prose in a prompt is a request, the saved rule is a guarantee.

## Constraints

- Write only `.ensemble/guards.json`, and only after the user approves the exact rule text. Keep every other key in the file as it is
- A rule with a `run` command does not run until the user approves that command in their own terminal. Never approve it on their behalf and never write the user's trust store; the `trust-self-accept` guard blocks an agent that tries
- Prefer a pure pattern rule (no `run`): it needs no approval step and runs nothing. Use `run` only when a pattern cannot decide it, and say why
- Do not edit source code or other config

## Rule shape

```json
{
  "rules": [
    {
      "id": "no-generated",
      "event": "PreToolUse",
      "match": { "tool": "Edit|Write|MultiEdit", "path": "^src/generated/" },
      "action": "block",
      "message": "src/generated is produced by `npm run codegen`; change the generator instead."
    }
  ]
}
```

- `id`: short, `[A-Za-z0-9._-]`, unique. It is the rule's off switch (`project-rule:<id>`)
- `event`: `PreToolUse` (default; tools `Bash`, `Edit`, `Write`, `MultiEdit`) or `UserPromptSubmit`
- `match`: `tool` (names separated by `|`, optional), plus `command` (Bash command text), `path` (edited file, relative to the project, `/` separators) or `prompt` (UserPromptSubmit). All given fields must match. Values are JavaScript regular expressions, case-sensitive, unanchored unless you add `^` / `$`
- `action`: `block` (the call is refused, the message goes back to the agent) or `warn` (the call goes ahead, the message is shown). Default `block`
- `message`: say what is wrong and what to do instead
- `run` (optional): a command run only when the pattern matched; the rule fires when it exits non-zero. It is skipped, with a visible warning, until the user trusts it (trust id `check:guard-<id>`)

Patterns are checked for safety: at most 200 characters, no backreferences, no repeated group that contains `+`, `*`, `{n,}` or `|`, at most 4 unbounded quantifiers. A rule with an unsafe or invalid pattern is ignored with a warning, so write simple anchored patterns.

## Workflow

### Step 1: Read what exists

Read `.ensemble/guards.json` if present and list its current `rules`. Never overwrite the file unasked.

### Step 2: Draft

Choose event, tool, field and the narrowest pattern that catches the request without catching normal work. Decide `block` or `warn` (default to `warn` when the user is unsure). Write the message for the agent that will read it.

### Step 3: Prove it

Show the user three paths or commands the rule must catch and three it must let through, and check each against the regex yourself with the exact pattern. Fix the pattern until all six come out right.

### Step 4: Ask for approval

Show the exact JSON. Ask whether to save it. Use the question tool when available. Do not continue without an explicit yes.

### Step 5: Save

Merge the rule into `rules` (create the array if missing), write the file, re-read it to confirm it is valid JSON.

### Step 6: Report

Tell the user: what the rule blocks or warns on; that it applies from the next tool call in Claude Code only (Pi, Codex and OpenCode do not run guards, see `docs/guides/runtime-coverage.md`); how to turn it off (`{"disable": ["project-rule:<id>"]}`, `"project-rules"` for all project rules, or `ENSEMBLE_GUARDS=0`). If the rule has `run`, tell them the warning the hook prints names the exact command to run in their own terminal to review and trust it.
