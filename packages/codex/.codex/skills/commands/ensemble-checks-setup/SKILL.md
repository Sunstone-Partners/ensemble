---
name: ensemble-checks-setup
description: "Set up edit checks for this repository - propose checks from the detected stack, save them to .ensemble/checks.json only on approval, then walk the user through accepting them"
disable-model-invocation: true
model: "sonnet"
metadata:
  version: "1.0.0"
  category: configuration
---

Set up the post-edit checks (lint, format, type check) that run after every file edit.

## Constraints

- Write only `.ensemble/checks.json`, and only after the user approves the exact content
- NEVER run `ensemble trust accept` yourself, and never write `~/.ensemble/trusted-hooks.json`. Acceptance is the user's act in their own terminal; the `trust-self-accept` guard blocks an agent that tries
- Do not edit source code, install tools or change other config

## Workflow

### Step 1: Look at what exists

Read `.ensemble/checks.json` if present. If it exists, show it and ask whether to extend it or leave it; never overwrite it unasked.

### Step 2: Propose

Run `ensemble checks propose` (read-only; it prints the proposal and writes nothing). If `ensemble` is not on PATH, run `lib/ensemble-cli.js` from the plugin root with Node, passing `checks propose`. Show the user the detected stack and each proposed check: its `name`, which files it `match`es, the exact `run` argv, its `mode` and `timeoutSec`. If nothing was detected, say so and offer to write a check by hand.

### Step 3: Ask for approval

Ask which checks to keep, and whether to drop any. Use the question tool when available. Do not continue without an explicit yes.

### Step 4: Save on approval

Write the approved checks as `{ "checks": [ ... ] }` to `.ensemble/checks.json`. Keep `run` an argv array; the edited path is appended as the last argument unless a check says `"scope": "project"`. Re-read the file to confirm it is valid JSON.

### Step 5: Hand the user the accept step

A repository-supplied check does not run until the user accepts it on this machine. For each saved check, tell the user to run this in their own terminal and read what it shows:

`ensemble trust accept --id check:<name>`

Without a terminal they can pass `--digest`; get it from `ensemble trust digest --id check:<name>`. `ensemble trust list` shows what is accepted. Until accepted, an edit prints a visible note that the check did not run.

### Step 6: Report

Summarise: checks saved, which still need acceptance, and the off switches (see `docs/guides/edit-checks-and-handoff.md`): remove or empty `.ensemble/checks.json` to stop edit checks, `"debugStatements": false` to stop the debug-statement warning.
