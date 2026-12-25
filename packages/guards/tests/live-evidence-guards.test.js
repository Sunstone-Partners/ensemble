'use strict';
// TRD-010-TEST / AC-004-1, AC-004-2: the live-verification report covers every case and records the hold.
const fs = require('fs');
const path = require('path');

const REPORT = path.resolve(__dirname, '../../../docs/reports/trd-010-guards-live-verification-2026-12-25.md');

describe('TRD-010 live guards evidence', () => {
  let text;
  beforeAll(() => { text = fs.readFileSync(REPORT, 'utf8'); });

  test.each([
    ['protected-branch', /Protected branch/],
    ['br close reason', /`br close br-nonexistent`/],
    ['stop-gate', /Stop gate/],
    ['duplicate-install', /Duplicate install/],
    ['acceptance', /Acceptance, then/],
    ['old-copy', /Old-copy detection/],
  ])('covers %s', (_n, re) => { expect(text).toMatch(re); });

  test('records a verdict for each tried case', () => {
    expect((text.match(/\|\s*Pass[^|]*\|/g) || []).length).toBeGreaterThanOrEqual(6);
  });

  test('holds features without passing evidence', () => {
    expect(text).toMatch(/Held:/);
    expect(text).toMatch(/must not be released/);
  });
});
