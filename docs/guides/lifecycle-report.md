# Lifecycle time and cost report

When `completion-verification` reaches the verdict COMPLETE for a PRD and TRD pair, it writes one extra file:
`docs/reports/<tag>-lifecycle-report.md`. The report says how long each phase of the work took and what it cost,
so a feature's real effort is on record without anyone filling in a form.

## What the report contains

- Four phases: **Plan** (PRD, TRD, task breakdown), **Implement** (building the work and its tests), **Test**
  (running suites, fixing what they find) and **Verification** (code review and completion verification).
- Per phase: elapsed time (the phase's own span; spans of different phases can overlap, for example when Implement and Test alternate per task), active time (idle gaps removed), its share of total active time, cost in USD, and whether the cost is `measured`,
  `partial` or `unknown`. A figure that cannot be measured is shown as `unknown`, never as zero.
- Totals, any usage that no phase span covers (listed as unattributed), the usage source, the date of the price
  list, and the definition of each phase. Each phase section carries a `Definition:` line (and an `activities` list in the
  frontmatter) read from the shipped config, identical for every report.
- A frontmatter block with the same figures in machine-readable form.

The report holds identifiers, paths, timestamps, token counts, model ids and dollar figures only. Conversation
text is never read into it.

## The tag

The tag is the shared stem of the pair: `PRD-2026-a3e62a03-demo.md` and `TRD-2026-a3e62a03-demo.md` give the tag
`2026-a3e62a03-demo`. If the two stems differ, no report is written and the failure says so.

## Where the time comes from

The build skills (`ensemble-beads-build`, `ensemble-beads-build-wave`, `ensemble-implement-bead`) and
`completion-verification` record phase marks with `lifecycle-report-cli.js mark`. Marks are appended to
`.ensemble/state/lifecycle/<tag>.jsonl`. A failing mark prints `LIFECYCLE MARK FAILED: <message>` once and the
work continues. Plan time comes from the beads plan run records, not from marks. A phase with no marks and no recorded usage shows `no recorded activity`; a phase that started
but never ended shows `unknown`. A start pairs with the next end that has the same `--ref` (the task id), so parallel build tracks that
each write their own start and end are paired correctly; their overlapping time is counted once, as a union, not added up.
Marks with no ref pair in order. A trailing start with no later mark for its ref, or an end with no start for its ref, makes only that phase `unknown`.
A start that a later start for the same ref supersedes is an interrupted attempt (crashed, parked, retried): it does not make the phase `unknown`.
The report counts it under `Interrupted attempts`, the time from that start to the first completed segment stays in elapsed time as an `interrupted` gap, and active time excludes it. An interrupted attempt that began after the phase's first completed segment lies inside the phase's span; it is counted in `Interrupted attempts`, but its time is not listed as a gap.
Marks are only ever appended, so the retry's end is what turns the phase from `unknown` to known.

## Totals

Total elapsed time is the wall-clock window: the earliest start to the latest end across all phases, never the sum of phase spans, so it cannot exceed real time.
Shares are computed on active time, which sums correctly across phases; if overlapping phase segments would push total active time past the wall-clock window, it is limited to the window and the report says so. Shares still use the unclamped phase figures, and parallel tracks of different phases that overlap are not de-duplicated beyond that limit.

## Shell safety

A shell expands `$(...)` and backticks inside double quotes before any program sees the argument, so a check inside the CLI cannot protect a command line that already carries hostile text. The skills therefore never put text taken from a TRD, PRD or bead on a command line. `generate` is given only the TRD path the run supplied (single-quoted; a path containing `'` or characters outside the safe set is not run) and reads the PRD path from the TRD's `prd_reference` itself, refusing one with characters outside letters, digits and `. _ - / \ : @ + ~ = ,` or a space with `INVALID_INPUT`. `--prd <path>` exists for explicit use by a person and is never filled from TRD or PRD content. Marks place only the tag (from the TRD file name, pattern-checked) and a task id matching `[A-Za-z0-9._-]{1,64}`, single-quoted.
A `mark` refuses a symlinked ledger directory or ledger file with `PATH_ESCAPE`.

## Price file

Cost is computed from recorded token counts and a USD price list shipped in
`packages/development/config/lifecycle-report.json` (USD per million tokens, with separate `input`, `output`,
`cacheWrite` and `cacheRead` rates per model, and a `date`). Treat the shipped list as a starting point and check
it against current published prices.

All cache-creation tokens are priced at the single `cacheWrite` rate (the 5-minute cache-write rate). The transcripts
kept by the reader do not separate 1-hour cache writes, which are billed higher, and long-context price tiers are not
modelled, so a `measured` cost can understate real spend. The report says so in its Notes.

To change a price or add a model for one project, create `.ensemble/lifecycle-report.json`:

```json
{
  "priceList": {
    "date": "2026-12-22",
    "models": {
      "my-model-id": { "input": 3, "output": 15, "cacheWrite": 3.75, "cacheRead": 0.3 }
    }
  }
}
```

The file is merged over the shipped list per model and per rate, and is re-read on every run. A model with no
entry prices as `unknown`, and the report names it.

## Idle threshold

Transcripts are read in bounded chunks, never loaded whole. A file over 64 MiB, more than 256 MiB in total or more than 6 seconds of reading makes the usage source `partial`: cost is `unknown` with that reason, never a partial figure or zero. A model id is copied into the report only when it is letters, digits and `. _ : / -` (up to 100 characters).

Active time removes idle gaps from a phase's elapsed time. A gap longer than the idle threshold between two
recorded activity timestamps inside a span is removed, and the report lists each gap. The threshold is fixed at
30 minutes (1800 seconds) in the shipped tooling; neither the price override nor a command flag changes it. With no activity records inside a span there is no evidence of idleness, so the whole
span counts as active.

## Failure never blocks completion

If the report cannot be written, `completion-verification` prints `LIFECYCLE REPORT FAILED: <message>`, leaves the
verdict unchanged and does not claim a report exists. An INCOMPLETE verdict writes no report.

## Running it by hand

```bash
node packages/development/lib/lifecycle-report-cli.js generate --trd docs/TRD/TRD-<tag>.md
```

The PRD is read from the TRD's `prd_reference` (add `--prd <path>` to name it yourself). The command prints one JSON object: `{ok:true, reportPath, unknownPhases}` or `{ok:false, code, message}`.
Regenerating overwrites the same path. An unreadable `.ensemble/lifecycle-report.json` makes `generate` fail with `CONFIG_ERROR`.
