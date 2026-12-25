'use strict';
// TRD-015 / AC-004-3: the report exists, states what was and was not run, and holds the feature.
const fs = require('fs');
const path = require('path');
const text = fs.readFileSync(path.resolve(__dirname, '../../../docs/reports/trd-015-edit-hook-live-verification-2026-12-25.md'), 'utf8');

test('covers the interactive case and records the hold', () => {
  expect(text).toMatch(/Interactive Claude Code session/);
  expect(text).toMatch(/Held:/);
  expect(text).toMatch(/must not be released/);
});
