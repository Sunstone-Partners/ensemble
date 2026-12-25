'use strict';
// TRD-010-TEST / AC-004-1, AC-004-2: the guards evidence report exists, records every case, and holds failed or unrun features.
const fs = require('fs');
const path = require('path');
const text = fs.readFileSync(path.resolve(__dirname, '../../../docs/reports/trd-010-guards-live-verification-2026-12-25.md'), 'utf8');

describe('guards live evidence report', () => {
  test.each([
    ['protected-branch case', /Protected branch/],
    ['br close reason case', /`br close br-nonexistent`/],
    ['br close with reason case', /--reason Done/],
    ['stop-gate case', /Stop gate/],
    ['duplicate-install case', /Duplicate install/],
    ['acceptance case', /Acceptance/],
    ['old-copy case', /Old-copy detection/],
    ['interactive mode', /Interactive \(tmux\) mode/],
    ['headless mode', /headless/],
  ])('covers %s', (_n, re) => {
    expect(text).toMatch(re);
  });

  test('each recorded case has a verdict or a hold (AC-004-1)', () => {
    const rows = text.split('\n').filter((l) => /^\| (Protected branch|`br close|Stop gate|Duplicate install)/.test(l));
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) expect(r).toMatch(/\| (Pass|Fail)/);
  });

  test('features without passing evidence are held, not released (AC-004-2)', () => {
    expect(text).toMatch(/Held:/);
    expect(text).toMatch(/must not be released/);
    expect(text).toMatch(/Any failed run holds its feature/);
  });
});
