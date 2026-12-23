---
name: ensemble-beads-build-wave
description: "Run a single beads-build wave (one work-graph.plan/work-graph.ready schedule + concurrent Task() dispatch + barrier) and emit a JSON summary suitable for the parent loop"
user-invocable: false
model: "sonnet"
metadata:
  version: "1.4.1"
  category: implementation
---

Single-wave primitive for the beads-build execution engine. Each invocation
runs exactly one scheduling wave: the optional work-graph.plan capability (falling back to the work-graph.ready capability when plan is unavailable or errors, never on an empty plan) partitions the ready set,
the parent dispatches every track concurrently to tech-lead-orchestrator via
Task(), the parent waits for the barrier, and a structured JSON summary is
emitted so the caller can decide whether to dispatch another wave.

This command is non-recursive: it never calls itself or a sibling subagent. The caller (beads-build Execute phase) reads `remaining_scoped_count` and dispatches another wave-runner if non-zero, which respects Codex max_depth=1 across claude/pi/codex/opencode via the universal Task() primitive. Standalone, it still exits with a JSON summary after the barrier.

## Capabilities

**Required:** tracker.show, tracker.set-status, tracker.close, tracker.comment, work-graph.ready, workflow.status, workflow.commit
**Optional:** work-graph.plan, tracker.list, tracker.sync, tracker.close-with-reason, workflow.merge-base

## Lifecycle marks

With a TRD path, run `node "$LIFECYCLE_CLI" mark --tag "<tag>" --phase Implement --event start|end --ref "<TRD task id>"` around the builder dispatch (`--phase Test` for `TRD-NNN-TEST`) and `--phase Verification` around the code-review dispatch. `LIFECYCLE_CLI` is `packages/development/lib/lifecycle-report-cli.js` via tool-path-resolution; `<tag>`: the TRD file name without the `TRD-` prefix and `.md`. Quote values. A failing mark prints `LIFECYCLE MARK FAILED: <message>` once; execution continues.

## Workflow

Work through the phases in order. Each phase's instructions are in its file under this skill's `references/`: open it with your file-reading tool (not a shell command) when you reach that phase and follow it exactly.

| Phase | Instructions | Steps |
|---|---|---|
| 1. Preflight | `references/phase-1-preflight.md` | Argument Parsing; Toolchain Preflight; Working Directory and Branch Verification; Epic and TRD Resolution; Strategy Detection |
| 2. Execute | `references/phase-2-execute.md` | Single-Wave Dispatch (sync, plan, parse tracks, scope check, track payload, concurrent dispatch, barrier, empty-plan edge, JSON summary) |

## Expected Output

**Format:** Single JSON summary line, then exit

**Structure:**

- **JSON Summary**: One line of valid JSON describing wave outcome; caller reads remaining_scoped_count and terminal_state to decide next step

## Expected Input

Wave-runner arguments: required `--epic` (ROOT_EPIC_ID); optional `--max-parallel` (default 3), `--trd` (TRD path), `--strategy` (tdd, characterization, bug-fix, refactor, test-after, flexible).
