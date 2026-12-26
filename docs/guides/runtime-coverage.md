# Runtime coverage: guards, edit checks and handoff

This page states what each runtime does, and it follows the evidence. A runtime is described as enforcing guards only where the parity suites show it enforcing: a `git push` to a protected branch is blocked and the command never executes, while a permitted command still runs. Adapter source existing is not evidence. A runtime with no adapter, or one the suites do not prove, is not described as enforcing.

## Guards (`protected-branch`, `bypass-flags`, `br-close-reason`)

Parity result: the per-runtime suites below were run together and passed. Each asserts the same two cases against the real adapter: a protected-branch push is denied and the command does not execute (checked through a marker file, not the exit code alone), and a permitted command runs. Each of the OpenCode, Pi and Codex suites also carries a mutant that reverts the adapter and goes red. The shared probe harness (`packages/guards/tests/parity-probe.test.js`) proves that a missing or allow-everything adapter is reported as not enforcing. The OpenCode, Pi and Codex suites run those adapters directly, not through that harness.

| Runtime | Guards | Mechanism | Parity result |
|---|---|---|---|
| Claude Code | Enforced | `packages/guards/hooks/pre-bash.js` on PreToolUse: exit 2 + stderr denies the tool call | Parity result: reference adapter for the probe, `packages/guards/tests/parity-probe.test.js`, `packages/guards/tests/adapter-contract.test.js` |
| OpenCode | Enforced | `packages/opencode/src/hooks/bridge.js` writes the guard stdin payload (`buildHookStdin`) and cancels the tool call on a deny | Parity result: `packages/opencode/tests/guard-enforcement.test.js`, `packages/opencode/tests/hook-bridge.test.js` pass, including the mutant |
| Pi | Enforced | `packages/pi-extension/src/guards/tool-call.ts`: the `tool_call` handler returns `{ block: true, reason }`; its own errors never escape | Parity result: `packages/pi-extension/tests/guard-tool-call.test.ts`, `packages/pi-extension/tests/guard-entrypoint.test.ts` pass, including the mutant |
| Codex | Enforced once installed | `packages/codex/bin/ensemble-codex-guard.js` as a PreToolUse (Bash) hook; a deny is printed as stdout `permissionDecision: "deny"` JSON because Codex ignores exit 2. Installed into `$CODEX_HOME/hooks.json` by `ensemble-codex-install --codex-hooks` | Parity result: `packages/codex/tests/guard-hook.test.js`, `packages/codex/tests/guard-hook-falsifiable.test.js` pass, including that the command written to `hooks.json` is the one that denies. Demonstrated against the Codex hook contract, not a live Codex session |

`ENSEMBLE_GUARDS=0` disables guards on every runtime above, with the exception of `trust-self-accept`.

## Definition-of-Done (DoD) stop gate

The DoD gate fires when a session stops, not on a tool call, so it is reported separately. Source of truth: `packages/guards/lib/dod-status.js` (`packages/guards/tests/dod-status.test.js`, `packages/guards/tests/dod-status-mutants.test.js`).

| Runtime | DoD gate | Mechanism |
|---|---|---|
| Claude Code | Enforced | `packages/guards/hooks/stop-gate.js` on Stop/SubagentStop: exit 2 refuses the stop and delivers the message |
| Pi | Degraded | `agent_before_settle` can append entries and request one continuation but cannot deny a stop. This is not equivalent to Claude Code and is not parity |
| OpenCode | Not enforced | The bridge exposes tool-call events only (PreToolUse, PostToolUse). DoD parity was deferred by operator decision; the DoD gate is not armed there |
| Codex | Not claimed | No stop boundary is wired; Codex stop-boundary delivery is out of scope and is not described as enforcing |

## Edit checks and handoff

Edit checks (post-edit) and the session handoff record (write, restore after compaction) are delivered through Claude Code hooks only.

| Runtime | Edit checks | Handoff |
|---|---|---|
| Claude Code | Supported (`ensemble-development`, bundled in `ensemble-full`) | Supported (`ensemble-development`, bundled in `ensemble-full`) |
| Pi | Not supported. Not required for the first release | Not supported. Not required for the first release |
| Codex | Not supported | Not supported |
| OpenCode | Not supported (the bridge skips SessionStart and PreCompact) | Not supported |

## What this means

- Guards are enforced on Claude Code, OpenCode, Pi and (once installed) Codex at the tool-call boundary. The "not supported on Pi, Codex or OpenCode" wording that used to stand here was out of date, and it read as a runtime incapability. It was an adapter gap that is now closed and demonstrated.
- The DoD gate is enforced on Claude Code only. Pi is degraded and OpenCode and Codex do not arm it. Do not rely on a stop being refused there.
- No edit check runs after a file change, and no handoff record is written or restored, outside Claude Code. After a compaction or `/clear` on other runtimes, state is not restored.
- Handoff restore on Claude Code depends on `SessionStart` context injection; `PreCompact` output is not used to restore.
