'use strict';

/** TRD-004: the close result contract and messages for the lifecycle report. */
const fs = require('fs');
const path = require('path');

const MESSAGES = require('../lib/engine/messages');
const { spec: closeSpec } = require('../lib/engine/verbs/implement-close');

const CV = path.join(__dirname, '..', 'skills', 'completion-verification', 'SKILL.md');
const MSG_SRC = path.join(__dirname, '..', 'lib', 'engine', 'messages.js');

describe('lifecycle report messages (TRD-004)', () => {
  test('lifecycleReportFailed is one line with the skill wording', () => {
    const line = MESSAGES.lifecycleReportFailed('PRD not found');
    expect(line).toBe('LIFECYCLE REPORT FAILED: PRD not found');
    expect(line).not.toMatch(/\n/);
    expect(fs.readFileSync(CV, 'utf8')).toContain('LIFECYCLE REPORT FAILED: <message>');
  });

  test('lifecycleReportWritten names the path and says it is not committed', () => {
    const line = MESSAGES.lifecycleReportWritten('docs/reports/x-lifecycle.md');
    expect(line).not.toMatch(/\n/);
    expect(line).toContain('docs/reports/x-lifecycle.md');
    expect(line).toMatch(/not committed/);
    expect(line).not.toMatch(/FAILED/);
  });

  test('lifecycleReportFailed cites completion-verification Step 5b at the right line', () => {
    const src = fs.readFileSync(MSG_SRC, 'utf8');
    const m = src.match(/completion-verification\/SKILL\.md:(\d+) \(Step 5b\)[\s\S]*?function lifecycleReportFailed/);
    expect(m).not.toBeNull();
    const lines = fs.readFileSync(CV, 'utf8').split('\n');
    expect(lines[Number(m[1]) - 1]).toContain('LIFECYCLE REPORT FAILED');
  });
});

describe('close output schema (TRD-004)', () => {
  const schema = closeSpec.outputSchema;
  test('allows LIFECYCLE_REPORT_PATH as a string', () => {
    expect(schema.properties.LIFECYCLE_REPORT_PATH).toEqual({ type: 'string' });
  });
  test('still forbids unknown fields', () => {
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.NOT_A_FIELD).toBeUndefined();
  });
});
