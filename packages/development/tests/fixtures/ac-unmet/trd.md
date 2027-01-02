# TRD: Report export

PRD: prd.md

## Master Task List

### Phase 1: Export

**Shippable State:** a report is exported

- [x] **TRD-001**: Write the exporter (2h) [satisfies REQ-001]
  - Target File: `src/report.js`
  - Implementation AC:
    - [x] Exporter writes a file
  - Validates PRD ACs: AC-001-1, AC-001-2, AC-001-3
- [x] **TRD-001-TEST**: Test the exporter (1h) [verifies TRD-001] [satisfies REQ-001] [depends: TRD-001]
  - Test AC:
    - [x] Exporter tests pass
    - Validates PRD ACs: AC-001-1
- [x] **TRD-002**: Colour the output (1h) [satisfies REQ-002]
  - Target File: `src/colour.js`
  - Implementation AC:
    - [x] Output coloured
  - Validates PRD ACs: AC-002-1
