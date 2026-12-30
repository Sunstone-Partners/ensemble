---
name: completion-verification
description: "Independently re-verify a TRD's completion against code, tests and docs, blocking \"done\" claims until gaps are fixed or overridden. Use before declaring a TRD complete; not for unfinished work."
---

# TRD Completion Verification Gate

Independently re-verify a TRD's completion before any calling command may
declare it "done." On gaps, block completion messaging and require an explicit user override.

## Motivation

Completion logic that trusts self-reported state (bead status, checkbox ticks, `req-verified:` tokens) can declare a TRD done with large swaths missing. This skill recomputes completion (TRD parse, live state, a PRD requirement scan, a full test run) and blocks the calling command on disagreement. Sibling of `staleness-gate`, which gates the *start*; this skill gates the *end*.

---

## Inputs

| Variable          | Type   | Description |
|-------------------|--------|-------------|
| `TRD_FILE_PATH`   | string | Absolute or repo-relative path to the TRD `.md` file |
| `TRD_SLUG`        | string | TRD slug (same derivation used by the calling command) |
| `TRACKING_MODE`   | string | `'beads'` or `'checkbox'` |
| `ROOT_EPIC_ID`    | string | **Required when `TRACKING_MODE == 'beads'`.** The TRD's root epic bead id |
| `TRD_TO_BEAD_MAP` | object | **Required when `TRACKING_MODE == 'beads'`.** Map of `taskId -> beadId` built during Scaffold |
| `SKIP_AC_CHECK`   | boolean | Optional, default `false`. Caller-set; skips Step 3b, report unchanged. No command forwards it as a flag yet |

---

## Lifecycle marks

Resolve `$LIFECYCLE_CLI` (`packages/development/lib/lifecycle-report-cli.js`, tool-path-resolution as for `$TRD_CLI`); `<tag>` is `TRD_FILE_PATH`'s file name without the `TRD-` prefix and `.md`. Run `node "$LIFECYCLE_CLI" mark --tag '<tag>' --phase Verification --event start --ref completion` before Step 1 and `--event end` after Step 5, before Step 5b. Single-quote `<tag>`; if it does not match `^[0-9]{4}-[0-9a-f]{8}-[a-z0-9-]+$`, skip the marks. A failing mark prints `LIFECYCLE MARK FAILED: <message>` once and execution continues; the verdict stands.

---

## Algorithm

### Step 1 — Deterministic Task Inventory

