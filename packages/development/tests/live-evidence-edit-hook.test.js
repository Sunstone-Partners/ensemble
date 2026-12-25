'use strict';
// TRD-015 / AC-004-3: the report records the passing interactive live session.
const fs = require('fs');
const path = require('path');
const text = fs.readFileSync(path.resolve(__dirname, '../../../docs/reports/trd-015-edit-hook-live-verification-2026-12-25.md'), 'utf8');

test('covers the interactive case and records the passing result', () => {
  expect(text).toMatch(/Status: \*\*passed/);
  expect(text).toMatch(/Interactive Claude Code session/);
  expect(text).toMatch(/trust-self-accept/);
});
