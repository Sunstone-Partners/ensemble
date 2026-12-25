'use strict';
// TRD-030-TEST / AC-004-1: live evidence for the stop-gate warning exists for
// both interactive and headless modes, with a verdict on the headless gap.
const fs = require('fs');
const path = require('path');

const REPORT = path.resolve(__dirname, '../../../docs/reports/trd-030-stop-gate-live-check-2026-12-25.md');

describe('TRD-030 live stop-gate evidence', () => {
  let text;
  beforeAll(() => { text = fs.readFileSync(REPORT, 'utf8'); });

  test('records the interactive mode result', () => {
    expect(text).toMatch(/\|\s*Interactive[^|]*\|\s*Yes\./);
  });

  test('records each headless claude -p output format', () => {
    expect(text).toMatch(/`claude -p` \(default `--output-format text`\)[^|]*\|\s*No\./);
    expect(text).toMatch(/--output-format json`\s*\|\s*No\./);
    expect(text).toMatch(/--output-format stream-json --verbose`\s*\|\s*Yes\./);
  });

  test('returns AC-008-9 to the approver because headless omits the warning', () => {
    expect(text).toMatch(/AC-008-9[\s\S]*must go back to the approver/);
  });

  test('states which AC-004-1 cases remain uncovered', () => {
    expect(text).toMatch(/## Not covered/);
    expect(text).toMatch(/Protected-branch/);
    expect(text).toMatch(/`br close` reason/);
  });
});
