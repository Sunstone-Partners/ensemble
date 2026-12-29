# PRD: Report export

## Non-Goals
- None

## Constraints
- None

### REQ-001: Export a report (Must)
- AC-001-1: Given a completed run, when the report is exported, then a file is written.
- AC-001-2: Given an existing report, when it is exported again, then exactly one file remains.
- AC-001-3: Given an unwritable directory, when the report is exported, then an error is returned.

### REQ-002: Pretty output (Should)
- AC-002-1: Given a report, when it is exported, then it is colourised.
