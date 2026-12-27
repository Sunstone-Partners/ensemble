# Edit checks, trust and session handoff

Three things that run through Claude Code hooks and are set up by you, not by the agent: edit checks (lint, format, type check after each edit), the trust step that lets a repository-supplied command run, and the session handoff record that survives compaction. See [runtime coverage](runtime-coverage.md) for which runtimes run them (Claude Code only).

## Reaching the commands

| Install | `ensemble` on PATH | `/ensemble:checks-setup` |
|---|---|---|
| `ensemble-full` | yes (`packages/full/bin/ensemble`); the command is `/ensemble-full:ensemble-checks-setup` | yes (skill) |
| `ensemble-development` only | yes (`packages/development/bin/ensemble`) | yes |

If `ensemble` is not on PATH, run `node "<plugin root>/lib/ensemble-cli.js" <group> <verb>` instead. `ajv` and `js-yaml` are dependencies of the development package, so they resolve in either install.

## Set up edit checks

1. Run `/ensemble:checks-setup` (in `ensemble-full`: `/ensemble-full:ensemble-checks-setup`). It runs `ensemble checks propose`, shows what the detected stack suggests, and saves to `.ensemble/checks.json` only after you approve.
2. Or do it by hand: `ensemble checks propose` prints a proposal and writes nothing; save what you want.

`.ensemble/checks.json`:

```json
{ "checks": [ { "name": "eslint", "match": ["**/*.{js,ts}"], "run": ["npx", "eslint"], "mode": "check", "timeoutSec": 60 } ] }
```

`run` is an argv array (no shell); the edited path is appended as the last argument unless the check has `"scope": "project"`. Optional `"debugStatements"` (`true`, `false` or `{enabled, defaults, patterns}`) tunes the debug-statement warning. `ENSEMBLE_EDIT_CHECK_BUDGET_SEC` caps the time one edit may spend in checks.

## Accept a check

A check from the repository does not run until **you** accept it on this machine. After an edit, the hook says which check did not run and prints the accept command. In your own terminal:

```text
ensemble trust accept --id check:eslint     # shows the command, asks you to type yes
ensemble trust digest --id check:eslint     # digest, for accepting without a terminal
ensemble trust accept --id check:eslint --digest sha256:<hex>
ensemble trust list
ensemble trust revoke --id check:eslint
```

`ensemble trust` runs the trust CLI (`lib/trust-cli.js`, generated from `packages/guards/lib/trust-cli.js`). Acceptance is stored in `~/.ensemble/trusted-hooks.json`, outside the repository. Accepting covers the command text and the `package.json` script or Makefile target behind it, not files it goes on to run. An agent cannot accept for itself: the `trust-self-accept` guard blocks it.

## Handoff notes

The handoff record (written on Stop, PreCompact and SessionEnd, restored on SessionStart) lives under `~/.ensemble/handoff/`. Add a note for the next session, or clear this worktree's notes:

```text
ensemble handoff note "tried A, failed on B; next try C" --session <id>
ensemble handoff note --clear
```

Notes are scrubbed of credentials and capped (default 2000 characters). Failing edit checks are recorded in the handoff too.

## Settings and off switches

| What | How |
|---|---|
| Edit checks, one repository | remove `.ensemble/checks.json` or set `"checks": []` |
| Debug-statement warning | `"debugStatements": false` in `.ensemble/checks.json` |
| Handoff, one repository | `.ensemble/handoff.json`: `{ "enabled": false }` |
| Handoff, all your repositories | `~/.ensemble/handoff.json` or `$XDG_CONFIG_HOME/ensemble/handoff.json` (default `~/.config/ensemble/handoff.json`): `{ "enabled": false }` |
| Handoff, one shell | `ENSEMBLE_HANDOFF=0` (also `off` or `false`) |
| Note size | `{ "noteMaxChars": 1000 }` in any of the handoff.json files; the smallest value wins |
| Guards | `ENSEMBLE_GUARDS=0` (does not disable `trust-self-accept`) |

The handoff is on by default and is off if any one of those sources turns it off. When it is off nothing is written, and `handoff note` says so.
