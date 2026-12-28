# Runtime coverage: guards, edit checks and handoff

This page states what each runtime does, and it follows the evidence. A runtime is described as enforcing guards only where the parity suites show it enforcing: a `git push` to a protected branch is blocked and the command never executes, while a permitted command still runs. Adapter source existing is not evidence, and neither is a cited parity test that exists: the coverage-docs gate (`packages/guards/tests/coverage-docs.test.js`) runs every parity test cited below and fails when one fails. A runtime with no adapter, or one the suites do not prove, is not described as enforcing.

## Guards (`protected-branch`, `bypass-flags`, `br-close-reason`)

Parity result: the per-runtime suites below were run together and passed. Each asserts the same two cases against the real adapter: a protected-branch push is denied and the command does not execute (checked through a marker file, not the exit code alone), and a permitted command runs. The OpenCode suite (`guard-enforcement.test.js`) and the Codex suite (`guard-hook-falsifiable.test.js`) each carry a mutant that reverts the adapter and goes red. Pi's mutants (`guard-containment-mutants.test.ts`) cover only its error containment (a crash never escapes and a `git push` fails closed, including a crash before the command is checked, and the branch taken when the guard engine cannot be loaded, where the adapter's own `git push` pattern and the `ENSEMBLE_GUARDS=0` switch decide), not the deny itself. The shared probe harness (`packages/guards/tests/parity-probe.test.js`) proves that a missing or allow-everything adapter is reported as not enforcing. The OpenCode, Pi and Codex suites run those adapters directly, not through that harness.

| Runtime | Guards | Mechanism | Parity result |
|---|---|---|---|
| Claude Code | Enforced | `packages/guards/hooks/pre-bash.js` on PreToolUse: exit 2 + stderr denies the tool call | Parity result: reference adapter for the probe, `packages/guards/tests/parity-probe.test.js`, `packages/guards/tests/adapter-contract.test.js` |
| OpenCode | Enforced | `packages/opencode/src/hooks/bridge.js` writes the guard stdin payload (`buildHookStdin`) and blocks the tool call on a deny (exit 2) by throwing from `tool.execute.before`, which is how OpenCode refuses a call; it reads the call from `output.args`, and resolves the project config from the plugin context's `directory` (OpenCode's hook input carries no cwd). Any other non-zero guard exit is a guard error: the call is allowed, except a command mentioning `git push`, which is blocked | Parity result: `packages/opencode/tests/guard-enforcement.test.js`, `packages/opencode/tests/hook-bridge.test.js` pass; the mutant is in `guard-enforcement.test.js`. `buildHookStdin` also passes OpenCode's `filePath` argument as `file_path`, which the trust-self-accept rule reads, and a shell call's `workdir` (relative to the project folder) as the guard's cwd. The tests drive the bridge through a simulated host. Not verified on OpenCode 2: this plugin hooks `tool.execute.before`, and OpenCode 2.5.1 has no such string in its binary (it registers tool hooks through `ctx.tool.hook("execute.before", ...)`), so the guard may not run there. The live test on 2.5.1 was not run; porting the plugin to OpenCode 2 is #725. |
| Pi | Enforced | `packages/pi-extension/src/guards/tool-call.ts`: the `tool_call` handler returns `{ block: true, reason }`; its own errors never escape | Parity result: `packages/pi-extension/tests/guard-tool-call.test.ts`, `packages/pi-extension/tests/guard-entrypoint.test.ts` pass; they carry no mutant (the Pi mutants cover error containment only, see above) |
| Codex | Enforced once installed | `packages/codex/bin/ensemble-codex-guard.js` as a PreToolUse (Bash) hook; a deny is printed as stdout `permissionDecision: "deny"` JSON because Codex ignores exit 2. Installed into `$CODEX_HOME/hooks.json` by `ensemble-codex-install --codex-hooks`. The hook resolves the guard engine from `packages/guards` in a checkout of this repository or from an installed `@sunstone-partners/ensemble-guards`; the codex npm package does not ship or depend on it, so from the codex package alone the engine is not found and only a command that mentions `git push` is blocked (fail closed), every other command is permitted | Parity result: `packages/codex/tests/guard-hook.test.js`, `packages/codex/tests/guard-hook-falsifiable.test.js` pass, including that the command written to `hooks.json` is the one that denies. Demonstrated against the Codex hook contract, not a live Codex session |

**When a guard fails.** If a guard crashes, times out or cannot start, only a command whose text mentions `git push` is blocked (fail closed); every other guarded command is allowed, including a commit with a bypass flag and a bead close without a reason. This is the specified behaviour, not a gap: the PRD for cross-runtime guard parity (`docs/PRD/PRD-2026-757ec9c9-cross-runtime-guard-parity.md`) states it in AC-006-1 ("an internal error while evaluating an ordinary command ... the tool call proceeds and the host reports allow") and AC-006-2 ("a command whose text mentions `git push` and an internal guard error ... the call is blocked, preserving the guards' existing fail-closed exception"), and the TRD carries it as TRD-007. The Pi and OpenCode adapters run in the host process and follow it for every failure they can observe. Claude Code and Codex differ, because there the block is the hook process's own output (exit 2 on Claude Code; deny JSON printed on stdout on Codex, which ignores exit codes), so a hook that is killed at its timeout (30 seconds in Codex's `install.js`) or cannot start prints and exits with nothing that blocks, and the command is allowed, a `git push` included. On Codex that includes node missing, or the absolute hook path recorded in `hooks.json` being stale after an upgrade (rerun `ensemble-codex-install --codex-hooks`). The fail-closed rule holds for an error the hook script catches itself. The `bypass-flags` and `br-close-reason` rules are therefore enforced only while the guard is healthy.

`ENSEMBLE_GUARDS=0` disables guards on every runtime above, with the exception of `trust-self-accept` (which a runtime enforces only through the tool calls its hook sees: on Codex the hook is Bash-only, so its Write/Edit branch does not run there, and without the guard engine only `git push` is checked).

## Definition-of-Done (DoD) stop gate

The DoD gate fires when a session stops, not on a tool call, so it is reported separately. Source of truth: `packages/guards/lib/dod-status.js` (`packages/guards/tests/dod-status.test.js`, `packages/guards/tests/dod-status-mutants.test.js`).

| Runtime | DoD gate | Mechanism |
|---|---|---|
| Claude Code | Enforced | `packages/guards/hooks/stop-gate.js` on Stop/SubagentStop: exit 2 refuses the stop and delivers the message |
| Pi | Not enforced | No DoD gate runs on Pi: the extension wires no stop gate, and its `agent_before_settle` handler only ends a lifecycle run as failed on an error outcome and requests no continuation. Pi's stop boundary could not enforce one anyway: it cannot deny a stop, only request a continuation. This is not equivalent to Claude Code and is not parity |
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

- Guards are enforced on Claude Code, OpenCode (the plugin API that has `tool.execute.before`; not verified on OpenCode 2), Pi and (once installed next to the guards package) Codex at the tool-call boundary. The "not supported on Pi, Codex or OpenCode" wording that used to stand here was out of date, and it read as a runtime incapability. It was an adapter gap that is now closed and demonstrated.
- The DoD gate is enforced on Claude Code only. Pi and OpenCode are not enforced and Codex is not claimed; none of them arms it. Do not rely on a stop being refused there.
- No edit check runs after a file change, and no handoff record is written or restored, outside Claude Code. After a compaction or `/clear` on other runtimes, state is not restored.
- Handoff restore on Claude Code depends on `SessionStart` context injection; `PreCompact` output is not used to restore.