Resolve `$TRD_CLI` with the chain from `implement-trd-tasks.yaml` (Preflight step 3): `git rev-parse --show-toplevel 2>/dev/null`
+ `/packages/development/lib/trd-cli.js`, then the CWD-relative `packages/development/lib/trd-cli.js`, then `${ENSEMBLE_ROOT}/packages/development/lib/trd-cli.js`. If none
exist OR `which node` fails: print the error used there ("ERROR:
Node.js and the TRD CLI (lib/trd-cli.js) are required. Ensure Node.js is
installed and the ensemble-development or ensemble-pi plugin bundle is present.")
and treat it as a `PARSE-FAILURE` gap; this gate never silently skips itself.

```bash
node "$TRD_CLI" parse "<TRD_FILE_PATH>"
```

Parse the JSON as `{ok, trd: {tasksById, phases, prdReference, warnings, ...}}`.

Independent cross-check (catches a formatting deviation, such as a missing `**bold**` task-id wrap, that makes the parser return zero tasks):

```bash
PARSED_COUNT=$(node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync(0,"utf8")).trd.tasksById).length)' < parse_output.json)
INDEPENDENT_COUNT=$(grep -cE '^\s*- \[[ xX]\]\s+\*{0,2}TRD-[A-Za-z0-9-]+\*{0,2}' "<TRD_FILE_PATH>")
```

`INDEPENDENT_COUNT` counts task-shaped lines only (checkbox plus `TRD-` id), not sub-item checklists.

```
IF ok is false:
    GAP: class=PARSE-FAILURE, reason="node \"$TRD_CLI\" parse exited non-zero or returned malformed JSON"
    SKIP Steps 2-4, go to Step 5 with whatever partial data exists
    FORCE verdict=INCOMPLETE at Step 6

ELSE IF any warning in trd.warnings matches /no tasks found/i:
    GAP: class=PARSE-FAILURE, reason="parser warning: '<matching warning text>'"
    SKIP Steps 2-4, go to Step 5, FORCE verdict=INCOMPLETE

ELSE IF PARSED_COUNT == 0:
    GAP: class=PARSE-FAILURE, reason="tasksById is empty"
    SKIP Steps 2-4, go to Step 5, FORCE verdict=INCOMPLETE

ELSE IF PARSED_COUNT != INDEPENDENT_COUNT:
    GAP: class=PARSE-FAILURE, reason="deterministic parser found <PARSED_COUNT> task(s) but a raw grep of the TRD file found <INDEPENDENT_COUNT> task-shaped checkbox line(s) — the parser silently missed real tasks (check for a missing **bold** wrap around a task id)"
    SKIP Steps 2-4, go to Step 5, FORCE verdict=INCOMPLETE

ELSE:
    Task inventory is trustworthy — proceed to Step 2.
```

A `PARSE-FAILURE` gap is unconditionally blocking: Steps 2-4 are skipped.

---

### Step 2 — Task Closure Cross-Check

For every non-TEST task id in the inventory (`isTest == false`):

```
IF TRACKING_MODE == 'beads':
    bead_id = TRD_TO_BEAD_MAP[task.id]
    run: node "$TOOLCHAIN_CLI" run tracker.show --run-id "$RUN_ID" --arg id=<bead_id> --json   # live query
    require: status == 'closed'

IF TRACKING_MODE == 'checkbox':
    require: the task's line in TRD_FILE_PATH reads "- [x] **<task.id>**" or
             "- [X] **<task.id>**" (re-read the file now)
```

If the closure check fails: `GAP: class=TASK-OPEN, task=<task.id>`.

Test-pair check (every task): if `tasksById["<task.id>-TEST"]` exists, it must ALSO pass the closure check. A task closed without its test pair
closed is `GAP: class=TEST-GAP, task=<task.id>, testTask=<task.id>-TEST`.

---

### Step 3 — Requirement Coverage Cross-Check

Skipped if `trd.prdReference` is empty/null (no PRD to cross-check).

1. Resolve the PRD path as `trd-cli.js`'s `resolvePrd()` does: `trd.prdReference` as-given from cwd, then
   relative to `TRD_FILE_PATH`'s directory. If neither is a readable file, record one gap
   (`class=REQ-UNSATISFIED`, `reason="PRD reference '<trd.prdReference>' could
   not be resolved to a file"`) and skip the rest of this step.

2. Extract REQ ids and MoSCoW priorities with `prd-parser.js#extractReqPriorities`:

   ```bash
   node -e '
     const fs = require("fs");
     const { extractReqPriorities } = require(process.argv[1]);
     process.stdout.write(JSON.stringify(extractReqPriorities(fs.readFileSync(process.argv[2], "utf8"))));
   ' "<dir of $TRD_CLI>/prd-parser.js" "<resolved PRD path>"
   ```

   Returns `[{id: "REQ-011", priority: "Must"}, ...]`; an unreadable priority is `null`.

3. For every REQ-NNN with `priority` in `{Must, Should}`: confirm at least one
   task in the inventory has `task.satisfies` containing that REQ-NNN
   (`trd.tasksById[*].satisfies` from Step 1's parse; do not re-scan the TRD text) AND passed Step 2's closure check.

   ```
   IF no satisfying task exists, OR the satisfying task(s) all failed Step 2:
       GAP: class=REQ-UNSATISFIED, req=<REQ-NNN>, priority=<Must|Should>
   ```

4. Coverage sanity check (a PRD whose REQs all lack a priority was never checked).

   ```
   IF item 2 returned 0 REQs, OR every parsed REQ has priority === null:
       GAP: class=REQ-PRIORITY-UNPARSED,
            reason="<resolved PRD path>: <N> REQ(s), none with a MoSCoW priority"
   ```

   The gap forces `INCOMPLETE`. Partially unclassified is not a gap.

---

### Step 3b — AC-UNMET Check (report only)

Skipped, report unchanged, when `SKIP_AC_CHECK` is true, Step 1 forced a `PARSE-FAILURE`, the PRD did not
resolve, or no Must REQ has ACs. Read-only: edits no TRD or source, appends no tasks.

1. Plan (Must REQs only), with `$AC_UNMET_CLI` = `ac-unmet.js` beside `$TRD_CLI`:

   ```bash
   node "$AC_UNMET_CLI" plan "<resolved PRD path>" "<TRD_FILE_PATH>"
   ```

2. For each `reqs[]` entry, a read-only subagent (Read, Grep, Glob) reads its `files` and returns only the ACs
   it judges NOT implemented, as `{req, ac, evidence: "<repo-relative path>:<line>", reason}`. No file:line, no finding.
3. Write the plan and the findings to scratch files and keep what `node "$AC_UNMET_CLI" validate <plan.json> <findings.json> "<repo root>"`
   returns as `gaps` (the file must exist and the line be inside it); `rejected` ones are dropped.

   ```
   FOR each kept finding:
       GAP: class=AC-UNMET, req=<REQ-NNN>, ac=<AC-NNN-N>, evidence=<file:line>, reason=<one line>
   ```

   Each gap counts, so the verdict is `INCOMPLETE`.
   A Must REQ with no `files` (`noFiles: true`) is skipped, noted as `NOTE: <REQ-NNN> has no implementing files; AC check skipped`. Print each `notes[]` entry of the plan the same way (a Must REQ with no PRD section). A non-zero exit from `$AC_UNMET_CLI` or an unusable subagent result is never "no findings": record `GAP: class=PARSE-FAILURE, reason="AC-UNMET check failed: <message>"`.

---

### Step 4 — Independent Full Test-Suite Execution

Run the full suite now, from the repo root, whatever any earlier phase-gate recorded:

```bash
npm run test --workspaces --if-present
```

A prior phase's recorded "tests passed" does not prove the full suite still passes after later phases' changes.

```
IF exit code != 0:
    GAP: class=TEST-SUITE-FAILURE, note="<failing test file(s)/suite(s) if
         discoverable from output, else 'see full output above'>"
```

---

### Step 5 — Report Generation

Always runs, COMPLETE or INCOMPLETE: a durable audit trail.

1. Create `docs/reports/` if it does not exist.
2. Write `docs/reports/<TRD_SLUG>-completion-<YYYY-MM-DD>.md` (today's date; overwrite an earlier run's file, one report per TRD per day).
3. Report structure:

```markdown
# Completion Verification Report: <TRD_SLUG>

- TRD file: <TRD_FILE_PATH>
- TRD slug: <TRD_SLUG>
- Date: <YYYY-MM-DD>
- Tracking mode: <beads|checkbox>

## Task Inventory

| ID | Description | Status | Evidence |
|----|--------------|--------|----------|
| TRD-001 | <description> | closed / open | tracker.show TRD-001 work item → closed |
| TRD-001-TEST | <description> | closed / open | TRD file checkbox `- [x]` |
| ... | | | |

## Requirement Coverage

(omitted entirely if trd.prdReference is empty)

| REQ-NNN | Priority | Satisfying Task(s) | Status |
|---------|----------|---------------------|--------|
| REQ-011 | Must | TRD-007 | SATISFIED |
| REQ-012 | Should | (none) | UNSATISFIED |
| REQ-013 | Could | — | informational only |

## Gap Summary

Total gaps: <N>

### PARSE-FAILURE (<count>)
- <reason>

### REQ-PRIORITY-UNPARSED (<count>)
- <reason> (no REQ priority classifiable)

### TASK-OPEN (<count>)
- TRD-NNN: still open

### TEST-GAP (<count>)
- TRD-NNN closed without TRD-NNN-TEST closed

### REQ-UNSATISFIED (<count>)
- REQ-NNN (Must): no closed satisfying task

### AC-UNMET (<count>)
- REQ-NNN AC-NNN-N: <one-line reason> (<file>:<line>)

### TEST-SUITE-FAILURE (<count>)
- <failing suite/file summary>

## Test Suite Result

<PASS|FAIL> — `npm run test --workspaces --if-present` — <brief output summary>

---

**VERDICT: COMPLETE (0 gaps)**
```

or, when gaps exist:

```markdown
**VERDICT: INCOMPLETE (<N> gaps found)**
```

Before writing the report, with Step 3b gaps, `node "$AC_UNMET_CLI" apply <gapSummary.txt> <count> <gaps.json>` prints the new `{gapSummary, gapCount}`; with none, or skipped, change nothing.

The verdict line is always the final line of the report, printed verbatim by the calling command.

---

### Step 5b — Lifecycle Report

Runs only when the verdict is COMPLETE; INCOMPLETE writes no lifecycle report (override closes do). Run
`node "$LIFECYCLE_CLI" generate --trd '<TRD_FILE_PATH>'` (path as supplied, single-quoted; if it holds `'` or anything but letters, digits, `. _ - / ~ @ + = ,`, report failure). `generate` reads the PRD from the TRD; never pass `--prd` or put TRD or PRD text on a command line.
`ok:true`: set `lifecycleReportPath` to `reportPath`. `ok:false`, or no resolvable PRD or CLI: print
`LIFECYCLE REPORT FAILED: <message>`; the verdict is unchanged, the output never claims the report exists; and `lifecycleReportPath` is omitted.
`ensemble implement close` generates the report for a closed TRD; this step is an earlier, optional trigger.

---

### Step 6 — Gate Behavior / Return Contract

The skill returns `{verdict, gapCount, reportPath}`, plus `lifecycleReportPath` only when Step 5b wrote the report.

```
IF verdict == 'INCOMPLETE':
    The calling command MUST NOT:
      - declare the TRD/implementation complete in any user-facing message
      - close the root epic (beads mode)
      - write PR/completion messaging that claims full completion
    The calling command MUST:
      - print "COMPLETION VERIFICATION FAILED: <gapCount> gap(s) found. Report: <reportPath>"
      - require an EXPLICIT user override before proceeding anyway (an
        AskUserQuestion confirmation, or a non-interactive --force-complete-style
        flag if the calling command defines one); without it, HALT

IF verdict == 'COMPLETE':
    The calling command proceeds unchanged and MUST mention <reportPath> (and
    <lifecycleReportPath> when present) in its final output.
```

**RETURN** (`COMPLETE`, or `INCOMPLETE` with an override): resume the calling command's completion flow.
**HALT** (`INCOMPLETE`, no override): stop before any completion side effect (epic closure, "done" checkbox sync, completion PR).

---

## Known Limitations

**The Step 1 independent grep count is heuristic.** A task line quoted in a code fence could inflate
`INDEPENDENT_COUNT` and cause a false-positive `PARSE-FAILURE`. Accepted: a false positive costs a report and a prompt.

**`extractReqPriorities()` reads two MoSCoW conventions:** a bracketed tag ending a
`###`/`####` `REQ-NNN:` heading (`(Must)`, `[Should]`, a trailing `[RISK: ...]` allowed) or a
`**Priority:**` line in its scope; neither gives `null`. When every REQ is null, or the PRD uses only the
`# REQ-NNN — Title` style (0 REQs), item 3 is vacuous and item 4 files a gap; re-author headings as `### REQ-NNN: Title (Must)`.
